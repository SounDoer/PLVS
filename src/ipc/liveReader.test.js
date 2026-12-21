import { startAudioCapture } from "./commands.js";
import { buildTauriFrameApply, CLEARED_AUDIO_STATE } from "../lib/tauriFrameApply.js";
import { FrameIntake } from "../lib/FrameIntake.js";
import { expect, it, vi } from "vitest";
import { attachLiveReader } from "./liveReader.js";
import { openLiveReader } from "../runtime/liveReader.js";

const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  Channel: class {
    id = 7;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

function wire(data) {
  const json = new TextEncoder().encode(JSON.stringify({ wireVersion: 2, ...data }));
  const buffer = new ArrayBuffer(Math.ceil((json.length + 4) / 8) * 8);
  new DataView(buffer).setUint32(0, json.length, true);
  new Uint8Array(buffer, 4).set(json);
  return buffer;
}

it("installs both handlers before attach, decodes early FrameWire and scopes every operation", async () => {
  const unlisten = vi.fn();
  let callback;
  listen.mockImplementationOnce(async (event, fn) => {
    expect(event).toBe("live-snapshot-changed");
    callback = fn;
    return unlisten;
  });
  const boundary = { streamId: 8, resetVersion: 1, measurementId: 1, afterMessages: 0 };
  const snapshot = { stamp: { generation: 2, revision: 1 }, position: null };
  let channel;
  invoke.mockImplementation(async (command, args) => {
    if (command === "attach_live_reader") {
      channel = args.onFrame;
      callback({ payload: snapshot });
      channel.onmessage({
        message: wire({
          liveBoundary: boundary,
          readerVersion: 1,
          timestampMs: 60,
          peakDb: [-5],
          seq: 1,
          ackRequested: true,
        }),
      });
      return {
        readerId: 13,
        boundary,
        version: 1,
        history: { snapshot, processedSequence: 0 },
        format: { channels: 1, sampleRate: 48000 },
      };
    }
    expect(args.readerId).toBe(13);
    if (command === "configure_live_reader") return 2;
    if (command === "live_history_gap")
      return wire({ generation: 2, through: 1, spectra: [], frames: [] });
    if (command === "live_history_range")
      return args.meters
        ? { frames: [], more: false }
        : wire({ sequence: 1, frames: [], more: false });
    if (command === "spectrum_page") return wire({ pages: [] });
    if (command.endsWith("_columns")) return wire({ values: [] });
  });
  let registration;
  const attach = async (...args) => {
    registration = await attachLiveReader(args[0], args[1], args[2]);
    return registration;
  };
  const settings = {
    workspace: { tree: { type: "leaf", tabs: [] }, panelsById: {}, panelOrder: [] },
    historyRetentionSec: 60,
    followDesktop: true,
  };
  const r = await openLiveReader({ attach, settings, publish: vi.fn() });
  expect(r.read().displayAudio.peakDb).toEqual([-5]);
  expect(invoke).toHaveBeenCalledWith("attach_live_reader", { requests: null, onFrame: channel });
  expect(invoke).toHaveBeenCalledWith("ack_live_reader", {
    readerId: 13,
    streamId: 8,
    seq: 1,
    lossSeq: undefined,
  });
  await r.configure({ ...settings, followDesktop: false });
  expect(invoke).toHaveBeenCalledWith(
    "configure_live_reader",
    expect.objectContaining({ expectedVersion: 1, expectedStreamId: 8, readerId: 13 })
  );
  await registration.readGap({ generation: 2, after: 0, before: 2, keys: [] });
  await registration.readSpectrum(14, { time: 60 });
  await registration.readColumns(14, "abc", [60]);
  await registration.readWaveform(14, 1, [[60, 61]]);
  await registration.readMeters(14, 0, 60);
  await registration.readRange(14, 0, 60, new AbortController().signal).next();
  await r.detach();
  await r.detach();
  expect(unlisten).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenLastCalledWith("detach_live_reader", { readerId: 13 });
});

it("releases the cursor subscription on a failed registration", async () => {
  const unlisten = vi.fn();
  listen.mockResolvedValueOnce(unlisten);
  invoke.mockRejectedValueOnce(new Error("registration failed"));
  await expect(attachLiveReader(null, vi.fn(), vi.fn())).rejects.toThrow("registration failed");
  expect(unlisten).toHaveBeenCalledOnce();
});

it("runs Desktop and two paced readers through one registration API across reload and silent Clear", async () => {
  invoke.mockReset();
  listen.mockResolvedValue(() => {});
  const channels = new Map();
  let boundary = { streamId: null, measurementId: 1, resetVersion: 1, afterMessages: 0 };
  const state = (readerId) => ({
    readerId,
    version: 1,
    boundary,
    lastRequest: 0,
    resumed: false,
    history: {
      processedSequence: 0,
      snapshot: { stamp: { generation: boundary.measurementId, revision: 1 }, position: null },
    },
    format: { sampleRate: 48000, channels: 2 },
  });
  const wake = () => {
    for (const channel of channels.values()) channel.onmessage({ readerStateChanged: true });
  };
  let nextId = 0;
  invoke.mockImplementation(async (command, args) => {
    switch (command) {
      case "reserve_audio_stream":
        return 7;
      case "attach_live_reader": {
        const id = ++nextId;
        channels.set(id, args.onFrame);
        return state(id);
      }
      case "audio_start":
        expect(args).not.toHaveProperty("onFrame");
        boundary = { ...boundary, streamId: args.streamId };
        wake();
        return;
      case "inspect_live_reader":
        return state(args.readerId);
      case "detach_live_reader":
        channels.delete(args.readerId);
        return;
      case "ack_live_reader":
        return;
      case "clear_audio_history":
        boundary = {
          ...boundary,
          resetVersion: 2,
          measurementId: 2,
          requestId: args.requestId,
          afterMessages: 1,
        };
        wake();
        return boundary;
      default:
        throw new Error(command);
    }
  });
  const paint = [];
  const open = () =>
    openLiveReader({
      attach: attachLiveReader,
      settings: {
        workspace: { tree: null, panelsById: {}, panelOrder: [] },
        followDesktop: true,
        historyRetentionSec: 0,
      },
      schedule: (fn) => paint.push(fn),
      publish: vi.fn(),
    });
  const first = await open();
  const latestAudioRef = { current: { ...CLEARED_AUDIO_STATE } };
  const setAudio = vi.fn();
  let visible = false;
  const { applyFrame } = buildTauriFrameApply({
    frameRef: { current: 0 },
    histMaxSamples: 0,
    visualMaxSamples: 0,
    defaultSampleRateRef: { current: 48000 },
    intake: new FrameIntake({ live: true }),
    latestAudioRef,
    setAudio,
    shouldPublishDisplay: () => visible,
  });
  const options = { deviceId: "default", onFrame: applyFrame };
  const desktop = await startAudioCapture(options);
  const second = await open();
  const send = (id, seq, time) =>
    channels.get(id).onmessage(
      wire({
        seq,
        liveBoundary: boundary,
        readerVersion: 1,
        ackRequested: true,
        timestampMs: time,
        integrated: -19,
        sampleLDb: -32,
        samplePeakMaxByChannel: [-4, -8],
        peakDb: [-32, -34],
      })
    );
  for (let seq = 1; seq <= 6; seq++) {
    send(2, seq, seq * 40);
    if (seq % 2 === 0) send(1, seq / 2, seq * 40);
    if (seq % 3 === 0) send(3, seq / 3, seq * 40);
  }
  expect(setAudio).not.toHaveBeenCalled();
  for (const value of [
    latestAudioRef.current,
    first.read().displayAudio,
    second.read().displayAudio,
  ]) {
    expect(value).toMatchObject({ frameElapsedMs: 240, integrated: -19, samplePeakMaxL: -4 });
  }
  expect(paint).toHaveLength(2);
  expect(invoke.mock.calls.filter(([name]) => name === "ack_live_reader")).toHaveLength(11);
  const retired = channels.get(2);
  desktop.closeMeterResets();
  const replacement = await startAudioCapture({ ...options, rejoinId: 7 });
  visible = true;
  retired.onmessage({ liveBoundary: boundary, seq: 7 });
  expect(setAudio).not.toHaveBeenCalled();
  send(4, 1, 280);
  expect(setAudio).toHaveBeenCalledOnce();
  expect(invoke.mock.calls.filter(([name]) => name === "audio_start")).toHaveLength(1);
  const clear = vi.fn();
  await replacement.resetMeter("history", clear);
  await vi.waitFor(() => expect(first.read().boundary.measurementId).toBe(2));
  expect(second.read().displayAudio.peakDb).toEqual([]);
  expect(clear).toHaveBeenCalledOnce();
  replacement.closeMeterResets();
  await first.detach();
  await second.detach();
  expect(channels.size).toBe(0);
});
