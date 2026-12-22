import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "espree";

function walk(node, visit) {
  if (!node?.type) return;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) walk(child, visit);
    else if (value?.type) walk(value, visit);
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

export function inspectTests(source, file = "fixture.test.js") {
  const ast = parse(source, {
    ecmaVersion: "latest",
    sourceType: "module",
    ecmaFeatures: { jsx: true },
    loc: true,
    range: true,
    tokens: true,
  });
  const findings = [];
  const report = (node, message) => findings.push(file + ":" + node.loc.start.line + " " + message);
  const tokens = new Map(ast.tokens.map((token, index) => [token.range[0], index]));
  walk(ast, (block) => {
    if (block.type !== "BlockStatement" && block.type !== "Program") return;
    const seen = new Map();
    for (const statement of block.body) {
      const call = statement.expression;
      if (call?.type !== "CallExpression") continue;
      const definition = registration(call);
      if (!definition) continue;
      const { modifiers, suite } = definition;
      if (modifiers.includes("only") || modifiers.includes("skip") || modifiers.includes("todo"))
        report(call, "Unconditional focus or skip");
      if (suite) continue;
      const callback = call.arguments.find((arg) =>
        ["ArrowFunctionExpression", "FunctionExpression"].includes(arg.type)
      );
      if (!callback) {
        if (call.arguments.length === 1 && call.arguments[0].type === "Literal")
          report(call, "Missing test body");
        continue;
      }
      const body = callback.body;
      const steps =
        body.type === "BlockStatement" ? body.body.filter((s) => s.type !== "EmptyStatement") : [];
      if (body.type === "BlockStatement" && !steps.length) report(call, "Empty test");
      let canCheck = false;
      if (
        unusedExpect(body) ||
        steps.some((step) => unusedExpect(step.expression ?? step.argument))
      )
        report(call, "expect has no matcher");
      const first = steps[0];
      if (first?.type === "ReturnStatement" && !first.argument) report(call, "Immediate return");
      if (first?.type === "IfStatement") {
        const guard = first.consequent;
        const exit = guard.type === "BlockStatement" ? guard.body.at(-1) : guard;
        if (exit?.type === "ReturnStatement" && !exit.argument)
          report(call, "Silent early return before checks");
      }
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
      if (modifiers.length) continue;

      const start = tokens.get(callback.start);
      if (start === undefined) continue;
      const parts = [];
      for (let i = start; i < ast.tokens.length && ast.tokens[i].range[0] < callback.end; i++)
        parts.push(ast.tokens[i].value);
      const signature = JSON.stringify(parts);
      if (seen.has(signature))
        report(call, "Duplicate callback in the same block as line " + seen.get(signature));
      else seen.set(signature, call.loc.start.line);
    }
  });
  return findings;
}

export function auditTests() {
  return globSync("{src,src-tauri,scripts}/**/*.test.{js,jsx,mjs}", {
    exclude: ["**/node_modules/**", "**/target/**", "**/vendor/**", "**/artifacts/**"],
  })
    .sort()
    .flatMap((file) => inspectTests(readFileSync(file, "utf8"), file));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const failures = auditTests();
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
  } else console.log("Test quality checks passed.");
}
