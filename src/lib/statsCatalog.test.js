import { describe, expect, it } from "vitest";
import {
  STATS_META,
  STATS_CANONICAL_ORDER,
  STATS_OPTIONS,
  ldrText,
  buildStatsMetrics,
  buildStatsValues,
  roundToStatPrecision,
} from "./statsCatalog.js";

describe("statsCatalog", () => {
  it("lists the 12 loudness ids first, then the cross-domain readouts last", () => {
    expect(STATS_CANONICAL_ORDER).toEqual([
      "momentary",
      "shortTerm",
      "integrated",
      "momentaryMax",
      "shortTermMax",
      "lra",
      "psr",
      "plr",
      "dialogueCoverage",
      "dialogueIntegrated",
      "dialogueRange",
      "loudnessToDialogueRatio",
      "truePeak",
      "correlation",
      "sideToMid",
    ]);
  });

  it("gives every catalog id a meta entry with a non-empty hint", () => {
    for (const id of STATS_CANONICAL_ORDER) {
      expect(STATS_META[id]).toBeTruthy();
      expect(typeof STATS_META[id].label).toBe("string");
      expect(STATS_META[id].label.length).toBeGreaterThan(0);
      expect(typeof STATS_META[id].shortLabel).toBe("string");
      expect(STATS_META[id].shortLabel.length).toBeGreaterThan(0);
      expect(typeof STATS_META[id].hint).toBe("string");
      expect(STATS_META[id].hint.length).toBeGreaterThan(0);
    }
  });

  it("defines the agreed medium-width short labels", () => {
    expect(
      Object.fromEntries(STATS_CANONICAL_ORDER.map((id) => [id, STATS_META[id].shortLabel]))
    ).toEqual({
      momentary: "M",
      shortTerm: "ST",
      integrated: "I",
      momentaryMax: "M Max",
      shortTermMax: "ST Max",
      lra: "LRA",
      psr: "PSR",
      plr: "PLR",
      dialogueCoverage: "Dlg Cov",
      dialogueIntegrated: "DL",
      dialogueRange: "Dlg Rng",
      loudnessToDialogueRatio: "LDR",
      truePeak: "TP Max",
      correlation: "Corr",
      sideToMid: "S/M",
    });
  });

  it("uses dBTP for True Peak Max and an empty unit for Correlation", () => {
    expect(STATS_META.truePeak.unit).toBe("dBTP");
    expect(STATS_META.correlation.unit).toBe("");
  });

  it("derives STATS_OPTIONS in canonical order with id/label/hint", () => {
    expect(STATS_OPTIONS.map((o) => o.id)).toEqual(STATS_CANONICAL_ORDER);
    const truePeak = STATS_OPTIONS.find((o) => o.id === "truePeak");
    expect(truePeak.label).toBe("True Peak Max");
    expect(truePeak.hint.length).toBeGreaterThan(0);
  });

  it("formats LDR as Programme Loudness minus Dialogue Loudness", () => {
    expect(ldrText(-22, -20)).toBe("+2.0");
    expect(ldrText(-18, -20)).toBe("-2.0");
    expect(ldrText(-Infinity, -20)).toBe("-");
  });

  it("builds a single metrics array including True Peak Max and Correlation", () => {
    const metrics = buildStatsMetrics({
      momentary: -20,
      shortTerm: -18,
      integrated: -19,
      mMax: -10,
      stMax: -12,
      lra: 3,
      tpMax: -1,
      dialoguePercent: 62,
      dialogueIntegrated: -21,
      dialogueLra: 2,
      correlation: 0.85,
      sideToMidDb: -14.2,
    });
    const byId = Object.fromEntries(metrics.map((m) => [m.id, m]));

    expect(metrics.map((m) => m.id)).toEqual(STATS_CANONICAL_ORDER);
    expect(byId.truePeak.value).toBe("-1.0");
    expect(byId.truePeak.unit).toBe("dBTP");
    expect(byId.correlation.value).toBe("0.85");
    expect(byId.correlation.unit).toBe("");
    expect(byId.sideToMid.value).toBe("-14.2");
    expect(byId.sideToMid.unit).toBe("dB");
    // PSR = tpMax - shortTerm = -1 - (-18) = 17.0
    expect(byId.psr.value).toBe("17.0");
    expect(byId.dialogueCoverage.value).toBe("62");
  });

  it("rounds to the decimals each metric is displayed at", () => {
    expect(roundToStatPrecision("integrated", -23.456789)).toBe(-23.5);
    expect(roundToStatPrecision("correlation", 0.318)).toBe(0.32);
    expect(roundToStatPrecision("dialogueCoverage", 61.7)).toBe(62);
    expect(roundToStatPrecision("integrated", undefined)).toBeUndefined();
  });

  it("shows a dash for Correlation when the value is not finite", () => {
    const metrics = buildStatsMetrics({ correlation: -Infinity });
    const correlation = metrics.find((m) => m.id === "correlation");
    expect(correlation.value).toBe("-");
  });

  it("shows a dash for Correlation when there is no audio signal", () => {
    const metrics = buildStatsMetrics({ peakDb: [-Infinity, -120], correlation: 0 });
    const correlation = metrics.find((m) => m.id === "correlation");
    expect(correlation.value).toBe("-");
  });

  it("treats the dialogue range as unmeasured when no dialogue was detected", () => {
    const audio = { dialogueIntegrated: -Infinity, dialogueLra: 0, integrated: -20 };

    expect(buildStatsValues(audio).dialogueRange).toBe(-Infinity);
    expect(buildStatsMetrics(audio).find((metric) => metric.id === "dialogueRange").value).toBe(
      "-"
    );
  });

  it("keeps a dialogue range of zero once dialogue was measured", () => {
    const audio = { dialogueIntegrated: -24, dialogueLra: 0, integrated: -20 };

    expect(buildStatsValues(audio).dialogueRange).toBe(0);
    expect(buildStatsMetrics(audio).find((metric) => metric.id === "dialogueRange").value).toBe(
      "0.0"
    );
  });
});

it("marks only affected Live readings and keeps the same hint during recovery", () => {
  const metrics = (precisionLimited, integrated) =>
    Object.fromEntries(
      buildStatsMetrics({
        integrated,
        tpMax: -1,
        dialogueIntegrated: -24,
        lra: 5,
        precisionLimited,
      }).map((metric) => [metric.id, metric])
    );
  const estimate = metrics(1, -23.02);
  expect(estimate.integrated.value).toBe("≈-23.0");
  expect(estimate.plr.value).toBe("≈22.0");
  expect(estimate.loudnessToDialogueRatio.value).toBe("≈+1.0");
  expect(estimate.lra.value).toBe("5.0");
  const missing = metrics(1, -Infinity);
  expect(missing.integrated.value).toBe("≈ —");
  expect(missing.integrated.hint).toBe(estimate.integrated.hint);
  expect(metrics(2, -23).lra.value).toBe("≈5.0");
  expect(metrics(0, -23).integrated.value).toBe("-23.0");
});
