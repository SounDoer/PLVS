/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { peakCheckpoint, subscribePeakChange } from "../lib/levelMeterPeak.js";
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
  const history = {
    version: 1,
    length: 3,
    timestampAt: (i) => i * 40,
    rowAt: (i) => ({ timestampMs: i * 40, waveformMin: [i === 1 ? -1 : 0], waveformMax: [0] }),
  };
  const live = { ...base, history };
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: live });
  act(() => vi.advanceTimersByTime(80));
  history.version += 2;
  rerender({ ...live, values: [-40] });
  expect(result.current.levels[0]).toMatchObject({ line: 0, bar: -40 });
  expect(peakCheckpoint("meter")[2]).toBe(960);
  act(() => result.current.clear());
  rerender({ ...live, values: [-40] });
  expect(result.current.levels[0].line).toBe(-40);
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
