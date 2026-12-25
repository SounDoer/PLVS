import { expect, it, vi } from "vitest";
import { createPublisher } from "./publisher.js";
import { createViewReceiver } from "./receiveView.js";
import { decodePacket, encodePacket } from "./wire.js";

it("packs only exact spectrum rows and keeps short channel readings at double precision", () => {
  const bins = Float32Array.from({ length: 100 }, (_, i) => -(i + 1) / 100);
  bins[7] = -Infinity;
  const dbList = bins.subarray(2, 98);
  const encode = () => encodePacket({ dbList });
  expect(decodePacket(encode()).dbList).toEqual([...dbList]);
  const compact = encode().length;
  for (const value of [NaN, Infinity, -0, -13.4567, 328]) {
    dbList[50] = value;
    expect(encode().length).toBeGreaterThan(compact);
    expect(decodePacket(encode()).dbList).toEqual([...dbList]);
  }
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
