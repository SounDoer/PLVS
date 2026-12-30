import { openWebDisplayConnection } from "../ipc/webDisplayConnection.js";
import { createSectionEncoder } from "./sectionEncoding.js";
import { createSpectrumHold } from "../lib/liveSpectrumHolds.js";
import { displayRowRevision } from "../lib/displayRows.js";
import { applyBandGrid } from "../lib/tauriFrameApply.js";
import { expect, it, vi } from "vitest";
import { createPublisher } from "./publisher.js";
import { createViewReceiver } from "./receiveView.js";
import { decodePacket, encodePacket } from "./wire.js";

it("packs only exact spectrum rows and keeps short channel readings at double precision", () => {
  const bins = Float32Array.from({ length: 100 }, (_, i) => -(i + 1) / 100);
  bins[7] = -Infinity;
  const dbList = bins.subarray(2, 98);
  const encode = () => encodePacket({ dbList });
  expect(decodePacket(encode()).dbList).toStrictEqual(dbList);
  const compact = encode().length;
  for (const value of [NaN, Infinity, -0, -13.4567, 328]) {
    dbList[50] = value;
    expect(encode().length).toBeGreaterThan(compact);
    expect(decodePacket(encode()).dbList).toStrictEqual(dbList);
  }
  const short = [1 / 3, -Infinity];
  expect(decodePacket(encodePacket({ dbList: short })).dbList).toStrictEqual(short);
  const peakDb = Array.from({ length: 12 }, (_, i) => Math.sin(i));
  expect(encodePacket({ peakDb }).length).toBeLessThan(JSON.stringify({ peakDb }).length);
  expect(decodePacket(encodePacket({ peakDb })).peakDb).toEqual(peakDb);
  peakDb[7] = -Infinity;
  expect(decodePacket(encodePacket({ peakDb })).peakDb).toEqual(peakDb);
  const sparse = { rmsDb: [1, 2, 3, null, 4, 5, 6, 7, 8] };
  expect(decodePacket(encodePacket(sparse))).toEqual(sparse);
});

function stream(send) {
  const setup = {
    config: {
      state: {
        panelsById: { meter: { moduleId: "loudness" } },
        panelControlsById: {
          meter: { historyWindowSec: 60, historyOffsetSec: 0, linkTimeViewport: false },
        },
      },
      profile: { rules: [] },
    },
    panels: [{ id: "meter", moduleId: "loudness", controls: {} }],
  };
  const rows = [];
  const audio = { truePeakMaxByChannel: [-3, -2], samplePeakMaxByChannel: [-4, -5] };
  const history = {
    sourceMode: "live",
    selectedOffset: -1,
    histSourceList: rows,
    running: true,
    historyMaxWindowSec: 600,
  };
  const data = { historyData: history, frameData: { displayAudio: audio }, metricsData: {} };
  const publisher = createPublisher(send, () => setup);
  async function step(n) {
    rows.push({ timestampMs: n * 100, m: -n, st: -23 });
    Object.assign(audio, { frameSequence: n });
    publisher.update({ data });
    await vi.advanceTimersByTimeAsync(5);
  }
  return { audio, history, step, close: publisher.close };
}

