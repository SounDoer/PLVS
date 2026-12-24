import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  aggregateDialogueBenchmark,
  parseDialogueBenchmarkArgs,
  renderDialogueBenchmarkSummary,
  verifyDisjointRuns,
} from "./dialogue-benchmark.mjs";

const report = {
  corpusId: "fixture",
  corpusManifestSha256: "abc",
  blockDurationMs: 100,
  runs: [
    {
      caseId: "opposite-stereo",
      precision: 0.8,
      recall: 0.8,
      f1: 0.8,
      falsePositiveDurationMs: 200,
      falseNegativeDurationMs: 200,
      engine: "engine-a",
      fusion: "fusion-a",
      confusion: {
        truePositiveBlocks: 8,
        falsePositiveBlocks: 2,
        falseNegativeBlocks: 2,
        trueNegativeBlocks: 8,
      },
      metrics: {
        dialogueLoudnessErrorLu: -1,
        loudnessToDialogueRatioErrorLu: 1,
        dialogueCoverageErrorPercentagePoints: 5,
        dialogueRangeErrorLu: -2,
      },
      readinessExcludedMs: 100,
      meanBoundaryErrorMs: 50,
      realtimeFactor: 0.25,
    },
  ],
};

describe("dialogue benchmark report", () => {
  it("aggregates block confusion and downstream error", () => {
    expect(aggregateDialogueBenchmark(report)).toEqual([
      expect.objectContaining({
        engine: "engine-a",
        fusion: "fusion-a",
        precision: 0.8,
        recall: 0.8,
        f1: 0.8000000000000002,
        falsePositiveDurationMs: 200,
        falseNegativeDurationMs: 200,
        meanBoundaryErrorMs: 50,
        meanAbsoluteDialogueLoudnessErrorLu: 1,
        meanAbsoluteLoudnessToDialogueRatioErrorLu: 1,
        meanAbsoluteCoverageErrorPercentagePoints: 5,
        meanAbsoluteDialogueRangeErrorLu: 2,
        meanReadinessExcludedMs: 100,
      }),
    ]);
  });

  it("scores zero when every predicted speech block is wrong and all speech is missed", () => {
    const run = structuredClone(report.runs[0]);
    run.confusion.truePositiveBlocks = 0;
    const [group] = aggregateDialogueBenchmark({ ...report, runs: [run] });
    expect(group).toMatchObject({ precision: 0, recall: 0, f1: 0 });
  });

  it("accepts an explicit local manifest path", () => {
    expect(parseDialogueBenchmarkArgs(["--manifest", "D:/private/manifest.json"])).toEqual({
      manifestPath: resolve("D:/private/manifest.json"),
    });
  });

  it("keeps the disjoint corpus separate and rejects incomplete results", () => {
    expect(parseDialogueBenchmarkArgs(["--disjoint"])).toEqual({ disjoint: true });
    expect(() => parseDialogueBenchmarkArgs(["--manifest", "external.json", "--disjoint"])).toThrow(
      /alone/
    );
    const data = { ...report, engines: [{ id: "a" }, { id: "b" }], runs: [] };
    expect(() =>
      verifyDisjointRuns(
        {
          corpusId: "fixture",
          manifestSha256: "abc",
          cases: ["one", "two", "three", "four"].map((id) => ({ id })),
        },
        data
      )
    ).toThrow(/Missing/);
  });

  it("requires the entire valid interval, including readiness exclusions", () => {
    const cases = ["a", "b", "c", "d"].map((id) => ({
      id,
      durationMs: 16000,
      validSpansMs: [[0, 16000]],
    }));
    const corpus = { corpusId: "fixture", manifestSha256: "abc", cases };
    const engines = [{ id: "one" }, { id: "two" }];
    const runs = engines.flatMap(({ id: engine }) =>
      [
        "average-all-channels-v1",
        "non-lfe-energy-weighted-v1",
        "independent-non-lfe-max-v1",
        "center-priority-fallback-v1",
      ].flatMap((fusion) =>
        cases.map(({ id: caseId }) => ({
          engine,
          fusion,
          caseId,
          audioDurationMs: 16000,
          evaluatedDurationMs: 15900,
          readinessExcludedMs: 100,
          confusion: {
            truePositiveBlocks: 20,
            trueNegativeBlocks: 139,
            falsePositiveBlocks: 0,
            falseNegativeBlocks: 0,
          },
        }))
      )
    );
    const check = () => verifyDisjointRuns(corpus, { ...report, engines, runs });
    expect(check).not.toThrow();
    runs[0].confusion.trueNegativeBlocks = 138;
    expect(check).toThrow(/Incomplete/);
    runs[0].evaluatedDurationMs = 15800;
    expect(check).toThrow(/Incomplete/);
  });

  it("renders the reproducibility identity and compact comparison table", () => {
    const summary = renderDialogueBenchmarkSummary(report);
    expect(summary).toContain("Corpus: `fixture`");
    const missed = {
      ...report.runs[0],
      precision: null,
      recall: 0,
      f1: null,
      meanBoundaryErrorMs: null,
      falsePositiveDurationMs: 0,
      confusion: {
        truePositiveBlocks: 0,
        falsePositiveBlocks: 0,
        falseNegativeBlocks: 2,
        trueNegativeBlocks: 18,
      },
    };
    expect(renderDialogueBenchmarkSummary({ ...report, runs: [missed] })).toContain(
      "| opposite-stereo | engine-a | fusion-a | — | — | 0.000 | 0 | 200 | — |"
    );
    expect(summary).toContain("| engine-a | fusion-a | 0.800 | 0.800 | 0.800 |");
  });
});
