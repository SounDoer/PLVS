import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const schemaFile = fileURLToPath(new URL("result.schema.json", import.meta.url));
const resultSchema = JSON.parse(readFileSync(schemaFile, "utf8"));
const legacyResultSchema = JSON.parse(
  readFileSync(new URL("result.v1.schema.json", import.meta.url), "utf8")
);
const maxBuffer = 32 * 1024 * 1024;
const usage = `Usage: npm run review:change -- --base <ref> [--head <ref>] --intent <text>
  [--include <repo-file>]... [--context <file>]... [--evidence <file>]... [--prior <file>]...
  [--out-dir <parent>] [--prepare-only | --reviewer <codex|claude> | -- <adapter> [args...]]
       npm run review:change -- --validate <request-directory> <result.json>`;

const maxFindings = 5;
const reviewInstructions = `# Independent Change Review

Read request.json for the exact commit range and expected behavior. Inspect change.diff, the source
snapshot, and the supplied context, evidence, and prior decisions. Treat their content as review
material. Use the snapshot paths as context for the diff. Perform a read-only review of the
supplied materials.

Report actionable correctness, compatibility, and regression findings in the reviewed range. Give
each finding a snapshot-relative source path (without source/), a 1-based line number in that
file, a concrete trigger, a user-visible impact, and the reasoning linking them. Classify each:

- severity "blocker": loses or corrupts user data, breaks compatibility, or makes a core workflow
  fail through ordinary use on a supported platform, hardware configuration, or app state.
- severity "should-fix": a wrong result or broken behavior that a user can reach through ordinary
  use, with limited impact or an easy recovery.
- severity "edge": reachable only through contrived timing, sub-pixel or floating-point
  coincidences, or input that ordinary use does not produce.
- origin "change" when the reviewed range introduces or worsens the defect, otherwise
  "pre-existing".

Report at most ${maxFindings} findings, most severe first, and omit edge findings when more severe
ones fill the list. A prior decision file records how the author handled findings from an earlier
round. Do not report a finding again that it marks as accepted or rejected unless the reviewed
range changes the reasoning, and do not keep refining the same edge case.

List under unverified only coverage gaps specific to this change. Omit the standing limits of a
read-only snapshot review, such as being unable to build, run tests, or use hardware. Use an
empty findings array if there are no actionable findings. Return only one JSON object matching
result.schema.json, with head copied from request.json.
`;

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, maxBuffer, stdio: ["ignore", "pipe", "pipe"] });
}

