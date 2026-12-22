import { globSync } from "tinyglobby";
import { configDefaults } from "vitest/config";
import app from "../vite.config.js";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "@babel/parser";

function walk(node, visit, scope, parent) {
  if (!node?.type) return;
  if (
    node.type === "Program" ||
    node.type === "BlockStatement" ||
    node.type === "ArrowFunctionExpression"
  )
    scope = new Map();
  if (visit(node, scope, parent) === false) return;
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) walk(child, visit, scope, node);
    else if (value?.type) walk(value, visit, scope, node);
  }
}

function registration(call) {
  let root = call.callee;
  const modifiers = [];
  while (root.type === "CallExpression" || root.type === "MemberExpression") {
    if (root.type === "CallExpression") root = root.callee;
    else {
      modifiers.push(root.computed ? root.property.value : root.property.name);
      root = root.object;
    }
  }
  if (!["it", "test", "describe", "suite"].includes(root.name)) return;
  return { modifiers, suite: ["describe", "suite"].includes(root.name) };
}

function unusedExpect(expression) {
  while (expression?.type === "MemberExpression") expression = expression.object;
  return expression?.type === "CallExpression" && expression.callee.name === "expect";
}

// Only carry an assertion past a branch when every continuing path checked it.
// Deliberately limit this analysis to straight-line statements and if/else.
function checkExits(steps, report) {
  for (const step of steps) {
    if (step.type === "ReturnStatement") {
      if (!step.argument) report(step, "Silent early return before checks");
      return true;
    }
    if (step.type === "ThrowStatement") return true;
    if (step.type === "BlockStatement" && checkExits(step.body, report)) return true;
    if (step.type === "IfStatement") {
      const yes = checkExits([step.consequent], report);
      const no = step.alternate && checkExits([step.alternate], report);
      if (yes && no) return true;
    }
    if (step.type === "ExpressionStatement") {
      let expr = step.expression;
      while (["CallExpression", "MemberExpression", "AwaitExpression"].includes(expr.type))
        expr = expr.callee ?? expr.object ?? expr.argument;
      if (expr.name === "expect" || expr.name === "assert") return true;
    }
  }
  return false;
}

export function inspectTests(source, file = "fixture.test.js") {
  const ts = /\.[cm]?tsx?$/.test(file);
  const ast = parse(source, {
    sourceType: "unambiguous",
    tokens: true,
    plugins: [
      "estree",
      ...(ts ? ["typescript"] : []),
      ...(!ts || file.endsWith("x") ? ["jsx"] : []),
    ],
  });
  const codeTokens = ast.tokens.filter((token) => typeof token.type !== "string");
  const findings = [];
  const report = (node, message) => findings.push(file + ":" + node.loc.start.line + " " + message);
  const tokens = new Map(codeTokens.map((token, index) => [token.start, index]));
  walk(ast.program, (call, seen, parent) => {
    if (call.type !== "CallExpression" || parent?.callee === call) return;
    const definition = registration(call);
    if (!definition) return;
    const { modifiers, suite } = definition;
    if (modifiers.includes("only") || modifiers.includes("skip") || modifiers.includes("todo"))
      report(call, "Unconditional focus or skip");
    if (suite) return;
    const callback = call.arguments.find((arg) =>
      ["ArrowFunctionExpression", "FunctionExpression"].includes(arg.type)
    );
    if (!callback) {
      if (call.arguments.length === 1 && call.arguments[0].type === "Literal")
        report(call, "Missing test body");
      return;
    }
    const body = callback.body;
    const steps =
      body.type === "BlockStatement" ? body.body.filter((s) => s.type !== "EmptyStatement") : [];
    if (body.type === "BlockStatement" && !steps.length) report(call, "Empty test");
    let canCheck = false;
    if (unusedExpect(body) || steps.some((step) => unusedExpect(step.expression ?? step.argument)))
      report(call, "expect has no matcher");
    checkExits(steps, report);
    walk(body, (node) => {
      if (["ThrowStatement", "NewExpression", "TaggedTemplateExpression"].includes(node.type))
        canCheck = true;
      if (node.type !== "CallExpression") return;
      canCheck = true;
      const { object, property } = node.callee;
      if (
        object?.callee?.name === "expect" &&
        object.arguments[0]?.type === "Literal" &&
        ["toBeTruthy", "toBeFalsy", "toBeDefined", "toBeNull"].includes(property?.name)
      )
        report(node, "Constant assertion");
      if (
        object?.callee?.name !== "expect" ||
        !["toBe", "toStrictEqual", "toEqual"].includes(property?.name)
      )
        return;
      const actual = object.arguments[0],
        expected = node.arguments[0];
      if (
        ["Identifier", "Literal"].includes(actual?.type) &&
        expected?.type === actual.type &&
        source.slice(actual.start, actual.end) === source.slice(expected.start, expected.end)
      )
        report(node, "Self comparison");
    });
    if (!canCheck && (steps.length || body.type !== "BlockStatement"))
      report(call, "No call or assertion in test");
    // Parameter tables and conditional registrations carry distinct inputs.
    if (modifiers.length) return;

    const start = tokens.get(callback.start);
    if (start === undefined) return;
    const parts = [];
    for (let i = start; i < codeTokens.length && codeTokens[i].start < callback.end; i++)
      parts.push(source.slice(codeTokens[i].start, codeTokens[i].end));
    const signature = JSON.stringify(parts);
    if (seen.has(signature))
      report(call, "Duplicate callback in the same block as line " + seen.get(signature));
    else seen.set(signature, call.loc.start.line);
  });
  return findings;
}

// Detect the known native decoder false pass. Do not infer arbitrary Rust control flow.
export function silentDecoderSkips(source, file) {
  const guards =
    /\bif\s+!\s*(?:\w+::)*locate_sidecar\(\s*"ff(?:mpeg|probe)"\s*\)\s*\.(?:exists|is_file)\(\)\s*\{\s*(?:e?println!\([^\n]*?\);\s*)?return\s*;\s*\}/g;
  return Array.from(
    source.matchAll(guards),
    (match) =>
      file +
      ":" +
      source.slice(0, match.index).split("\n").length +
      " Missing decoder silently passes"
  );
}

export function auditTests(cwd = process.cwd(), configs = [app]) {
  const paths = new Set();
  for (const { test } of configs) {
    for (const file of globSync(test.include ?? configDefaults.include, {
      cwd,
      dot: true,
      followSymbolicLinks: false,
      ignore: test.exclude ?? configDefaults.exclude,
    })) {
      paths.add(file);
    }
  }
  const native = configs.includes(app)
    ? globSync("src-tauri/src/file_analysis/**/*.rs", { cwd }).flatMap((file) =>
        silentDecoderSkips(readFileSync(resolve(cwd, file), "utf8"), file)
      )
    : [];
  return [...paths]
    .sort()
    .flatMap((file) => inspectTests(readFileSync(resolve(cwd, file), "utf8"), file))
    .concat(native);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const marketing = (await import("./marketing/vitest.config.js")).default;
  const failures = auditTests(
    process.cwd(),
    process.argv.includes("--marketing") ? [marketing] : [app, marketing]
  );
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
  } else console.log("Test quality checks passed.");
}
