import { describe, expect, it } from "vitest";
import {
  PLAYBACK_SILENCE_HOLD_MS,
  createChannelPlaybackMaxTracker,
  frozenPlaybackMax,
  createPlaybackMaxTracker,
  hasPlaybackSignal,
  updateChannelPlaybackMax,
  updatePlaybackMax,
} from "./levelMeterPlaybackMax.js";

describe("hasPlaybackSignal", () => {
  it("needs a finite reading above the floor", () => {
    expect(hasPlaybackSignal([-Infinity, -80])).toBe(false);
    expect(hasPlaybackSignal([-80, -40])).toBe(true);
    expect(hasPlaybackSignal(-69)).toBe(true);
    expect(hasPlaybackSignal(Number.NaN)).toBe(false);
    expect(hasPlaybackSignal(undefined)).toBe(false);
  });
});

describe("updatePlaybackMax", () => {
  const frame = (overrides) => ({ enabled: true, mode: "momentary", audible: true, ...overrides });

  it("tracks the maximum during playback and ignores unavailable readings", () => {
    const tracker = createPlaybackMaxTracker("momentary");
    expect(updatePlaybackMax(tracker, frame({ value: -30, nowMs: 0 }))).toBe(-30);
    expect(updatePlaybackMax(tracker, frame({ value: -20, nowMs: 16 }))).toBe(-20);
    expect(updatePlaybackMax(tracker, frame({ value: -25, nowMs: 32 }))).toBe(-20);
    expect(updatePlaybackMax(tracker, frame({ value: Number.NaN, nowMs: 48 }))).toBe(-20);
  });

  it("holds through silence and restarts with the next playback", () => {
    const tracker = createPlaybackMaxTracker("momentary");
    updatePlaybackMax(tracker, frame({ value: -12, nowMs: 0 }));
    expect(updatePlaybackMax(tracker, frame({ audible: false, value: -60, nowMs: 100 }))).toBe(-12);
    // A short gap keeps the same playback.
    expect(updatePlaybackMax(tracker, frame({ value: -30, nowMs: 200 }))).toBe(-12);
    updatePlaybackMax(tracker, frame({ audible: false, value: -60, nowMs: 300 }));
    const held = updatePlaybackMax(
      tracker,
      frame({ audible: false, value: -60, nowMs: 300 + PLAYBACK_SILENCE_HOLD_MS })
    );
    expect(held).toBe(-12);
    // Silence lasted long enough: the next signal starts a new playback.
    expect(
      updatePlaybackMax(tracker, frame({ value: -30, nowMs: 301 + PLAYBACK_SILENCE_HOLD_MS }))
    ).toBe(-30);
  });

  it("clears when disabled or when the mode changes", () => {
    const tracker = createPlaybackMaxTracker("momentary");
    updatePlaybackMax(tracker, frame({ value: -12, nowMs: 0 }));
    expect(updatePlaybackMax(tracker, frame({ enabled: false, value: -12, nowMs: 16 }))).toBe(
      -Infinity
    );
    updatePlaybackMax(tracker, frame({ value: -12, nowMs: 32 }));
    expect(updatePlaybackMax(tracker, frame({ mode: "shortTerm", value: -18, nowMs: 48 }))).toBe(
      -18
    );
  });

  it("does not depend on rendering: frames alone drive it", () => {
    const tracker = createPlaybackMaxTracker("shortTerm");
    let last;
    for (let i = 0; i < 600; i++) {
      last = updatePlaybackMax(tracker, {
        enabled: true,
        mode: "shortTerm",
        audible: true,
        value: -30 + (i % 100) / 10,
        nowMs: i * 16,
      });
    }
    expect(last).toBeCloseTo(-20.1, 5);
  });
});

describe("updateChannelPlaybackMax", () => {
  const frame = (overrides) => ({ enabled: true, mode: "rms", ...overrides });

  it("reuses unchanged maxima and preserves previous readings on a new peak", () => {
    const tracker = createChannelPlaybackMaxTracker("rms");
    const push = (values) => updateChannelPlaybackMax(tracker, frame({ values, nowMs: 10 }));
    const first = push([-2, -8]);
    expect(push([-10, -20])).toBe(first);
    expect(push([-15, -1])).toEqual([-2, -1]);
    expect(first).toEqual([-2, -8]);
  });

  it("tracks each channel separately", () => {
    const tracker = createChannelPlaybackMaxTracker("rms");
    expect(updateChannelPlaybackMax(tracker, frame({ values: [-30, -40], nowMs: 0 }))).toEqual([
      -30, -40,
    ]);
    expect(updateChannelPlaybackMax(tracker, frame({ values: [-35, -20], nowMs: 16 }))).toEqual([
      -30, -20,
    ]);
  });

  it("holds through silence and restarts with the next playback, like the single-value tracker", () => {
    const tracker = createChannelPlaybackMaxTracker("rms");
    updateChannelPlaybackMax(tracker, frame({ values: [-30, -40], nowMs: 0 }));
    expect(updateChannelPlaybackMax(tracker, frame({ values: [-90, -90], nowMs: 100 }))).toEqual([
      -30, -40,
    ]);
    // Long silence: the latest playback's maxima stay.
    expect(updateChannelPlaybackMax(tracker, frame({ values: [-90, -90], nowMs: 10_000 }))).toEqual(
      [-30, -40]
    );
    // Signal after the hold time starts a new playback.
    expect(updateChannelPlaybackMax(tracker, frame({ values: [-36, -38], nowMs: 10_016 }))).toEqual(
      [-36, -38]
    );
  });

  it("keeps the same playback across a gap shorter than the hold time", () => {
    const tracker = createChannelPlaybackMaxTracker("rms");
    updateChannelPlaybackMax(tracker, frame({ values: [-30, -40], nowMs: 0 }));
    updateChannelPlaybackMax(tracker, frame({ values: [-90, -90], nowMs: 100 }));
    expect(
      updateChannelPlaybackMax(
        tracker,
        frame({ values: [-36, -20], nowMs: 99 + PLAYBACK_SILENCE_HOLD_MS })
      )
    ).toEqual([-30, -20]);
  });
});

it("replays frozen measurements through the cursor in either scrub direction", () => {
  const rows = Array.from({ length: 520 }, (_, i) => ({
    timestampMs: i * 100,
    peakDb: [-20],
    rmsDb: [i === 300 ? -1 : -25],
    momentary: i === 300 ? -3 : -30,
  }));
  for (let i = 505; i < 514; i++) rows[i].peakDb = [-100];
  const read = frozenPlaybackMax(rows, rows);
  expect(read("momentary", 512)).toBe(-3);
  expect(read("momentary", 514)).toBe(-30);
  expect(read("momentary", 299)).toBe(-30);
  expect(read("rms", 300)).toEqual([-1]);
  expect(read("rms", 299)).toEqual([-25]);
  expect(read("rms", -1)).toEqual([]);
});