it("keeps delivering Live views when WebKit limits cumulative bytes per decoder", async () => {
  vi.useFakeTimers();
  // Model the lifetime limit with two messages instead of allocating gigabytes.
  const Decoder = TextDecoder;
  vi.stubGlobal(
    "TextDecoder",
    class extends Decoder {
      used = false;
      decode(input, options) {
        if (this.used) throw new RangeError("Bad value");
        this.used = true;
        return super.decode(input, options);
      }
    }
  );
  let socket;
  class Socket {
    constructor() {
      socket = this;
    }
    close = vi.fn();
  }
  const frames = [];
  const client = openWebDisplayConnection("ws://host/ws", {
    WebSocketImpl: /** @type {typeof WebSocket} */ (/** @type {unknown} */ (Socket)),
    show: (view) => frames.push(view.frameData.displayAudio.frameSequence),
  });
  const host = stream(async (ids, text) => {
    if (ids.length) socket.onmessage({ data: new TextEncoder().encode(text).buffer });
    return [1];
  });
  try {
    socket.onmessage({ data: JSON.stringify({ type: "hello", session: "same" }) });
    await host.step(1);
    await host.step(2);
    expect(frames).toEqual([1, 2]);
    expect(socket.close).not.toHaveBeenCalled();
  } finally {
    client.close();
    host.close();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("withdraws stale readings and rejoins without waiting for the old socket to close", async () => {
  vi.useFakeTimers();
  const sockets = [];
  class Socket {
    constructor() {
      sockets.push(this);
    }
    close = vi.fn();
  }
  const show = vi.fn();
  const client = openWebDisplayConnection("ws://host/ws", {
    WebSocketImpl: /** @type {typeof WebSocket} */ (/** @type {unknown} */ (Socket)),
    show,
  });
  let payload;
  const host = stream(async (ids, text) => {
    if (ids.length) payload = new TextEncoder().encode(text).buffer;
    return [1];
  });
  const hello = { data: JSON.stringify({ type: "hello", session: "same" }) };
  try {
    sockets[0].onmessage(hello);
    await host.step(1);
    host.close();
    sockets[0].onmessage({ data: payload });
    vi.advanceTimersByTime(11999);
    expect(show.mock.lastCall[0].frameData.displayAudio.frameSequence).toBe(1);
    vi.advanceTimersByTime(1);
    expect(show).toHaveBeenLastCalledWith(null, "lost");
    expect(sockets[0].close).toHaveBeenCalledWith(4001);
    vi.advanceTimersByTime(500);
    sockets[1].onmessage(hello);
    sockets[0].onmessage({ data: payload });
    sockets[0].onclose({ code: 4004 });
    expect(show).toHaveBeenLastCalledWith(null, "lost");
    sockets[1].onmessage({ data: payload });
    expect(show.mock.lastCall[0].frameData.displayAudio.frameSequence).toBe(1);
    vi.advanceTimersByTime(1500);
    expect(sockets).toHaveLength(2);
  } finally {
    client.close();
    host.close();
    vi.useRealTimers();
  }
});

it("sends unchanged channel maxima only on join, propagating mutation and removal", async () => {
  vi.useFakeTimers();
  const first = createViewReceiver(),
    second = createViewReceiver();
  const received = [];
  let join = false;
  const f = stream(async (ids, text) => {
    for (const id of ids) {
      const packet = decodePacket(text);
      const v = (id === 1 ? first : second)(packet);
      received.push({ id, levels: packet.sections.channelMaxima, audio: v.frameData.displayAudio });
    }
    return join ? [1, 2] : [1];
  });
  try {
    await f.step(1);
    join = true;
    await f.step(2);
    expect(received.find((x) => x.id === 1 && x.audio.frameSequence === 2).levels).toBeUndefined();
    expect(received.find((x) => x.id === 2).audio.truePeakMaxByChannel).toEqual([-3, -2]);
    f.audio.truePeakMaxByChannel[0] = -1;
    await f.step(3);
    expect(received.slice(-2).map((x) => x.audio.truePeakMaxByChannel)).toEqual([
      [-1, -2],
      [-1, -2],
    ]);
    expect(received[0].audio.truePeakMaxByChannel).toEqual([-3, -2]);
    delete f.audio.truePeakMaxByChannel;
    await f.step(4);
    for (const { audio } of received.slice(-2)) {
      expect(audio.truePeakMaxByChannel).toBeUndefined();
      expect(audio.samplePeakMaxByChannel).toEqual([-4, -5]);
    }
  } finally {
    f.close();
    vi.useRealTimers();
  }
});

function guests(count) {
  const clients = Array.from({ length: count }, (_, i) => i + 1);
  const readers = new Map(clients.map((id) => [id, createViewReceiver()]));
  const blocked = new Set();
  const views = new Map();
  const attempts = [];
  const deliveries = [];
  const host = stream(async (ids, text) => {
    if (!text) return clients;
    const deferred = [];
    deliveries.push([...ids]);
    for (const id of ids) {
      if (blocked.has(id)) {
        attempts.push(id);
        deferred.push(id);
      } else {
        views.set(id, readers.get(id)(decodePacket(text)));
      }
    }
    return deferred.length ? { clients, deferred } : clients;
  });
  return { ...host, blocked, attempts, deliveries, view: (id) => views.get(id) };
}

it("resumes from each viewer's accepted history and Hold while healthy viewers share Live", async () => {
  vi.useFakeTimers();
  const f = guests(4);
  try {
    await f.step(1);
    f.blocked.add(1);
    f.audio.truePeakMaxByChannel[0] = -1;
    for (let n = 2; n <= 171; n++) await f.step(n);
    expect(f.view(1).frameData.displayAudio.frameSequence).toBe(1);
    expect(f.attempts.length).toBeLessThan(15);
    expect(f.deliveries.at(-1)).toEqual([2, 3, 4]);
    for (const id of [2, 3, 4]) expect(f.view(id).frameData.displayAudio.frameSequence).toBe(171);
    f.blocked.clear();
    // The input is now quiet. The retry must run without another host event.
    await vi.advanceTimersByTimeAsync(180);
    const v = f.view(1);
    expect(v.frameData.displayAudio.frameSequence).toBe(171);
    expect(v.frameData.displayAudio.truePeakMaxByChannel).toEqual([-1, -2]);
    const history = v.historyData.histSourceList;
    expect(Array.from({ length: 171 }, (_, i) => history.rowAt(i).m)).toEqual(
      Array.from({ length: 171 }, (_, i) => -i - 1)
    );
    await f.step(172);
    expect([...f.deliveries.at(-1)].sort()).toEqual([1, 2, 3, 4]);
  } finally {
    f.close();
    vi.useRealTimers();
  }
});

it("retries an unaccepted first view and discards a waiting Live cursor on File Snapshot", async () => {
  vi.useFakeTimers();
  const f = guests(2);
  try {
    f.blocked.add(2);
    await f.step(1);
    expect(f.view(2)).toBeUndefined();
    f.blocked.clear();
    await vi.advanceTimersByTimeAsync(50);
    expect(f.view(2).historyData.histSourceList.rowAt(0).m).toBe(-1);
    f.blocked.add(2);
    await f.step(2);
    Object.assign(f.history, {
      sourceMode: "file",
      running: false,
      histSourceList: [{ timestampMs: 0, m: -42, st: -23 }],
      selectedOffset: 0,
      selectedMediaTimestampMs: 0,
    });
    await f.step(3);
    expect(f.view(1).historyData.sourceMode).toBe("file");
    expect(f.view(2).historyData.sourceMode).toBe("live");
    f.blocked.clear();
    await vi.advanceTimersByTimeAsync(100);
    const h = f.view(2).historyData;
    expect(h.sourceMode).toBe("file");
    expect(h.selectedOffset).toBe(0);
    expect(h.histSourceList.length).toBe(1);
    expect(h.histSourceList.rowAt(0).m).toBe(-42);
  } finally {
    f.close();
    vi.useRealTimers();
  }
});

it("bounds retries when all viewers are blocked and cancels them when sharing ends", async () => {
  vi.useFakeTimers();
  const f = guests(1);
  try {
    f.blocked.add(1);
    await f.step(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.attempts.length).toBeGreaterThan(1);
    expect(f.attempts.length).toBeLessThan(15);
    f.close();
    const attempts = f.attempts.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.attempts.length).toBe(attempts);
  } finally {
    f.close();
    vi.useRealTimers();
  }
});

it("publishes in-place Hold changes and grid replacements without losing tab identity", () => {
  const encode = createSectionEncoder();
  const hold = createSpectrumHold();
  const centers = Array.from({ length: 64 }, (_, i) => i + 20);
  const grid = { id: 0, centers: null };
  const input = {
    bandGridId: 1,
    bandGridCentersHz: centers,
    spectrumResultsByKey: {
      a: { smoothDb: new Float32Array(64).fill(-10), peakDb: [], smoothDbB: [], peakDbB: [] },
    },
  };
  const send = () => {
    const current = applyBandGrid(input, grid).spectrumResultsByKey.a;
    hold.ingest(current);
    return decodePacket(encode("spectrumResultsByKey", { a: { smoothDb: current.smoothDb } }));
  };
  expect(send().a.smoothDb[0]).toBe(-10);
  const curves = (id = "a") =>
    decodePacket(encode("holds", { [id]: { primary: hold.primary, secondary: hold.secondary } }));
  const held = hold.primary;
  const rev = displayRowRevision(held);
  expect(rev).toBeDefined();
  expect(curves().a.primary[0]).toBe(-10);
  input.spectrumResultsByKey.a.smoothDb[0] = -15;
  expect(send().a.smoothDb[0]).toBe(-15);
  expect(displayRowRevision(held)).toBe(rev);
  expect(curves().a.primary[0]).toBe(-10);
  expect(curves("b").b.primary[0]).toBe(-10);
  expect(curves().a.primary[0]).toBe(-10);
  const axis = () => decodePacket(encode("bandCentersByKey", { a: centers })).a;
  expect(axis()[5]).toBe(25);
  centers[5] = 25.5;
  input.spectrumResultsByKey.a.smoothDb[0] = -4;
  send();
  expect(axis()[5]).toBe(25.5);
  expect(hold.primary).toBe(held);
  expect(displayRowRevision(held)).not.toBe(rev);
  expect(curves().a.primary[0]).toBe(-4);
  hold.clear();
  expect(curves().a.primary).toBeNull();
  send();
  expect(curves().a.primary[0]).toBe(-4);
});
