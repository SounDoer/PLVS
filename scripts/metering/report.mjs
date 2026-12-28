import { isDeepStrictEqual } from "node:util";

export function compare(rule, observed) {
  const finite = Number.isFinite(observed);
  const ranged = rule.min !== undefined;
  const pass = ranged
    ? finite && observed >= rule.min && observed <= rule.max
    : rule.finite
      ? finite
      : observed === rule.expected;
  // JSON would otherwise silently turn NaN into a valid expected null.
  const missing = observed === undefined || (typeof observed === "number" && !finite);
  return {
    ...rule,
    observed: missing ? String(observed) : observed,
    ...(ranged && finite ? { delta: observed - rule.expected } : {}),
    status: pass ? "pass" : "fail",
  };
}

export function evaluate(item, values, input) {
  const { checks, ...info } = item;
  if (!checks.length) {
    if (!item.reason) throw new Error("Missing comparisons for " + item.id);
    if (!Number.isFinite(values.integratedLufs))
      return {
        ...info,
        input,
        status: "blocked",
        reason: "Missing finite Integrated reading",
        checks: [],
      };
    return {
      ...info,
      input,
      status: "observed only",
      integratedLufs: values.integratedLufs,
      checks: [],
    };
  }
  const results = checks.map((rule) => compare(rule, values[rule.metric]));
  const status = results.every((result) => result.status === "pass") ? "pass" : "fail";
  return { ...info, input, status, checks: results };
}

export function summarize(cases, rows) {
  const remaining = new Map(cases.map((item) => [item.id, item]));
  if (!cases.length || remaining.size !== cases.length)
    throw new Error("Empty or duplicate case selection");
  const totals = {
    pass: 0,
    fail: 0,
    blocked: 0,
    "observed only": 0,
    comparisons: 0,
    failedComparisons: 0,
  };
  for (const row of rows) {
    const item = remaining.get(row.id);
    if (!item) throw new Error("Unexpected or duplicate case " + row.id);
    remaining.delete(row.id);
    if (row.status === "blocked") {
      totals.blocked++;
      continue;
    }
    if (
      row.checks.length !== item.checks.length ||
      (!row.checks.length && (!item.reason || !Number.isFinite(row.integratedLufs)))
    )
      throw new Error("Incomplete observations for " + row.id);
    let failures = 0;
    for (const [index, check] of row.checks.entries()) {
      const rule = item.checks[index];
      if (!isDeepStrictEqual(check, compare(rule, check.observed)))
        throw new Error("Inconsistent comparison for " + row.id);
      if (check.status === "fail") failures++;
    }
    const status = failures ? "fail" : row.checks.length ? "pass" : "observed only";
    if (status !== row.status) throw new Error("Inconsistent verdict for " + row.id);
    totals[status]++;
    totals.comparisons += row.checks.length;
    totals.failedComparisons += failures;
  }
  if (remaining.size) throw new Error("Missing cases " + [...remaining.keys()].join(", "));
  return totals;
}

// Only compare measured values. A difference between builds cannot override a published limit.
export function compareBaseline(cases, run, previous) {
  for (const field of [
    "schemaVersion",
    "caseSetVersion",
    "suite",
    "platform",
    "build",
    "decoder",
    "media",
    "selected",
  ]) {
    if (!isDeepStrictEqual(previous[field], run[field]))
      throw new Error("Incompatible baseline " + field);
  }
  const totals = summarize(cases, previous.rows);
  if (
    previous.status !== "pass" ||
    typeof previous.dirty !== "boolean" ||
    totals.fail ||
    totals.blocked ||
    !totals.pass ||
    !isDeepStrictEqual(totals, previous.totals) ||
    !/^[\da-f]{40}$/.test(previous.revision)
  )
    throw new Error("Baseline must be a complete passing report");
  const changes = [];
  const prior = new Map(previous.rows.map((row) => [row.id, row]));
  for (const row of run.rows) {
    if (row.status === "blocked") continue;
    const old = prior.get(row.id);
    for (const key of ["reference", "input", "source", "name"]) {
      if (!isDeepStrictEqual(row[key], old[key]))
        throw new Error("Incompatible baseline input " + row.id);
    }
    const record = (metric, before, observed) => {
      if (before !== observed) {
        const delta =
          Number.isFinite(before) && Number.isFinite(observed) ? observed - before : null;
        changes.push({ id: row.id, metric, before, observed, delta });
      }
    };
    if (row.status === "observed only")
      record("integratedLufs", old.integratedLufs, row.integratedLufs);
    for (const [index, check] of row.checks.entries()) {
      record(check.metric, old.checks[index].observed, check.observed);
    }
  }
  return { revision: previous.revision, dirty: previous.dirty, changes };
}

function display(value) {
  if (typeof value !== "number") return String(value);
  // Keep small parity tolerances and nonzero residuals distinct from exact zero.
  if (Math.abs(value) < 1e-6) return String(Number(value.toPrecision(8)));
  return String(Number(value.toFixed(8)));
}

