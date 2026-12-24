/** @vitest-environment jsdom */
import { createElement } from "react";
import { PanelFramesContext } from "./usePanelFrames.js";
import { createPanelFrames } from "../lib/panelFrames.js";
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { peakCheckpoint, subscribePeakChange } from "../lib/levelMeterPeak.js";
import { FrameIntake } from "../lib/FrameIntake.js";
import { createPeakRuntime } from "../lib/peakRuntime.js";
import { usePeakEnvelope } from "./usePeakEnvelope.js";

const base = {
  panelId: "meter",
  epoch: 0,
  enabled: true,
  frozen: false,
  values: [-40],
  samplePeaks: [],
  release: "medium",
  hold: "decay",
  min: -30,
};
afterEach(() => vi.useRealTimers());

it("recovers a transient between paints without moving the bar or undoing a clear", () => {
  vi.useFakeTimers();
  const intake = new FrameIntake({ live: true });
  const push = (timestampMs, peak, visual = false) => {
    const frame = { timestampMs, peakDb: [peak] };
    if (visual) {
      frame.visualHistTick = { timestampMs, waveformMin: [], waveformMax: [] };
      frame.waveformBlocks = [
        { startMs: timestampMs - 40, blockMs: 40, channels: 1, pairs: [-1, 0] },
      ];
    }
    intake.pushFrame(frame, 10, 48000, false, 10);
    return { ...base, history: intake.livePeakFrames, values: frame.peakDb };
  };
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: push(0, -40) });
  act(() => vi.advanceTimersByTime(80));
  push(40, 0);
  rerender(push(80, -40, true));
  expect(result.current.levels[0]).toMatchObject({ line: 0, bar: -40 });
  expect(peakCheckpoint("meter")[2]).toBe(960);
  const queued = push(100, -40);
  act(() => result.current.clear());
  rerender(queued);
  expect(result.current.levels[0].line).toBe(-Infinity);
  rerender(push(120, -40, true));
  expect(result.current.levels[0].line).toBe(-40);
  act(() => result.current.clear());
  push(140, -3);
  rerender(push(160, -40));
  expect(result.current.levels[0]).toMatchObject({ line: -3, bar: -40 });
  expect(peakCheckpoint("meter")[2]).toBe(980);
  const delayed = push(180, -40);
  push(200, -2);
  rerender(delayed);
  expect(result.current.levels[0].line).toBe(-3);
  rerender(push(220, -40));
  expect(result.current.levels[0].line).toBe(-2);
  push(240, null);
  rerender(push(260, -40));
  expect(result.current.levels[0].line).toBe(-2);
});

it("replays only recent Live peaks after wraparound and drops old capture frames", () => {
  vi.useFakeTimers();
  const intake = new FrameIntake({ live: true });
  const history = intake.livePeakFrames;
  const push = (timestampMs, peak) => {
    const peakDb = [peak, -48];
    intake.pushFrame({ timestampMs, peakDb }, 5, 48000);
    return { ...base, history, values: peakDb };
  };
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: push(0, -40) });
  for (let i = 1; i <= history.capacity; i++) push(i * 16, i === 1 ? 0 : -40);
  const end = history.capacity * 16 + 32;
  act(() => vi.advanceTimersByTime(end));
  push(end - 16, -4);
  rerender(push(end, -40));
  expect(result.current.levels.map((c) => c.line)).toEqual([-4, -48]);
  push(end + 16, 0);
  intake.beginCaptureSession();
  rerender(push(16, -40));
  expect(result.current.levels[0].line).toBe(-4);
  intake.reset();
  expect(history.length).toBe(0);
});

it("expires a timed reading below the scale without another audio frame", () => {
  vi.useFakeTimers();
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: base });
  rerender({ ...base, values: [-60] });
  const listener = vi.fn();
  const unsubscribe = subscribePeakChange(listener);
  act(() => vi.advanceTimersByTime(999));
  expect(result.current.levels[0].held).toBe(-40);
  act(() => vi.advanceTimersByTime(1));
  expect(result.current.levels[0].held).toBeUndefined();
  unsubscribe();
  expect(listener).toHaveBeenCalledWith("meter");
  expect(peakCheckpoint("meter")[2]).toBe(0);
});

