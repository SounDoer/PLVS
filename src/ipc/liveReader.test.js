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
