import { describe, expect, it } from "vitest";
import { coreCases, officialCases, quickCases } from "./cases.mjs";
import { compareBaseline, evaluate, markdown, summarize } from "./report.mjs";

const tp = officialCases.find((item) => item.id === "3341/16");
const lfe = officialCases.find((item) => item.id === "2217/LFE");
const peak = (value) => evaluate(tp, { truePeakMaxDbtp: value });

describe("File reference inventory", () => {
  it("distinguishes the 68 summary comparisons from eight observations", () => {
    const ebu = officialCases.filter((item) => item.source === "ebu");
    expect(new Set(ebu.map((item) => item.name)).size).toBe(70);
    expect(ebu.filter((item) => item.checks.length)).toHaveLength(62);
    expect(ebu.flatMap((item) => item.checks)).toHaveLength(68);
    expect(ebu.filter((item) => !item.checks.length).map((item) => item.id)).toEqual([
      "3341/9",
      "3341/11",
      "3341/12",
      "3341/14",
      "sine/20",
      "sine/26",
      "sine/40",
      "listening/mono",
    ]);
    expect(quickCases.map((item) => item.id)).toEqual([
      "3341/1",
      "3341/4",
      "3341/16",
      "3342/1",
      "2217/LFE",
      "2217/Ls",
      "adm/7.1.4",
    ]);
  });
  it("preserves both programme comparisons and the asymmetric peak limits", () => {
    const programme = officialCases.find((item) => item.id === "3341/7+3342/5");
    expect(evaluate(programme, { integratedLufs: -23, lra: 5 }).status).toBe("pass");
    expect(evaluate(programme, { integratedLufs: -23, lra: 7 }).status).toBe("fail");
    expect(peak(-6.4).status).toBe("pass");
    expect(peak(-5.8).status).toBe("pass");
    expect(peak(-6.401).status).toBe("fail");
    expect(peak(-5.799).status).toBe("fail");
  });
  it.each([null, undefined, Infinity, NaN])("rejects a missing or invalid peak %s", (value) => {
    expect(peak(value).status).toBe("fail");
    expect(JSON.parse(JSON.stringify(peak(value))).checks[0].status).toBe("fail");
  });
  it("requires explicit null for LFE programme energy and a measured peak", () => {
    const values = { active: "LFE", integratedLufs: null, truePeakMaxDbtp: -18 };
    expect(evaluate(lfe, values).status).toBe("pass");
    expect(evaluate(lfe, { ...values, integratedLufs: undefined }).status).toBe("fail");
    expect(evaluate(lfe, { ...values, truePeakMaxDbtp: null }).status).toBe("fail");
    expect(evaluate(lfe, { ...values, active: "Ls" }).status).toBe("fail");
  });
});

describe("baseline compatibility", () => {
  const baseline = {
    revision: "a".repeat(40),
    dirty: false,
    suite: "official",
    platform: "win32-x64",
    status: "pass",
    rows: [peak(-6.1)],
    totals: summarize([tp], [peak(-6.1)]),
  };
  it("reports movement inside tolerance separately from the accuracy verdict", () => {
    const current = { ...baseline, rows: [peak(-6)] };
    const result = compareBaseline([tp], current, baseline);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0].delta).toBeCloseTo(0.1, 10);
    expect(current.rows[0].status).toBe("pass");
    expect(compareBaseline([tp], current, current).changes).toEqual([]);
    expect(() => compareBaseline([tp], current, { ...baseline, dirty: undefined })).toThrow(
      /complete/
    );
  });
  it("refuses incompatible runs, incorrect totals and edited limits", () => {
    expect(() => compareBaseline([tp], baseline, { ...baseline, platform: "linux-x64" })).toThrow(
      /platform/
    );
    expect(() => compareBaseline([tp], baseline, { ...baseline, totals: { pass: 2 } })).toThrow(
      /complete passing/
    );
    const changed = structuredClone(baseline);
    changed.rows[0].checks[0].max = 0;
    expect(() => compareBaseline([tp], baseline, changed)).toThrow(/Inconsistent/);
  });
  it.each([undefined, null, NaN, Infinity, "-23"])(
    "blocks a missing or nonnumeric listening observation %s and refuses it in a baseline",
    (integratedLufs) => {
      const mono = officialCases.find((item) => item.id === "listening/mono");
      const cases = [tp, mono];
      const blocked = evaluate(mono, { integratedLufs });
      expect(summarize(cases, [peak(-6), blocked]).blocked).toBe(1);
      const rows = [peak(-6), evaluate(mono, { integratedLufs: -23 })];
      const report = { ...baseline, rows, totals: summarize(cases, rows) };
      rows[1].integratedLufs = integratedLufs;
      expect(() => compareBaseline(cases, report, JSON.parse(JSON.stringify(report)))).toThrow(
        /Incomplete observations/
      );
    }
  );
  it("reports changes in the mono listening signal without treating the old value as a target", () => {
    const mono = officialCases.find((item) => item.id === "listening/mono");
    const cases = [tp, mono];
    function report(integratedLufs) {
      const rows = [peak(-6), evaluate(mono, { integratedLufs })];
      return { ...baseline, rows, totals: summarize(cases, rows) };
    }
    const current = report(-23);
    expect(current.totals).toMatchObject({ pass: 1, "observed only": 1 });
    expect(compareBaseline(cases, current, report(-26.01)).changes).toMatchObject([
      { id: mono.id, metric: "integratedLufs", before: -26.01, observed: -23 },
    ]);
  });
});

