import { measuredFileSession } from "../testing/fileAnalysisSession.js";
import { describe, expect, it } from "vitest";
import {
  buildFileAnalysisReport,
  defaultFileAnalysisReportName,
  stringifyFileAnalysisReport,
} from "./fileAnalysisReport.js";

const COMPLETE_SESSION = measuredFileSession();

const BROADCAST = {
  mode: "saved",
  id: "p1",
  name: "Broadcast",
  document: {
    id: "p1",
    name: "Broadcast",
    referenceLufs: -23,
    rules: [
      { metricId: "integrated", op: ">", value: -22.5, severity: "fail" },
      { metricId: "integrated", op: "<", value: -23.5, severity: "fail" },
      { metricId: "truePeak", op: ">", value: -2, severity: "fail" },
      { metricId: "psr", op: "<", value: 8, severity: "warn" },
      { metricId: "lra", op: ">", value: undefined, severity: "fail" },
    ],
  },
};

describe("fileAnalysisReport", () => {
  it.each([
    [[], "notEvaluated", { ok: 0, warn: 0, fail: 0, notEvaluated: 0 }],
    [
      [{ metricId: "integrated", op: ">", value: -23, severity: "fail" }],
      "ok",
      { ok: 1, warn: 0, fail: 0, notEvaluated: 0 },
    ],
    [
      [{ metricId: "psr", op: "<", value: 8, severity: "warn" }],
      "notEvaluated",
      { ok: 0, warn: 0, fail: 0, notEvaluated: 1 },
    ],
    [
      [
        { metricId: "integrated", op: ">", value: -24, severity: "warn" },
        { metricId: "psr", op: "<", value: 8, severity: "warn" },
      ],
      "warn",
      { ok: 0, warn: 1, fail: 0, notEvaluated: 1 },
    ],
    [
      [
        { metricId: "integrated", op: ">", value: -24, severity: "warn" },
        { metricId: "integrated", op: ">", value: -23.11, severity: "fail" },
      ],
      "warn",
      { ok: 0, warn: 1, fail: 0, notEvaluated: 0 },
    ],
  ])("counts configured metrics once at display precision (%#)", (rules, overall, counts) => {
    const report = buildFileAnalysisReport(COMPLETE_SESSION, {
      loudnessProfile: { ...BROADCAST, document: { ...BROADCAST.document, rules } },
    });
    expect(report.loudnessProfile).toMatchObject({ overall, counts });
  });

  it("excludes moment rules but retains unavailable whole-file checks", () => {
    const report = (id) =>
      buildFileAnalysisReport(
        { ...COMPLETE_SESSION, summary: { ...COMPLETE_SESSION.summary, mMaxLufs: null } },
        {
          loudnessProfile: {
            ...BROADCAST,
            document: {
              ...BROADCAST.document,
              rules: ["momentary", "shortTerm", id].map((metricId) => ({
                metricId,
                op: ">",
                value: -6,
                severity: "warn",
              })),
            },
          },
        }
      ).loudnessProfile;
    expect(report("integrated")).toMatchObject({
      overall: "ok",
      excludedMetrics: ["momentary", "shortTerm"],
    });
    expect(report("momentaryMax").overall).toBe("notFullyEvaluated");
  });
  it("exports actual duration and content identity without private paths", () => {
    const result = buildFileAnalysisReport({
      ...COMPLETE_SESSION,
      metadata: {
        ...COMPLETE_SESSION.metadata,
        path: "C:/private/mix.wav",
        durationMs: 15000,
        sourceVersion: {
          canonicalPath: "C:/private/mix.wav",
          sha256: "identity",
          byteLength: 1000,
        },
      },
    });
    expect(result.source).toMatchObject({
      durationMs: 10000,
      declaredDurationMs: 15000,
      version: { sha256: "identity", byteLength: 1000 },
    });
    expect(stringifyFileAnalysisReport(result)).not.toMatch(/private|canonicalPath|mixes/);
  });

  it("distinguishes no speech, detector failure, silence and insufficient duration", () => {
    const noSpeech = buildFileAnalysisReport({
      ...COMPLETE_SESSION,
      summary: { ...COMPLETE_SESSION.summary, dialogueIntegrated: null, dialoguePercent: 0 },
    });
    expect(noSpeech.unavailableReasons.dialogueLoudnessLufs).toBe("noDialogue");
    expect(noSpeech.summary.dialogueCoveragePercent).toBe(0);
    const failed = buildFileAnalysisReport({
      ...COMPLETE_SESSION,
      summary: { ...COMPLETE_SESSION.summary, dialogueDetectionError: "runtimeFailed" },
    });
    expect(failed.unavailableReasons.dialogueCoveragePercent).toBe("detectorFailed");
    expect(failed.summary.dialogueCoveragePercent).toBeNull();
    const silence = buildFileAnalysisReport({
      ...COMPLETE_SESSION,
      decodedFrames: 48000,
      summary: { ...COMPLETE_SESSION.summary, integratedLufs: null, stMaxLufs: null },
    });
    expect(silence.unavailableReasons).toMatchObject({
      integratedLufs: "belowMeasurementFloor",
      stMaxLufs: "insufficientData",
    });
  });
  it("builds a stable JSON report from a completed file session", () => {
    const report = buildFileAnalysisReport(COMPLETE_SESSION, {
      appVersion: "0.6.4",
      exportedAt: "2026-07-06T12:30:00.000Z",
    });

    expect(report).toMatchObject({
      schemaVersion: 3,
      reportType: "fileAnalysis",
      exportedAt: "2026-07-06T12:30:00.000Z",
      app: { name: "PLVS", version: "0.6.4" },
      source: {
        fileName: "final_mix.wav",
        container: "wav",
        durationMs: 10_000,
        selectedTrack: {
          index: 0,
          codec: "pcm_s16le",
          sampleRateHz: 48_000,
          channels: 2,
          language: "eng",
        },
      },
      analysis: {
        analyzedAt: "2026-07-06T12:00:00.000Z",
        decodedFrames: 480_000,
        dialogue: {
          enabled: true,
          engine: "firered",
          metricAlgorithmVersion: 1,
          engineConfiguration: null,
          multichannelFusion: null,
          error: null,
        },
      },
      summary: {
        durationMs: 10_000,
        sampleRateHz: 48_000,
        channelCount: 2,
        integratedLufs: -23.1,
        lra: 4.2,
        mMaxLufs: -18.5,
        stMaxLufs: -20.2,
        truePeakMaxDbtp: -1.0,
        samplePeakMaxLDb: -2.4,
        samplePeakMaxRDb: -2.1,
        samplePeakMaxDb: -2.1,
        dialogueLoudnessLufs: -24.0,
        dialogueCoveragePercent: 62.5,
        dialogueRangeLu: 2.5,
      },
      history: { completeTimeline: true },
    });
    expect(report.summary.loudnessToDialogueRatioLu).toBeCloseTo(0.9, 10);
  });

  it("uses null for non-finite and disabled dialogue report values", () => {
    const report = buildFileAnalysisReport(
      {
        ...COMPLETE_SESSION,
        summary: {
          ...COMPLETE_SESSION.summary,
          mMaxLufs: -Infinity,
          stMaxLufs: Infinity,
          dialogueIntegrated: -Infinity,
          dialogueLra: 0,
        },
        analysisSettings: { dialogue: { enabled: false, engine: "firered" } },
      },
      { exportedAt: "2026-07-06T12:30:00.000Z" }
    );

    expect(report.summary.mMaxLufs).toBeNull();
    expect(report.summary.stMaxLufs).toBeNull();
    expect(report.summary.dialogueLoudnessLufs).toBeNull();
    expect(report.summary.loudnessToDialogueRatioLu).toBeNull();
    expect(report.summary.dialogueCoveragePercent).toBeNull();
    expect(report.summary.dialogueRangeLu).toBeNull();
    expect(report.analysis.dialogue).toEqual({
      enabled: false,
      engine: null,
      metricAlgorithmVersion: null,
      engineConfiguration: null,
      multichannelFusion: null,
      error: null,
    });
    expect(JSON.parse(stringifyFileAnalysisReport(report)).summary.mMaxLufs).toBeNull();
  });

  it("records a dialogue detector failure while preserving programme results", () => {
    const report = buildFileAnalysisReport({
      ...COMPLETE_SESSION,
      summary: {
        ...COMPLETE_SESSION.summary,
        dialogueIntegrated: -Infinity,
        dialoguePercent: -Infinity,
        dialogueDetectionError: "runtimeFailed",
      },
    });

    expect(report.analysis.dialogue.error).toBe("runtimeFailed");
    expect(report.summary.integratedLufs).toBe(-23.1);
    expect(report.summary.dialogueLoudnessLufs).toBeNull();
  });

  it("requires a completed session with a summary", () => {
    expect(() => buildFileAnalysisReport({ state: "analyzing" })).toThrow(
      "completed file analysis"
    );
  });

  it("builds a safe default report filename", () => {
    expect(defaultFileAnalysisReportName({ fileName: "final:mix?.wav" })).toBe(
      "plvs-report-final-mix-.json"
    );
  });

  it("records an off profile when none is in force", () => {
    const report = buildFileAnalysisReport(COMPLETE_SESSION, {
      exportedAt: "2026-07-06T12:30:00.000Z",
    });

    expect(report.loudnessProfile).toEqual({
      mode: "off",
      id: null,
      name: null,
      rules: [],
      byMetric: {},
      excludedMetrics: [],
      referenceLufs: null,
      overall: "notEvaluated",
      counts: { ok: 0, warn: 0, fail: 0, notEvaluated: 0 },
    });
  });

  it("judges whole-file readings against the profile and records its filled rules", () => {
    const report = buildFileAnalysisReport(COMPLETE_SESSION, {
      exportedAt: "2026-07-06T12:30:00.000Z",
      loudnessProfile: BROADCAST,
    });

    expect(report.loudnessProfile).toEqual({
      mode: "saved",
      id: "p1",
      name: "Broadcast",
      rules: [
        { metricId: "integrated", op: ">", value: -22.5, severity: "fail" },
        { metricId: "integrated", op: "<", value: -23.5, severity: "fail" },
        { metricId: "truePeak", op: ">", value: -2, severity: "fail" },
        { metricId: "psr", op: "<", value: 8, severity: "warn" },
      ],
      byMetric: { integrated: "ok", truePeak: "fail", psr: "notEvaluated" },
      excludedMetrics: ["psr"],
      referenceLufs: -23,
      overall: "fail",
      counts: { ok: 1, warn: 0, fail: 1, notEvaluated: 1 },
    });
  });

  it("keeps preview mode for an open editor's draft", () => {
    const report = buildFileAnalysisReport(COMPLETE_SESSION, {
      exportedAt: "2026-07-06T12:30:00.000Z",
      loudnessProfile: { ...BROADCAST, mode: "preview" },
    });

    expect(report.loudnessProfile.mode).toBe("preview");
  });

  it("does not evaluate a judged metric the file has no value for", () => {
    const report = buildFileAnalysisReport(
      {
        ...COMPLETE_SESSION,
        summary: { ...COMPLETE_SESSION.summary, mMaxLufs: -Infinity },
        analysisSettings: { dialogue: { enabled: false } },
      },
      {
        exportedAt: "2026-07-06T12:30:00.000Z",
        loudnessProfile: {
          ...BROADCAST,
          document: {
            ...BROADCAST.document,
            rules: [
              { metricId: "momentaryMax", op: ">", value: -10, severity: "fail" },
              { metricId: "dialogueIntegrated", op: ">", value: -20, severity: "fail" },
            ],
          },
        },
      }
    );

    expect(report.loudnessProfile.byMetric).toEqual({
      momentaryMax: "notEvaluated",
      dialogueIntegrated: "notEvaluated",
    });
  });

  it("names a Markdown report with its own extension", () => {
    expect(defaultFileAnalysisReportName({ fileName: "final_mix.wav" }, "md")).toBe(
      "plvs-report-final_mix.md"
    );
  });

  it("reports no dialogue range when dialogue analysis found no speech", () => {
    const report = buildFileAnalysisReport(
      {
        ...COMPLETE_SESSION,
        summary: { ...COMPLETE_SESSION.summary, dialogueIntegrated: -Infinity, dialogueLra: 0 },
      },
      { exportedAt: "2026-07-06T12:30:00.000Z" }
    );

    expect(report.summary.dialogueLoudnessLufs).toBeNull();
    expect(report.summary.loudnessToDialogueRatioLu).toBeNull();
    expect(report.summary.dialogueRangeLu).toBeNull();
  });

  it("keeps a measured dialogue range of zero", () => {
    const report = buildFileAnalysisReport(
      {
        ...COMPLETE_SESSION,
        summary: { ...COMPLETE_SESSION.summary, dialogueIntegrated: -24, dialogueLra: 0 },
      },
      { exportedAt: "2026-07-06T12:30:00.000Z" }
    );

    expect(report.summary.dialogueRangeLu).toBe(0);
  });

  it("records an unrecognized loudness layout", () => {
    const report = buildFileAnalysisReport(
      {
        ...COMPLETE_SESSION,
        summary: {
          ...COMPLETE_SESSION.summary,
          loudnessLayout: "unknown",
          loudnessLayoutKnown: false,
        },
      },
      { exportedAt: "2026-07-06T12:30:00.000Z" }
    );

    expect(report.summary.loudnessLayout).toBe("unknown");
    expect(report.summary.loudnessLayoutKnown).toBe(false);
  });

  it("records a known loudness layout", () => {
    const report = buildFileAnalysisReport(
      {
        ...COMPLETE_SESSION,
        summary: {
          ...COMPLETE_SESSION.summary,
          loudnessLayout: "7.1",
          loudnessLayoutKnown: true,
        },
      },
      { exportedAt: "2026-07-06T12:30:00.000Z" }
    );

    expect(report.summary.loudnessLayout).toBe("7.1");
    expect(report.summary.loudnessLayoutKnown).toBe(true);
  });

  it("labels a file's own custom layout from the roles it was measured with", () => {
    const channelPeaks = Array.from({ length: 6 }, (_, channelIndex) => ({
      channelIndex,
      samplePeakMaxDb: -20,
      truePeakMaxDbtp: -20,
    }));
    const session = {
      ...COMPLETE_SESSION,
      summary: {
        ...COMPLETE_SESSION.summary,
        channels: 6,
        channelCount: 6,
        channelPeaks,
        loudnessLayout: "custom",
        loudnessLayoutKnown: true,
        channelRoles: ["L", "R", "C", "Cs", "Ls", "Rs"],
      },
    };
    expect(buildFileAnalysisReport(session).analysis.layoutSource).toBe("declared");
    const labels = (report) => report.summary.channelPeaks.map((peak) => peak.label);
    expect(
      labels(buildFileAnalysisReport(session, { exportedAt: "2026-07-06T12:30:00.000Z" }))
    ).toEqual(["L", "R", "C", "Cs", "Ls", "Rs"]);
    const manual = {
      ...session,
      analysisSettings: {
        ...session.analysisSettings,
        channelRolesByCount: { 6: ["L", "R", "C", "LFE", "Ls", "Rs"] },
      },
    };
    expect(buildFileAnalysisReport(manual).analysis.layoutSource).toBe("custom");
    expect(
      labels(buildFileAnalysisReport(manual, { exportedAt: "2026-07-06T12:30:00.000Z" }))
    ).toEqual(["L", "R", "C", "LFE", "Ls", "Rs"]);
  });

  it("reports null loudness layout fields for a legacy summary without them", () => {
    const report = buildFileAnalysisReport(COMPLETE_SESSION, {
      exportedAt: "2026-07-06T12:30:00.000Z",
    });

    expect(report.summary.loudnessLayout).toBeNull();
    expect(report.summary.loudnessLayoutKnown).toBeNull();
  });
});

