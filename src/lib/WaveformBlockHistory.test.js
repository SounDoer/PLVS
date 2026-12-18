import { describe, expect, it } from "vitest";
import { FrameIntake } from "./FrameIntake.js";
import { WaveformBlockHistory } from "./WaveformBlockHistory.js";
import { VISUAL_HISTORY_CHUNK_ROWS } from "./historyChunkConfig.js";
import { sliceWaveformBlockViewport, waveformBlockViewport } from "../math/waveformMath.js";

const batch = (startMs, pairs, blockMs = 5) => ({
  startMs,
  blockMs,
  pairs: Float32Array.from(pairs),
  channels: 1,
});

describe("Live waveform history", () => {
  it("keeps full extrema by sample time across partial batches and wide windows", () => {
    const store = new WaveformBlockHistory(10, 1, 5);
    store.append(batch(0, [-0.125, 0.125, -0.75, 0.5]), 0, 360_000);
    store.append(batch(10, [-0.25, 0.25]), 0, 360_000);
    store.append(batch(299_990, [-0.5, 1, -0.125, 0.125]), 0, 360_000);
    expect(store.queryRange(5, 10)).toEqual({ mins: [-0.75], maxes: [0.5] });
    expect(store.queryRange(10, 15)).toEqual({ mins: [-0.25], maxes: [0.25] });
    expect(store.queryRange(4, 11)).toEqual({ mins: [-0.75], maxes: [0.5] });
    expect(store.queryRange(0, 300_000)).toEqual({ mins: [-0.75], maxes: [1] });
    expect(store.queryRange(15, 299_990)).toBeNull();

    const full = sliceWaveformBlockViewport(
      store,
      waveformBlockViewport(store, 3000, 0, 100),
      1,
      300
    );
    expect(full.mins[0][0]).toBe(-0.75);
    expect(full.maxes[0][299]).toBe(1);
    expect(full.gaps[100]).toBe(true);
    const near = sliceWaveformBlockViewport(store, { startMs: 299_990, endMs: 300_000 }, 1, 10);
    expect(Array.from(near.maxes[0])).toEqual([1, 1, 1, 1, 1, 0.125, 0.125, 0.125, 0.125, 0.125]);
  });

  it("finds the same known pulse in a panned view and a frozen view", () => {
    const store = new WaveformBlockHistory(20, 1, 5);
    for (let i = 0; i < 8; i += 1) {
      store.append(batch(i * 10, [-0.125, i === 3 ? 1 : 0.125, -0.125, 0.125]), 0, 1000);
    }
    const view = waveformBlockViewport(store, 4, 4, 10);
    const frozen = store.freeze();
    const near = sliceWaveformBlockViewport(store, view, 1, 40);
    expect(near.maxes[0].indexOf(1)).toBe(30);
    store.append(batch(80, [-1, 1]), 0, 1000);
    const panned = waveformBlockViewport(store, 4, 4.5, 10);
    expect(panned).toEqual(view);
    expect(sliceWaveformBlockViewport(store, panned, 1, 40)).toMatchObject({
      maxes: near.maxes,
    });
    expect(sliceWaveformBlockViewport(frozen, view, 1, 40)).toMatchObject({
      maxes: near.maxes,
    });
  });

  it("shares sealed storage, trims elapsed history and releases frozen references independently", () => {
    const store = new WaveformBlockHistory(VISUAL_HISTORY_CHUNK_ROWS + 2, 1, 5);
    for (let i = 0; i <= VISUAL_HISTORY_CHUNK_ROWS; i += 1) {
      store.append(batch(i * 40, Array(8).fill([-0.5, 0.5]).flat()), 0, 50_000);
    }
    const frozen = store.freeze();
    expect(frozen.rows.storageStats()).toMatchObject({ sharedSealedChunks: 1, copiedTailRows: 1 });
    store.append(batch(100_000, [-1, 1]), 0, 50_000);
    expect(store.length).toBe(1);
    expect(store.queryRange(0, 10)).toBeNull();
    expect(frozen.queryRange(0, 10)?.maxes).toEqual([0.5]);
    frozen.release();
    expect(frozen.length).toBe(0);
    expect(store.queryRange(100_000, 100_005)?.maxes).toEqual([1]);
  });

  it("anchors 44.1 kHz rows to source time after a long continuous run", () => {
    const period = 256000 / 44100;
    const store = new WaveformBlockHistory(45002, 1, period);
    const pairs = new Float32Array(6);
    for (let i = 0; i < 270000; i += 3) {
      store.append({ startMs: i * period, blockMs: period, pairs, channels: 1 }, 0, 1800000);
    }
    expect(store.latestMs).toBeCloseTo(270000 * period, 8);
    expect(store.length).toBe(Math.ceil(270000 / 7));
    expect(store.queryRange(259605 * period, 259606 * period)?.mins).toEqual([0]);
  });

  it.each([1, 3, 8, 19, 97])("retains the same PCM across packets of %i blocks", (size) => {
    const intake = new FrameIntake({ live: true });
    const push = (start, count) => {
      for (let i = start; i < start + count; i += size) {
        const pairs = [];
        for (let j = i; j < Math.min(start + count, i + size); j++) {
          pairs.push(j === 92 ? -1 : -0.25, j === 166 ? 1 : 0.125);
        }
        intake.pushFrame({ waveformBlocks: [batch(i * 5, pairs)] }, 10, 48000, false, 10);
      }
    };
    push(0, 103);
    push(115, 52);
    const live = intake.getWaveformBlocks();
    const frozen = live.freeze();
    expect(live.firstMs).toBe(435);
    expect(live.queryRange(0, 435)).toBeNull();
    expect(live.queryRange(435, 835)).toEqual({ mins: [-1], maxes: [1] });
    expect(live.queryRange(515, 575)).toBeNull();
    // Replay the last two blocks, then force expiry of the entire frozen interval.
    push(165, 90);
    expect(live.queryRange(435, 835)).toBeNull();
    expect(frozen.latestMs).toBe(835);
    expect(frozen.queryRange(830, 835)).toEqual({ mins: [-0.25], maxes: [1] });
    expect(frozen.queryRange(835, 900)).toBeNull();
    expect(frozen.queryRange(515, 575)).toBeNull();
    expect(frozen.queryRange(435, 830)).toEqual({ mins: [-1], maxes: [0.125] });
  });

  it("keeps short runs through expiry, an empty slab and a change in block duration", () => {
    const store = new WaveformBlockHistory(3, 1, 5);
    for (let i = 0; i < 3000; i++) store.append(batch(i * 6, [-0.5, 0.25]), 0, 120);
    expect(store.queryRange(17880, 17885)?.maxes).toEqual([0.25]);
    store.append(batch(20000, [-1, 0.5]), 0, 120);
    expect(store.queryRange(0, 20000)).toBeNull();
    store.append(batch(20005, [-0.25, 1], 10), 0, 120);
    store.append(batch(20015, [-0.25, 0.25], 5), 0, 120);
    expect(store.queryRange(20000, 20020)).toEqual({ mins: [-1], maxes: [1] });
    expect(store.queryRange(20010, 20015)?.maxes).toEqual([1]);
  });

  it("normalizes resumed capture consistently across meter, visual and block history", () => {
    const intake = new FrameIntake({ live: true });
    const push = (at, blocks) =>
      intake.pushFrame(
        {
          peakDb: [0],
          loudnessHistTick: /** @type {any} */ ({ timestampMs: at }),
          visualHistTick: /** @type {any} */ ({ timestampMs: at }),
          waveformBlocks: [blocks],
        },
        100,
        48_000,
        false,
        250
      );
    intake.beginCaptureSession();
    push(1000, batch(990, [-0.125, 0.25, -0.5, 0.75]));
    const frozen = intake.getWaveformBlocks().freeze();
    intake.beginCaptureSession();
    push(8, batch(-2, [-0.25, 0.5, -0.5, 0.5]));
    expect(intake.getWaveformBlocks().queryRange(1001, 1006)?.maxes).toEqual([0.5]);
    expect(intake.getVisualWaveformHist().timestampAt(1)).toBe(1011);
    expect(intake.getLoudnessHistory().timestampAt(1)).toBe(1011);
    expect(intake.getWaveformHistoryIndex()).toBeNull();
    intake.reset();
    expect(intake.getWaveformBlocks()).toBeNull();
    expect(frozen.queryRange(995, 1000)?.maxes).toEqual([0.75]);
  });

  it("keeps the first resumed block when the first tick carries no complete block", () => {
    const intake = new FrameIntake({ live: true });
    const push = (at, blocks) =>
      intake.pushFrame(
        {
          peakDb: [0],
          loudnessHistTick: /** @type {any} */ ({ timestampMs: at }),
          visualHistTick: /** @type {any} */ ({ timestampMs: at }),
          waveformBlocks: blocks ? [blocks] : [],
        },
        100,
        48_000,
        false,
        250
      );
    intake.beginCaptureSession();
    push(1000, batch(990, [-0.125, 0.25, -0.5, 0.75]));
    intake.beginCaptureSession();
    push(3, null);
    push(43, batch(-2, [-0.25, 0.5, -0.5, 0.5]));
    expect(intake.getWaveformBlocks().queryRange(1001, 1006)?.maxes).toEqual([0.5]);
    // Rows after the first batch share its epoch again: 43 - (-2) after the block at 1001.
    expect(intake.getVisualWaveformHist().timestampAt(2)).toBe(1046);
    expect(intake.getLoudnessHistory().timestampAt(2)).toBe(1046);
  });

  it("resumes after retained history that ends at or before 0 ms", () => {
    const intake = new FrameIntake({ live: true });
    const push = (at, blocks) =>
      intake.pushFrame(
        {
          peakDb: [0],
          loudnessHistTick: /** @type {any} */ ({ timestampMs: at }),
          visualHistTick: /** @type {any} */ ({ timestampMs: at }),
          waveformBlocks: [blocks],
        },
        100,
        48_000,
        false,
        250
      );
    intake.beginCaptureSession();
    push(0, batch(-10, [-0.125, 0.25]));
    intake.beginCaptureSession();
    push(0, batch(-8, [-0.25, 0.5]));
    expect(intake.getWaveformBlocks().queryRange(1, 6)?.maxes).toEqual([0.5]);
    expect(intake.getVisualWaveformHist().timestampAt(1)).toBe(9);
  });

  it("does not rebase a fresh capture on rows that precede its first visual tick", () => {
    const intake = new FrameIntake({ live: true });
    intake.beginCaptureSession();
    intake.pushFrame(
      { peakDb: [0], loudnessHistTick: /** @type {any} */ ({ timestampMs: 0 }) },
      100,
      48_000,
      false,
      250
    );
    intake.pushFrame(
      {
        peakDb: [0],
        loudnessHistTick: /** @type {any} */ ({ timestampMs: 40 }),
        visualHistTick: /** @type {any} */ ({ timestampMs: 40 }),
        waveformBlocks: [batch(-5, [-0.25, 0.5])],
      },
      100,
      48_000,
      false,
      250
    );
    expect(intake.getWaveformBlocks().queryRange(-5, 0)?.maxes).toEqual([0.5]);
    expect(intake.getVisualWaveformHist().timestampAt(0)).toBe(40);
    expect(intake.getLoudnessHistory().timestampAt(1)).toBe(40);
  });

  it("places meter rows before the first visual tick on the session's one offset", () => {
    const intake = new FrameIntake({ live: true });
    const push = (frame) => intake.pushFrame({ peakDb: [0], ...frame }, 100, 48_000, false, 250);
    intake.beginCaptureSession();
    push({
      loudnessHistTick: /** @type {any} */ ({ timestampMs: 1000 }),
      visualHistTick: /** @type {any} */ ({ timestampMs: 1000 }),
      waveformBlocks: [batch(990, [-0.125, 0.25, -0.5, 0.75])],
    });
    intake.beginCaptureSession();
    push({ loudnessHistTick: /** @type {any} */ ({ timestampMs: 40 }) });
    push({
      loudnessHistTick: /** @type {any} */ ({ timestampMs: 80 }),
      visualHistTick: /** @type {any} */ ({ timestampMs: 80 }),
      waveformBlocks: [batch(0, [-0.25, 0.5])],
    });
    const loudness = intake.getLoudnessHistory();
    expect([loudness.timestampAt(1), loudness.timestampAt(2)]).toEqual([1041, 1081]);
    expect(intake.getVisualWaveformHist().timestampAt(1)).toBe(1081);
    expect(intake.getWaveformBlocks().queryRange(1001, 1006)?.maxes).toEqual([0.5]);
  });

  it("leaves the resume adjustment to the first batch it can ingest", () => {
    const intake = new FrameIntake({ live: true });
    const push = (frame) => intake.pushFrame({ peakDb: [0], ...frame }, 100, 48_000, false, 250);
    intake.beginCaptureSession();
    push({
      visualHistTick: /** @type {any} */ ({ timestampMs: 1000 }),
      waveformBlocks: [batch(990, [-0.125, 0.25, -0.5, 0.75])],
    });
    intake.beginCaptureSession();
    push({
      visualHistTick: /** @type {any} */ ({ timestampMs: 0 }),
      waveformBlocks: [batch(-2, [])],
    });
    push({ waveformBlocks: [batch(-5, [-0.25, 0.5])] });
    expect(intake.getWaveformBlocks().queryRange(1001, 1006)?.maxes).toEqual([0.5]);
  });
});

