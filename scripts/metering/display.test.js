import { describe, it, expect } from "vitest";
import { displaySignals } from "./displaySignals.mjs";
import { waveformCases } from "./displayWaveform.mjs";
import { statsCases } from "./displayStats.mjs";
import { spectrogramCases } from "./displaySpectrogram.mjs";
import { evaluate } from "./report.mjs";

const signals = displaySignals();
function check(fixture, input) {
  const { id, checks } = fixture;
  return evaluate({ id, checks }, fixture.measure(input))
    .checks.filter((c) => c.status === "fail")
    .map((c) => c.metric);
}

describe("display verification", () => {
  it("catches a left/right swap and a peak lost at the end of a File checkpoint", () => {
    const fixture = waveformCases(signals).find((c) => c.id === "waveform/file-seek");
    const rows = [
      [
        [-0.5, -0.375],
        [0.75, 0.5],
      ],
      [
        [-0.625, 0],
        [0.875, 0],
      ],
      [
        [0, -0.75],
        [0, 0.25],
      ],
      [
        [-0.25, 0],
        [0.375, 0],
      ],
      [
        [-0.9375, 0],
        [0, 0.9375],
      ],
    ].map(([waveformMin, waveformMax], i) => ({
      timestampMs: Math.min(450, (i + 1) * 100),
      waveformMin,
      waveformMax,
      waveformSubCount: i === 4 ? 10 : 19,
    }));
    const input = {
      pulses: {
        file: [{ loudnessHistBatch: rows }],
        summary: { maximaLocations: { samplePeakMax: { channelIndex: 0, framePosition: 21503 } } },
      },
    };
    expect(check(fixture, input)).toEqual([]);
    rows[1].waveformMax[0] = 0;
    expect(check(fixture, input)).toEqual(["frames 4800..9599"]);
    rows[1].waveformMax = [0, 0.875];
    expect(check(fixture, input)).toEqual(["frames 4800..9599"]);
  });

  it("rejects a stale column even if another row has the same frequency", () => {
    const fixture = spectrogramCases().find((c) => c.id === "spectrogram/replay");
    const live = Array.from({ length: 24 }, () => ({
      visualHistTick: { spectrumByKey: { left: { bandCentersHz: [750], smoothDb: [-12.25] } } },
    }));
    const raw = live.map((_, i) => ({ samples: (i + 1) * 4800 }));
    expect(check(fixture, { sweep: { live, raw } })).toEqual([]);
    raw[3].samples += 48;
    expect(check(fixture, { sweep: { live, raw } })).toContain("frozen");
  });

  it("detects twice-applied Tilt even when the same band wins", () => {
    const fixture = spectrogramCases().find((c) => c.id === "spectrogram/tilt");
    expect(check(fixture, {})).toEqual([]);
    fixture.input.db = [-48, -30, -28];
    expect(check(fixture, {})).toEqual(["level", "interpolated"]);
  });

  it("evaluates displayed precision separately for the readout, profile, CLI and exports", () => {
    const fixture = statsCases(signals).find((c) => c.id === "stats/profile-ok");
    const frame = { integrated: -18.62 };
    const levels = {
      raw: [frame],
      live: [frame],
      file: [frame],
      decoded: 192000,
      summary: { integratedLufs: -18.62, channels: 2 },
    };
    expect(check(fixture, { levels })).toEqual([]);
    levels.summary.integratedLufs = -18.66;
    expect(check(fixture, { levels })).toEqual(["report", "CSV"]);
  });
});