it("restores a shared Hold after it is hidden when toggled off and back on in Snapshot", () => {
  const live = { ...base, hold: "hold", samplePeaks: [-4] };
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: live });
  rerender({ ...live, frozen: true });
  rerender({ ...live, frozen: true, hold: "off" });
  rerender({ ...live, frozen: true });
  rerender({ ...live, values: [-60] });
  expect(result.current.levels[0].held).toBe(-4);
  rerender({ ...live, samplePeaks: [] });
  expect(result.current.levels[0].line).toBe(-Infinity);
});

it("keeps a reset clear while the bar falls until another measurement arrives", () => {
  vi.useFakeTimers();
  const live = { ...base, hold: "decay", values: [-2] };
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: live });
  rerender({ ...live, values: [-20] });
  act(() => result.current.clear());
  act(() => vi.advanceTimersByTime(100));
  expect(result.current.levels[0].bar).toBeLessThan(-2);
  expect(result.current.levels[0].held).toBeUndefined();
  expect(peakCheckpoint("meter")[1]).toBeNull();
  rerender({ ...live, values: [-21] });
  expect(result.current.levels[0].held).toBe(-21);
});

it("does not treat a range or Release edit as a new sample after reset", () => {
  const live = { ...base, hold: "decay" };
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: live });
  act(() => result.current.clear());
  rerender({ ...live, min: -60, release: "slow" });
  expect(result.current.levels[0].held).toBeUndefined();
});

it("reports remaining hold time at reconnect while the animation is idle", () => {
  vi.useFakeTimers();
  const { rerender } = renderHook(usePeakEnvelope, { initialProps: base });
  rerender({ ...base, values: [-60] });
  act(() => vi.advanceTimersByTime(500));
  expect(peakCheckpoint("meter")[2]).toBe(500);
});

it("does not recapture the same Live frame when leaving Snapshot", () => {
  const live = { ...base, hold: "decay", measurement: {} };
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: live });
  act(() => result.current.clear());
  rerender({ ...live, frozen: true, measurement: {}, values: [-10] });
  rerender({ ...live, values: [...live.values] });
  expect(result.current.levels[0].held).toBeUndefined();
  rerender({ ...live, measurement: {}, values: [-50] });
  expect(result.current.levels[0].held).toBe(-50);
});
it("applies the previous release rate to time elapsed below the scale", () => {
  vi.useFakeTimers();
  const live = { ...base, hold: "off", release: "fast", values: [-32] };
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: live });
  const quiet = { ...live, values: [-60] };
  rerender(quiet);
  act(() => vi.advanceTimersByTime(1000));
  rerender({ ...quiet, release: "slow", min: -60 });
  expect(result.current.levels[0].bar).toBe(-60);
});

it("changes the release rate during Snapshot without sampling history", () => {
  vi.useFakeTimers();
  const live = { ...base, hold: "hold", samplePeaks: [-2], release: "slow", values: [-2] };
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: live });
  const quiet = { ...live, values: [-80] };
  rerender(quiet);
  const snapshot = { ...live, frozen: true, values: [0] };
  rerender(snapshot);
  act(() => vi.advanceTimersByTime(500));
  rerender({ ...snapshot, release: "fast" });
  act(() => vi.advanceTimersByTime(500));
  rerender({ ...quiet, release: "fast" });
  expect(result.current.levels[0]).toMatchObject({ bar: -32, held: -2 });
});

it("replays all retained Live peaks on resume without cutting through a timer sequence", () => {
  vi.useFakeTimers();
  const intake = new FrameIntake({ live: true });
  const push = (timestampMs, peak) => {
    const frame = { timestampMs, peakDb: [peak] };
    intake.pushFrame(frame, 10, 48000, false, 10);
    return { ...base, min: -100, history: intake.livePeakFrames, values: frame.peakDb };
  };
  const start = push(0, -90);
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: start });
  rerender({ ...start, frozen: true });
  let end;
  for (let i = 0; i <= 270; i++) end = push((i + 1) * 40, i % 20 ? -90 : -10 - i / 10);
  act(() => vi.advanceTimersByTime(10840));
  rerender(end);
  expect(result.current.levels[0].captured).toBe(-34);
});

