import { expect, it } from "vitest";
import { judgeTiming, timingCases } from "./timing.mjs";
import { markdown, summarize } from "./report.mjs";

const short = timingCases.find((row) => row.id === "3341/9/file");
const steady = () =>
  Array.from({ length: 150 }, (_, i) => [(i + 1) * 100, null, i < 29 ? null : -23, null, null]);

it("checks every S update starting at 3 s, including the final one", () => {
  const signals = steady();
  signals[29][2] = -22.5;
  signals[149][2] = -23.5;
  const row = judgeTiming(short, signals);
  expect(
    row.checks.filter((check) => check.status === "fail").map((check) => check.metric)
  ).toEqual(["S @ 3000 ms", "S @ 15000 ms"]);
  expect(row.checks).toHaveLength(122);
  const report = markdown({ suite: "timing", rows: [row], totals: summarize([short], [row]) });
  expect(report).toContain("first failure S @ 3000 ms");
});

it("rejects a shifted clock even during warmup and a missing last checkpoint", () => {
  const signals = steady();
  expect(judgeTiming(short, signals).status).toBe("pass");
  const shifted = structuredClone(signals);
  shifted[3][0] += 100;
  expect(judgeTiming(short, shifted).checks[0]).toMatchObject({
    status: "fail",
    observed: "expected 400 ms, received 500",
  });
  expect(judgeTiming(short, signals.slice(0, -1)).status).toBe("fail");
  expect(judgeTiming(short, [...signals, signals.at(-1)]).status).toBe("fail");
  expect(judgeTiming(short, []).status).toBe("fail");
});

it.each([
  ["3341/11/live", 60, 4],
  ["3341/14/file", 8, 3],
])(
  "rejects one missed maximum even when the final maximum is correct for %s",
  (id, step, column) => {
    const item = timingCases.find((row) => row.id === id);
    const blocks = Array.from({ length: 20 * step }, (_, i) => {
      const row = [100 * (i + 1), null, null, null, null];
      row[column] = -38 + Math.floor(i / step);
      return row;
    });
    expect(judgeTiming(item, blocks).status).toBe("pass");
    blocks[5 * step - 1][column] = -35;
    const result = judgeTiming(item, blocks);
    expect(result.checks.filter((check) => check.status === "fail")).toMatchObject([
      { tick: 5 * step, delta: -1 },
    ]);
  }
);

it("checks the current M reading from the first complete second", () => {
  const item = timingCases.find((row) => row.id === "3341/12/live");
  const blocks = Array.from({ length: 100 }, (_, i) => [
    (i + 1) * 100,
    i < 9 ? null : -23,
    null,
    -23,
    null,
  ]);
  expect(judgeTiming(item, blocks).status).toBe("pass");
  blocks[9][1] = null;
  expect(judgeTiming(item, blocks).checks[1]).toMatchObject({
    metric: "M @ 1000 ms",
    status: "fail",
  });
});
