import { expect, it } from "vitest";
import { measure, trend } from "./test-metrics.mjs";
const sha = "a".repeat(40);
const report = {
  success: true,
  numTotalTests: 100,
  numPendingTests: 1,
  numTodoTests: 0,
  numPassedTests: 99,
  numFailedTests: 0,
  startTime: 1000,
  testResults: [{ endTime: 3500 }, { endTime: 3000 }],
};
const coverage = {
  total: {
    lines: { pct: 92 },
    branches: { pct: 85 },
    functions: { pct: 87 },
    statements: { pct: 89 },
  },
};
it("uses elapsed time across overlapping workers and distinguishes missing coverage", () => {
  const current = measure(report, sha);
  expect(current).toEqual({ sha, mode: "default", files: 2, cases: 100, skipped: 1, seconds: 2.5 });
  expect(trend(current, measure(report, sha, coverage)).summary).toContain("No matching");
  expect(trend(current).warnings).toEqual([]);
  expect(() => measure({ ...report, success: false }, sha)).toThrow(/passing/);
  expect(() => measure(report, sha, { total: {} })).toThrow(/lines/);
});
it("flags regression and growth without imposing a test quota", () => {
  const current = measure(report, sha, coverage);
  const prior = { ...current, seconds: 1, lines: 93, branches: 84, cases: 90, skipped: 0 };
  const result = trend(current, prior);
  expect(result.warnings).toEqual([
    expect.stringMatching(/cases/),
    expect.stringMatching(/skipped/),
    expect.stringMatching(/runtime/),
    expect.stringMatching(/lines/),
  ]);
  expect(result.summary).toContain("| branches (%) | 85 | 84 | 1 |");
  expect(trend(current, current).warnings).toEqual([]);
});
