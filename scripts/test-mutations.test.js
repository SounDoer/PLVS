import { expect, it } from "vitest";
import { verdict } from "./test-mutations.mjs";

const failure = {
  title: "boundary",
  status: "failed",
  failureMessages: ["AssertionError: values differ"],
};
function report(...cases) {
  return {
    success: cases.every((c) => c.status === "passed"),
    testResults: [{ assertionResults: cases }],
  };
}
it("requires the named assertion failure after a passing control", () => {
  const clean = report({ ...failure, status: "passed", failureMessages: [] });
  expect(verdict(clean, 0, "boundary", true)).toBe("control");
  expect(verdict(clean, 0, "boundary", false)).toBe("survived");
  expect(verdict(report(failure), 1, "boundary", false)).toBe("detected");
  expect(verdict(report(failure), 1, "boundary", true)).toBe("inconclusive");
});
it.each([
  ["empty", report()],
  ["skipped", report({ ...failure, status: "skipped" })],
  ["unrelated", report({ ...failure, title: "other" })],
  ["timeout", report({ ...failure, failureMessages: ["Test timed out"] })],
  [
    "mixed",
    report({
      ...failure,
      failureMessages: ["AssertionError: values differ", "ReferenceError: failure"],
    }),
  ],
  ["ambiguous", report(failure, failure)],
  [
    "other errors",
    report(failure, { ...failure, title: "another", failureMessages: ["ReferenceError"] }),
  ],
])("does not credit %s results", (_, result) => {
  expect(verdict(result, 1, "boundary", false)).toBe("inconclusive");
});