export function markdown(run) {
  const { rows, totals } = run;
  const lines = [
    "# PLVS metering · " + run.suite + " · " + run.status,
    "",
    run.revision +
      (run.dirty ? " (working changes)" : "") +
      " · " +
      run.platform +
      " · " +
      run.started,
    "",
    `${totals.pass} passed · ${totals.fail} failed · ${totals.blocked} blocked · ${totals["observed only"]} observed only`,
    "",
    `${totals.comparisons} comparisons, ${totals.failedComparisons} outside limits. Deltas are observed minus expected.`,
    "",
  ];
  if (run.baseline) {
    const { revision, dirty, changes } = run.baseline;
    lines.push(
      `Baseline · ${revision}${dirty ? " (working changes)" : ""} · ${changes.length} changed readings`,
      ""
    );
    for (const { id, metric, before, observed, delta } of changes)
      lines.push(`- ${id} / ${metric} · ${before} → ${observed} · change ${delta ?? "—"}`);
    lines.push("");
  }
  if (run.baselineError)
    lines.push(
      "Baseline comparison unavailable. Check the prior report and case configuration.",
      ""
    );
  if (run.suite === "official") {
    const ebu = rows.filter((row) => row.source === "ebu");
    lines.push(
      `EBU · ${ebu.filter((row) => row.checks.length).length} files compared · ${ebu.flatMap((row) => row.checks).length} summary comparisons.`,
      "",
      "File summaries only. Run the timing suite for continuous readings and successive maxima. EBU test sequences © EBU.",
      ""
    );
  }
  if (run.suite === "display") {
    lines.push(
      "Live PCM and decoded File frames. Numeric differences compare matching stages before formatting. The profile and availability checks are exact. Screen capture and hardware evidence are separate.",
      ""
    );
  }
  if (run.suite === "analysis") {
    const worst = new Map();
    for (const row of rows) {
      for (const check of row.checks) {
        if (!Number.isFinite(check.delta)) continue;
        const key = row.id.split("/")[0] + " · " + check.unit;
        const error = Math.abs(check.delta);
        if (!worst.has(key) || worst.get(key).error < error)
          worst.set(key, { id: row.id, error, metric: check.metric });
      }
    }
    lines.push(
      "Largest absolute errors by group and unit. Dialogue uses fixed masks. Detection is measured separately.",
      ""
    );
    for (const [key, { id, error, metric }] of worst)
      lines.push(`- ${key} · ${display(error)} at ${id} / ${metric}`);
    lines.push("");
  }
  if (run.suite === "timing") {
    lines.push(
      "EBU Tech 3341 · 100 ms PCM replay through the Live meter and File history. Cases 11 and 14 specify Live maxima. File checks on those signals are additional regression evidence. EBU test sequences © EBU.",
      ""
    );
    for (const row of rows.filter((row) => row.checks.length)) {
      const values = row.checks.filter((check) => Number.isFinite(check.delta));
      const worst = values.reduce(
        (a, b) => (!a || Math.abs(a.delta) < Math.abs(b.delta) ? b : a),
        null
      );
      const first = row.checks.find((check) => check.status === "fail");
      lines.push(
        `- ${row.id} · ${row.status} · ${values.length} readings` +
          (worst
            ? ` · largest absolute error ${display(Math.abs(worst.delta))} LU at ${worst.metric}`
            : "") +
          (first ? ` · first failure ${first.metric} (${display(first.observed)})` : "")
      );
    }
  }
  const blocked = new Map();
  for (const row of rows) {
    if (row.status === "blocked") {
      blocked.set(row.reason, (blocked.get(row.reason) ?? 0) + 1);
    } else if (row.status === "observed only") {
      lines.push(
        `- ${row.id} · observed only · ${row.reason} · I ${display(row.integratedLufs)} LUFS`
      );
    }
  }
  for (const [reason, count] of blocked) lines.push(`- ${count} blocked · ${reason}`);
  if (!totals.comparisons) return lines.join("\n") + "\n";
  if (["core", "analysis", "display"].includes(run.suite)) {
    for (const row of rows) if (row.reference) lines.push(`- ${row.id} · ${row.reference}`);
  }
  lines.push(
    "",
    "| Case | Metric | Unit | Expected | Allowed | Observed | Delta | Result |",
    "| --- | --- | --- | ---: | --- | ---: | ---: | --- |"
  );
  for (const row of rows) {
    for (const check of row.checks) {
      const bounds =
        check.min === undefined ? "—" : `[${display(check.min)}, ${display(check.max)}]`;
      const target = check.finite ? "finite" : display(check.expected);
      lines.push(
        `| ${row.id} | ${check.metric} | ${check.unit ?? "—"} | ${target} | ${bounds} | ${display(check.observed)} | ${display(check.delta ?? "—")} | ${check.status} |`
      );
    }
  }
  return lines.join("\n") + "\n";
}