describe("whole-file channel peaks", () => {
  it("uses the authoritative all-channel maximum and preserves decoded channel identity", () => {
    const channelPeaks = [
      { channelIndex: 0, samplePeakMaxDb: -12, truePeakMaxDbtp: -11 },
      { channelIndex: 1, samplePeakMaxDb: -9, truePeakMaxDbtp: -8 },
      { channelIndex: 2, samplePeakMaxDb: -2, truePeakMaxDbtp: -0.5 },
      { channelIndex: 3, samplePeakMaxDb: -Infinity, truePeakMaxDbtp: NaN },
    ];
    const report = buildFileAnalysisReport({
      ...COMPLETE_SESSION,
      summary: {
        ...COMPLETE_SESSION.summary,
        channels: 4,
        samplePeakMaxDb: -2,
        truePeakMaxDbtp: -0.5,
        channelPeaks,
      },
    });
    expect(report.summary.samplePeakMaxDb).toBe(-2);
    expect(report.summary.channelPeaks).toMatchObject([
      ...channelPeaks
        .slice(0, 3)
        .map((peak) => ({ ...peak, samplePeakMaxLocation: null, truePeakMaxLocation: null })),
      {
        channelIndex: 3,
        samplePeakMaxDb: null,
        truePeakMaxDbtp: null,
        samplePeakMaxLocation: null,
        truePeakMaxLocation: null,
      },
    ]);
    expect(JSON.parse(stringifyFileAnalysisReport(report)).summary.channelPeaks).toEqual(
      report.summary.channelPeaks
    );
  });

  it("does not call a legacy multichannel first-pair peak the all-channel maximum", () => {
    const report = buildFileAnalysisReport({
      ...COMPLETE_SESSION,
      summary: {
        ...COMPLETE_SESSION.summary,
        channels: 8,
      },
    });
    expect(report.summary.samplePeakMaxDb).toBeNull();
    expect(report.summary.channelPeaks).toEqual([]);
  });

  it("preserves an unavailable authoritative maximum instead of falling back to compatibility fields", () => {
    const report = buildFileAnalysisReport({
      ...COMPLETE_SESSION,
      summary: {
        ...COMPLETE_SESSION.summary,
        samplePeakMaxDb: null,
      },
    });
    expect(report.summary.samplePeakMaxDb).toBeNull();
  });
});