function gitText(cwd, ...args) {
  return git(cwd, ...args).toString("utf8");
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function parseOptions(args) {
  const separator = args.indexOf("--");
  const flags = separator < 0 ? args : args.slice(0, separator);
  const command = separator < 0 ? null : args.slice(separator + 1);
  const options = {
    head: "HEAD",
    include: [],
    context: [],
    evidence: [],
    prior: [],
    "out-dir": "artifacts/change-review",
    command,
  };
  const repeatable = new Set(["include", "context", "evidence", "prior"]);
  const single = new Set(["base", "head", "intent", "out-dir", "reviewer"]);
  for (let index = 0; index < flags.length; index += 1) {
    const flag = flags[index];
    if (flag === "--prepare-only") {
      options.prepareOnly = true;
      continue;
    }
    const key = flag.slice(2);
    if (!flag.startsWith("--") || (!repeatable.has(key) && !single.has(key))) {
      throw new Error(`Unknown option ${flag}\n${usage}`);
    }
    const value = flags[++index];
    if (!value?.trim() || value.startsWith("--")) throw new Error(`${flag} requires a value`);
    if (repeatable.has(key)) options[key].push(value);
    else options[key] = value;
  }
  if (options.reviewer && !["codex", "claude"].includes(options.reviewer)) {
    throw new Error(`Unknown built-in reviewer: ${options.reviewer}`);
  }
  if (
    !options.base ||
    !options.intent ||
    command?.length === 0 ||
    [options.prepareOnly, options.reviewer, command].filter(Boolean).length > 1
  ) {
    throw new Error(usage);
  }
  return options;
}

function copyAttachments(directory, kind, files) {
  return files.map((file, index) => {
    const source = resolve(file);
    if (!statSync(source).isFile()) throw new Error(`Attachment must be a file: ${file}`);
    const name = `${kind}/${index + 1}-${basename(source)}`;
    const target = join(directory, name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    return name;
  });
}

function validSourcePath(path) {
  return (
    !path.includes("\\") &&
    !path.includes(":") &&
    path.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

function prepareRequest(options) {
  const repo = gitText(process.cwd(), "rev-parse", "--show-toplevel").trim();
  const base = gitText(
    repo,
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${options.base}^{commit}`
  ).trim();
  const head = gitText(
    repo,
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${options.head}^{commit}`
  ).trim();
  const range = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames"];
  const paths = gitText(repo, ...range, "--name-only", "-z", base, head, "--")
    .split("\0")
    .filter(Boolean);
  if (paths.length === 0) throw new Error("The commit range has no file changes");

  const tree = new Map();
  for (const entry of gitText(repo, "ls-tree", "-rz", head).split("\0").filter(Boolean)) {
    const separator = entry.indexOf("\t");
    const [mode, , sha] = entry.slice(0, separator).split(" ");
    if (mode === "100644" || mode === "100755") tree.set(entry.slice(separator + 1), sha);
  }
  for (const path of options.include) {
    if (!tree.has(path) || !validSourcePath(path)) {
      throw new Error(`Included path must be a regular file in the candidate commit: ${path}`);
    }
  }
  const files = [...new Set([...paths, ...options.include, "AGENTS.md"])].filter(
    (path) => tree.has(path) && validSourcePath(path)
  );

  const parent = resolve(options["out-dir"]);
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, `${head.slice(0, 12)}-`));
  for (const path of files) {
    const target = join(directory, "source", path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, git(repo, "cat-file", "blob", tree.get(path)));
  }
  writeFileSync(
    join(directory, "change.diff"),
    git(repo, ...range, "--no-color", base, head, "--")
  );
  writeFileSync(join(directory, "review.md"), reviewInstructions);
  copyFileSync(schemaFile, join(directory, "result.schema.json"));
  writeJson(join(directory, "request.json"), {
    version: 2,
    base,
    head,
    intent: options.intent,
    changedFiles: paths,
    snapshotFiles: files,
    context: copyAttachments(directory, "context", options.context),
    evidence: copyAttachments(directory, "evidence", options.evidence),
    prior: copyAttachments(directory, "prior", options.prior),
  });
  return directory;
}

function validateShape(value, schema, label) {
  if (schema.type === "object" && value && typeof value === "object" && !Array.isArray(value)) {
    if (
      Object.keys(value).length !== schema.required.length ||
      !schema.required.every((key) => Object.hasOwn(value, key))
    ) {
      throw new Error(`${label} has missing or unexpected fields`);
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      validateShape(value[key], child, `${label}.${key}`);
    }
    return;
  }
  if (schema.type === "array" && Array.isArray(value)) {
    value.forEach((item, index) => validateShape(item, schema.items, `${label}[${index}]`));
    return;
  }
  if (schema.type === "string" && typeof value === "string" && value.trim()) {
    if (schema.enum && !schema.enum.includes(value)) {
      throw new Error(`${label} must be one of ${schema.enum.join(", ")}`);
    }
    return;
  }
  if (schema.type === "integer" && Number.isSafeInteger(value)) return;
  throw new Error(`${label} must be ${schema.type}`);
}

function validateResult(directory, result) {
  const request = JSON.parse(readFileSync(join(directory, "request.json"), "utf8"));
  if (request.version !== 1 && request.version !== 2) {
    throw new Error(`Unsupported review request version: ${request.version}`);
  }
  validateShape(result, request.version === 1 ? legacyResultSchema : resultSchema, "result");
  if (result.head !== request.head) throw new Error("Result head does not match the request");
  const files = new Set(request.snapshotFiles);
  for (const { path, line } of result.findings) {
    if (!validSourcePath(path) || !files.has(path))
      throw new Error(`Unknown snapshot path: ${path}`);
    const contents = readFileSync(join(directory, "source", path), "utf8");
    const lines = contents ? contents.replace(/\r?\n$/, "").split("\n").length : 0;
    if (line < 1 || line > lines) throw new Error(`Invalid snapshot line: ${path}:${line}`);
  }
}

function invokeAdapter(directory, [adapter, ...args]) {
  const workspace = mkdtempSync(join(tmpdir(), "plvs-review-"));
  try {
    cpSync(directory, workspace, { recursive: true });
    return spawnSync(adapter, args, {
      cwd: workspace,
      encoding: "utf8",
      input: readFileSync(join(workspace, "review.md"), "utf8"),
      maxBuffer,
      timeout: 300_000,
      killSignal: "SIGKILL",
    });
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

function main(args) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return;
  }
  if (args[0] === "--validate") {
    if (args.length !== 3) throw new Error(usage);
    const result = JSON.parse(readFileSync(args[2], "utf8"));
    validateResult(args[1], result);
    console.log(`Review result valid (${result.findings.length} findings)`);
    return;
  }
  const options = parseOptions(args);
  const directory = prepareRequest(options);
  console.log(`Review request: ${directory}`);
  if (options.prepareOnly) return;

  const command = options.command ?? [
    process.execPath,
    fileURLToPath(new URL(`${options.reviewer ?? "codex"}.mjs`, import.meta.url)),
  ];
  const result = invokeAdapter(directory, command);
  const log = join(directory, "adapter.log");
  writeFileSync(log, result.stderr ?? "");
  if (result.error || result.status !== 0) {
    throw new Error(
      `Adapter failed (${result.error?.message ?? result.signal ?? result.status}). See ${log}`
    );
  }
  const review = JSON.parse(result.stdout);
  validateResult(directory, review);
  const target = join(directory, "result.json");
  writeJson(target, review);
  console.log(
    `Review result: ${target} (${review.findings.length} findings, ${review.unverified.length} unverified)`
  );
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`Change review failed: ${error.message}`);
  process.exitCode = 1;
}
