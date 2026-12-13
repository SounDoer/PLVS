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
  release: "medium",
  hold: "3s",
  min: -30,
};
afterEach(() => vi.useRealTimers());

it("expires a timed reading below the scale without another audio frame", () => {
  vi.useFakeTimers();
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: base });
  rerender({ ...base, values: [-60] });
  const listener = vi.fn();
  const unsubscribe = subscribePeakChange(listener);
  act(() => vi.advanceTimersByTime(2999));
  expect(result.current.levels[0].held).toBe(-40);
  act(() => vi.advanceTimersByTime(1));
  expect(result.current.levels[0].held).toBeUndefined();
  unsubscribe();
  expect(listener).toHaveBeenCalledWith("meter");
  expect(peakCheckpoint("meter")[2]).toBe(0);
});

it("clears an Infinite capture when toggled off and back on in Snapshot", () => {
  const live = { ...base, hold: "infinite" };
  const { result, rerender } = renderHook(usePeakEnvelope, { initialProps: live });
  rerender({ ...live, frozen: true });
  rerender({ ...live, frozen: true, hold: "off" });
  rerender({ ...live, frozen: true });
  rerender({ ...live, values: [-60] });
  expect(result.current.levels[0].held).toBe(-60);
});