it("preserves exact source positions, fractional negative True Peak positions and explicit missing locations", () => {
  const sample = { framePosition: 48000, timeSeconds: 1 };
  const tp = { framePosition: -0.125, timeSeconds: -0.125 / 48000 };
  const report = buildFileAnalysisReport({
    ...COMPLETE_SESSION,
    summary: {
      ...COMPLETE_SESSION.summary,
      channelPeaks: [
        {
          channelIndex: 0,
          samplePeakMaxDb: -2,
          truePeakMaxDbtp: -1,
          samplePeakMaxLocation: sample,
          truePeakMaxLocation: tp,
        },
      ],
      maximaLocations: {
        samplePeakMax: { channelIndex: 0, ...sample },
        truePeakMax: { channelIndex: 0, ...tp },
        mMaxWindowEnd: { framePosition: 48001, timeSeconds: 48001 / 48000 },
        stMaxWindowEnd: { framePosition: NaN, timeSeconds: Infinity },
      },
    },
  });
  expect(report.summary.channelPeaks[0].samplePeakMaxLocation).toEqual(sample);
  expect(
    JSON.parse(stringifyFileAnalysisReport(report)).summary.maximaLocations.samplePeakMax
  ).toEqual({
    channelIndex: 0,
    ...sample,
  });
  expect(report.summary.channelPeaks[0].truePeakMaxLocation).toEqual(tp);
  expect(report.summary.maximaLocations.stMaxWindowEnd).toBeNull();
  expect(report.summary.maximaLocations.truePeakMax).toEqual({ channelIndex: 0, ...tp });
  expect(buildFileAnalysisReport(COMPLETE_SESSION).summary.maximaLocations).toBeNull();
});