describe("metering verdicts", () => {
  it("rejects duplicating a mono source with or without an explicit layout", () => {
    for (const id of ["mono", "mono/summary-layout"]) {
      const item = coreCases.find((entry) => entry.id === id);
      const readings = (level) =>
        Object.fromEntries(
          item.checks.map(({ metric, unit }) => [metric, unit === "LUFS" ? level : 0])
        );
      expect(evaluate(item, readings(-26.01)).status).toBe("pass");
      expect(evaluate(item, readings(-23)).status).toBe("fail");
    }
  });
  it("isolates one reversed correlation sign and preserves the signed error", () => {
    const phase = coreCases.find((item) => item.id === "phase");
    const row = evaluate(phase, { inPhase: 1, quadrature: 0, opposed: 1 });
    const rows = [row, peak(-6)];
    const totals = summarize([phase, tp], rows);
    expect(totals).toMatchObject({ pass: 1, fail: 1, comparisons: 4, failedComparisons: 1 });
    expect(row.checks.filter((c) => c.status === "fail")).toMatchObject([
      { metric: "opposed", delta: 2 },
    ]);
    expect(markdown({ rows, totals, suite: "core", status: "fail" })).toContain(
      "| phase | opposed | ratio | -1 |"
    );
  });
  it("keeps sub-nanounit errors and their limits visible in Markdown", () => {
    const item = {
      id: "stats/raw",
      checks: [{ metric: "parity", expected: 0, unit: "LU", min: -1e-9, max: 1e-9 }],
    };
    const rows = [evaluate(item, { parity: -1.75e-15 })];
    const totals = summarize([item], rows);
    expect(markdown({ rows, totals, suite: "display", status: "pass" })).toContain(
      "| 0 | [-1e-9, 1e-9] | -1.75e-15 | -1.75e-15 | pass |"
    );
  });
  it("rejects empty, missing, duplicate and incomplete evidence", () => {
    const good = peak(-6);
    expect(() => summarize([], [])).toThrow(/Empty/);
    expect(() => summarize([tp], [])).toThrow(/Missing/);
    expect(() => summarize([tp], [good, good])).toThrow(/duplicate/);
    expect(() => summarize([tp], [{ ...good, checks: [] }])).toThrow(/Incomplete/);
    expect(() => summarize([tp], [{ ...good, status: "fail" }])).toThrow(/Inconsistent/);
    expect(() =>
      summarize([tp], [{ ...good, checks: [{ ...good.checks[0], observed: 6 }] }])
    ).toThrow(/Inconsistent/);
  });
  it("keeps time-series signals and blocked cases out of the pass count", () => {
    const item = officialCases.find((entry) => entry.id === "3341/9");
    const rows = [
      evaluate(item, { integratedLufs: -23 }),
      { id: tp.id, status: "blocked", checks: [] },
    ];
    expect(summarize([item, tp], rows)).toMatchObject({
      pass: 0,
      blocked: 1,
      "observed only": 1,
      comparisons: 0,
    });
  });
});
