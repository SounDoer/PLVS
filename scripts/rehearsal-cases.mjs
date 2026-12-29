import { createRequire } from "node:module";

// Load the trusted checkout's parser only for a drill. Ordinary release jobs
// validate their source before installing dependencies. Never import a test file.
const require = createRequire(import.meta.url);

// Only inspect inline options. Never evaluate an expression from the candidate
// to decide whether a test (or its enclosing suite) is enabled.
function activeOptions(options) {
  return options.properties.every((property) => {
    if (property.type !== "ObjectProperty" || property.computed) return false;
    const key = property.key.name ?? property.key.value;
    if (!["skip", "todo", "fails"].includes(key)) return true;
    return property.value.type === "BooleanLiteral" && !property.value.value;
  });
}

function vitestCases(source) {
  const { parse } = require("@babel/parser");
  const { program } = parse(source, { sourceType: "unambiguous", plugins: ["jsx"] });
  const names = new Set();
  function visit(statement) {
    if (statement.type === "BlockStatement") {
      statement.body.forEach(visit);
      return;
    }
    const call = statement.type === "ExpressionStatement" ? statement.expression : statement;
    if (call.type !== "CallExpression" || call.callee.type !== "Identifier") return;
    const [title, second, third] = call.arguments;
    const hasOptions = second?.type === "ObjectExpression";
    if (hasOptions && !activeOptions(second)) return;
    const callback = hasOptions ? third : second;
    if (!["ArrowFunctionExpression", "FunctionExpression"].includes(callback?.type)) return;
    if (["describe", "suite"].includes(call.callee.name)) {
      visit(callback.body);
    } else if (
      ["it", "test"].includes(call.callee.name) &&
      title.type === "StringLiteral" &&
      title.value.trim()
    ) {
      names.add(title.value);
    }
  }
  program.body.forEach(visit);
  return names;
}

function rustCases(source) {
  // Keep a quote character or a raw Windows path ending in a backslash
  // from hiding subsequent tests. Raw strings may have zero or more hashes.
  const code = source.replace(
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'\\?"'|\b[bc]?r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"/g,
    " "
  );
  const names = new Set();
  for (const [, attributes, name] of code.matchAll(
    /^[ \t]*((?:#\s*\[[^\]]*\]\s*)+)fn\s+(\w+)\s*\(/gm
  )) {
    if (/\[\s*test\s*\]/.test(attributes) && !/\[\s*ignore\b/.test(attributes)) names.add(name);
  }
  return names;
}

// Git identifies the old and new file contents, including detected renames.
// Compare complete inventories so editing a callback or changing how a literal
// is quoted never creates a new test. Reuse inventories across the four ranges.
export function createCaseComparison(git) {
  const cache = new Map();
  function cases(blob, rust) {
    if (/^0+$/.test(blob)) return new Set();
    const key = (rust ? "rust:" : "js:") + blob;
    if (!cache.has(key)) {
      const source = git("cat-file", "blob", blob);
      cache.set(key, rust ? rustCases(source) : vitestCases(source));
    }
    return cache.get(key);
  }
  return function addedCases(from, to, { introducing = false, paths } = {}) {
    const fields = git(
      "diff",
      "--raw",
      "--no-abbrev",
      "--find-renames",
      "--diff-filter=AMR",
      "-z",
      from,
      to,
      "--",
      "*.test.js",
      "*.test.jsx",
      "*.test.mjs",
      "src-tauri/*.rs"
    ).split("\0");
    const added = new Set();
    for (let i = 0; fields[i];) {
      const [, mode, before, after, status] = fields[i++].split(" ");
      if (status.startsWith("R")) i++;
      const path = fields[i++];
      if (!mode.startsWith("100") || (paths && !paths.has(path))) continue;
      const rust = path.endsWith(".rs");
      const previous = cases(before, rust);
      const current = cases(after, rust);
      // Renaming one old test cannot qualify. Later unrelated removals on
      // main must not invalidate a case the actual forward port added.
      if (introducing && current.size <= previous.size) continue;
      for (const name of current) {
        if (!previous.has(name)) added.add(path + "\0" + name);
      }
    }
    return added;
  };
}