it("keeps known gaps decisive when a requested interval extends beyond retained PCM", () => {
  const period = 256 / 48;
  const store = new WaveformBlockHistory(20, 1, period);
  store.append(batch(1000, Array(8).fill([-0.5, 0.5]).flat(), period), 0, 2000);
  store.append(batch(1050, Array(9).fill([-0.5, 0.5]).flat(), period), 0, 2000);
  for (const view of [store, store.freeze()]) {
    expect(view.latestMs).toBeCloseTo(1098);
    for (const left of [999, 1000, 1010])
      for (const right of [1044, 1055, 1098, 1099, 1100])
        expect(view.continuousBetween(left, right)).toBe(false);
    expect(view.continuousBetween(1050, 1099)).toBeNull();
    expect(view.continuousBetween(999, 1040)).toBeNull();
    expect(view.continuousBetween(1050, 1098)).toBe(true);
  }
});

it("never restores expired partial blocks when retention grows", () => {
  const intake = new FrameIntake({ live: true });
  intake.pushWaveformBlocks(batch(0, Array(54).fill(0.5)), 8);
  const cut = intake.getWaveformBlocks().freeze();
  intake.resizeLiveHistory(1, 1);
  expect(intake.getWaveformBlocks().firstMs).toBe(95);
  intake.resizeLiveHistory(8, 8);
  intake.pushWaveformBlocks(batch(135, [0.25, 0.75]), 8);
  expect(intake.getWaveformBlocks().firstMs).toBe(95);
  expect(intake.getWaveformBlocks().latestMs).toBe(140);
  expect(cut.firstMs).toBe(0);
  expect(cut.latestMs).toBe(135);
});

it("restores partial PCM extrema from a frozen column after Live retires its chunk", async () => {
  const reads = [];
  const values = Float32Array.from([-0.25, 0.25, -0.75, 0.5]);
  const live = new WaveformBlockHistory(4000, 1, 20, null, async (token, channels, times) => {
    reads.push({ token, channels, times });
    return times.map(() => values);
  });
  for (let i = 0; i < 2049; i++) live.append(batch(40 * i, values, 20), 0, 120000);
  const cut = live.freeze();
  cut.columns.attach(9);
  const ready = new Promise((resolve) => cut.columns.subscribe(() => resolve(true)));
  cut.queryRange(20, 40);
  await ready;
  expect(reads).toEqual([{ token: 9, channels: 1, times: [[0, 40]] }]);
  expect(cut.queryRange(20, 40)).toEqual({ mins: [-0.75], maxes: [0.5] });
  expect(cut.queryRange(0, 20)).toEqual({ mins: [-0.25], maxes: [0.25] });
  cut.release();
  expect(live.length).toBe(2049);
});