it.each([false, true])(
  "keeps the first bar independent of another channel animating (%s)",
  (moving) => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(usePeakEnvelope, {
      initialProps: { ...base, values: [-80, moving ? -2 : -80] },
    });
    act(() => vi.advanceTimersByTime(100));
    rerender({ ...base, values: [-2, -80] });
    act(() => vi.advanceTimersByTime(20));
    rerender({ ...base, values: [-80, -80] });
    expect(result.current.levels[0].bar).toBeCloseTo(-2.48, 6);
    expect(result.current.levels[0].held).toBe(-2);
  }
);

it("shares fullscreen state, reset and Hardware Display ownership until the last view leaves", () => {
  vi.useFakeTimers();
  const runtime = createPeakRuntime();
  const live = { ...base, runtime, values: [-2], hold: "decay" };
  const split = renderHook(usePeakEnvelope, { initialProps: live });
  const quiet = { ...live, values: [-30] };
  split.rerender({ ...quiet, visible: false });
  expect(vi.getTimerCount()).toBe(0);
  const overlay = renderHook(usePeakEnvelope, { initialProps: quiet });
  expect(overlay.result.current.levels[0].held).toBe(-2);
  act(() => overlay.result.current.clear());
  expect(peakCheckpoint("meter")[1]).toBeNull();
  overlay.unmount();
  split.rerender(quiet);
  expect(split.result.current.levels[0].held).toBeUndefined();
  expect(peakCheckpoint("meter")[1]).toBeNull();
  const next = [-31];
  runtime.ingest(next);
  split.rerender({ ...live, values: next });
  expect(peakCheckpoint("meter")[1]).toBe(-31);
  split.unmount();
  expect(peakCheckpoint("meter")).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it("shares one pending animation per Workbench and preserves panel-local resets", () => {
  vi.useFakeTimers();
  const runtime = createPeakRuntime();
  const live = { ...base, runtime, hold: "decay", values: [-2] };
  const frames = createPanelFrames();
  const wrapper = ({ children }) =>
    createElement(PanelFramesContext.Provider, { value: frames }, children);
  const a = renderHook(usePeakEnvelope, { wrapper, initialProps: live });
  const b = renderHook(usePeakEnvelope, { wrapper, initialProps: { ...live, panelId: "second" } });
  const quiet = { ...live, values: [-30] };
  runtime.ingest(quiet.values);
  a.rerender(quiet);
  b.rerender({ ...quiet, panelId: "second" });
  expect(vi.getTimerCount()).toBe(1);
  act(() => vi.advanceTimersByTime(32));
  expect(a.result.current.levels[0].bar).toEqual(b.result.current.levels[0].bar);
  act(() => a.result.current.clear());
  expect(peakCheckpoint("meter")[1]).toBeNull();
  expect(peakCheckpoint("second")[1]).toBe(-2);
  a.unmount();
  expect(vi.getTimerCount()).toBe(1);
  b.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps falling through silent channels represented by null", () => {
  vi.useFakeTimers();
  const runtime = createPeakRuntime();
  const live = { ...base, runtime, values: [-2], hold: "off" };
  const view = renderHook(usePeakEnvelope, { initialProps: live });
  const measurement = [null];
  runtime.ingest(measurement);
  view.rerender({ ...live, measurement, values: [-Infinity] });
  act(() => vi.advanceTimersByTime(500));
  expect(view.result.current.levels[0].bar).toBeCloseTo(-14, 0);
});

it("ignores an empty delivery and a repeated measurement after reset", () => {
  const runtime = createPeakRuntime();
  const live = { ...base, runtime, values: [-2], hold: "decay" };
  const view = renderHook(usePeakEnvelope, { initialProps: live });
  act(() => view.result.current.clear());
  runtime.ingest([]);
  runtime.ingest(live.values);
  expect(peakCheckpoint("meter")).toEqual([-2, null, 0]);
});

it("updates the session Hold when a reset reuses the same peak frame across views", () => {
  const runtime = createPeakRuntime();
  const live = { ...base, runtime, measurement: [-40], hold: "hold", samplePeaks: [-4] };
  const split = renderHook(usePeakEnvelope, { initialProps: live });
  const overlay = renderHook(usePeakEnvelope, { initialProps: { ...live, values: [-40] } });
  overlay.rerender({ ...live, values: [-40], samplePeaks: [] });
  expect(peakCheckpoint("meter")[1]).toBeNull();
  overlay.unmount();
  split.rerender({ ...live, samplePeaks: [] });
  expect(split.result.current.levels[0].line).toBe(-Infinity);
});

it.each([60, 90, 120, 144, 165, 240])(
  "keeps meter release and Hold tied to elapsed time at %i Hz",
  (hz) => {
    let now = 0;
    const frames = new Set();
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const request = vi.spyOn(window, "requestAnimationFrame").mockImplementation((fn) => {
      frames.add(fn);
      return 1;
    });
    const cancel = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => frames.clear());
    try {
      const live = { ...base, values: [-3], min: -72 };
      const meter = renderHook(usePeakEnvelope, { initialProps: live });
      const quiet = { ...live, values: [-66] };
      meter.rerender(quiet);
      for (let tick = 1; tick <= hz; tick++) {
        now = (tick * 1000) / hz;
        expect(frames.size).toBe(1);
        const [draw] = frames;
        frames.clear();
        act(() => draw(now));
        const { bar, held } = meter.result.current.levels[0];
        expect(bar).toBeCloseTo(-3 - (24 * now) / 1000, 8);
        expect(held).toBe(tick === hz ? undefined : -3);
      }
      // Skip a quarter second of display callbacks. The next paint catches up once.
      now = 1250;
      const [draw] = frames;
      frames.clear();
      act(() => draw(now));
      expect(meter.result.current.levels[0].bar).toBeCloseTo(-33, 8);
      expect(meter.result.current.levels[0].line).toBeLessThan(-3);
      meter.rerender({ ...quiet, visible: false });
      expect(frames.size).toBe(0);
      meter.unmount();
    } finally {
      cancel.mockRestore();
      request.mockRestore();
      clock.mockRestore();
    }
  }
);

it("samples the host envelope after Stop without acquiring it or changing its Hold", () => {
  vi.useFakeTimers();
  const runtime = createPeakRuntime();
  runtime.reconcile([{ panelId: "meter", release: "medium", hold: "decay" }], 0);
  runtime.ingest([-5], [], null);
  vi.advanceTimersByTime(50);
  runtime.ingest([-40], [], null);
  const attach = vi.spyOn(runtime, "attach");
  const sync = vi.spyOn(runtime, "sync");
  const { result } = renderHook(() => usePeakEnvelope({ ...base, runtime, readOnly: true }));
  expect(result.current.levels[0].held).toBe(-5);
  act(() => result.current.clear());
  expect(runtime.sample("meter")[0].held).toBe(-5);
  act(() => vi.advanceTimersByTime(1500));
  expect(result.current.levels[0].bar).toBeLessThan(-30);
  expect(result.current.levels[0].held).toBeUndefined();
  expect(attach).not.toHaveBeenCalled();
  expect(sync).not.toHaveBeenCalled();
});

it("samples a reset publication even when no new measurements arrive", () => {
  const runtime = createPeakRuntime();
  runtime.reconcile([{ panelId: "meter", release: "medium", hold: "hold" }], 0);
  const samplePeaks = [-3],
    values = [-40];
  runtime.ingest(values, samplePeaks, null);
  const publication = { peakDb: values, samplePeakMaxByChannel: samplePeaks };
  const { result, rerender } = renderHook(
    (measurement) =>
      usePeakEnvelope({
        ...base,
        hold: "hold",
        runtime,
        readOnly: true,
        values,
        samplePeaks,
        measurement,
      }),
    { initialProps: publication }
  );
  expect(result.current.levels[0].held).toBe(-3);
  runtime.resetSamplePeakMax();
  rerender({ ...publication });
  expect(result.current.levels[0].held).toBeUndefined();
  expect(result.current.levels[0].line).toBe(-Infinity);
});
