import { afterEach, expect, it, vi } from "vitest";
import { createLiveHistoryScheduler } from "./liveHistoryScheduler.js";

afterEach(() => vi.restoreAllMocks());

function setup() {
  const scheduler = createLiveHistoryScheduler(33, 14);
  const buffers = { histSourceList: [], waveformBlocks: [], visualWaveformHist: [] };
  const view = {
    readerId: 1,
    version: 3,
    display: {},
    boundary: { streamId: 4, resetVersion: 2, measurementId: 8 },
    intake: {
      getLoudnessHistory: () => buffers.histSourceList,
      getWaveformBlocks: () => buffers.waveformBlocks,
      getVisualWaveformHist: () => buffers.visualWaveformHist,
    },
  };
  const current = { ...buffers, readerView: view, sourceMode: "live", running: true };
  const sent = [];
  const advance = (changes = {}, offsetSec = 0) => {
    const next = { ...view, ...changes };
    scheduler.advance({
      next,
      current,
      fastWaveform: true,
      panels: ["spectrogram", "waveform", "levelMeter"].map((moduleId) => ({ moduleId })),
      times: new Map([[1, { requested: { offsetSec } }]]),
      sendHistory: () => sent.push("history"),
      sendRows: (panel) => sent.push(panel.moduleId),
    });
    return scheduler.handled(next);
  };
  return { view, current, sent, advance, scheduler };
}

it("leaves Spectrogram pending when React commits a fast Waveform update after the panel interval", () => {
  let now = 100;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const { advance, scheduler, view, current } = setup();
  advance();
  const next = { ...view };
  now += 17;
  scheduler.advance({
    next,
    current,
    times: new Map(),
    fastWaveform: true,
    panels: [{ moduleId: "waveform" }, { moduleId: "spectrogram" }],
    sendHistory: vi.fn(),
    sendRows: vi.fn(),
  });
  now += 20;
  expect(scheduler.handled(next)).toBe(true);
  expect(scheduler.handled(next, "spectrogram")).toBe(false);
});

it("advances fast Waveform between regular Live updates and leaves trailing work for the view", () => {
  let now = 100;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const { advance, sent } = setup();
  expect(advance()).toBe(true);
  now += 5;
  expect(advance()).toBe(false);
  now += 12;
  expect(advance()).toBe(true);
  now += 20;
  expect(advance()).toBe(true);
  expect(sent).toEqual([
    "history",
    "spectrogram",
    "waveform",
    "history",
    "waveform",
    "history",
    "spectrogram",
    "waveform",
  ]);
});

it("never sends rows for a transition through the previous Live window", () => {
  const { view, current, sent, advance } = setup();
  for (const change of [
    { readerId: 2 },
    { version: 4 },
    { display: {} },
    { snapshot: { position: {} } },
    { boundary: { ...view.boundary, streamId: 5 } },
    { boundary: { ...view.boundary, resetVersion: 3 } },
    { boundary: { ...view.boundary, measurementId: 9 } },
  ])
    expect(advance(change)).toBe(false);
  expect(advance({}, 1)).toBe(false);
  current.sourceMode = "file";
  expect(advance()).toBe(false);
  current.sourceMode = "live";
  current.histSourceList = [];
  expect(advance()).toBe(false);
  expect(sent).toEqual([]);
  current.histSourceList = view.intake.getLoudnessHistory();
  expect(advance()).toBe(true);
});
