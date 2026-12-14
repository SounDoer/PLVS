/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { peakCheckpoint, subscribePeakChange } from "../lib/levelMeterPeak.js";
import { FrameIntake } from "../lib/FrameIntake.js";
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
