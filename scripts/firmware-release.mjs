import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  authorize,
  catalogPath,
  check,
  checkActor,
  execute,
  github,
  handoff,
  models,
  repository,
  sha,
} from "./firmware-publication.mjs";

const command = (file, ...args) => execFileSync(file, args, { encoding: "utf8" }).trim();
const git = (...args) => command("git", ...args);
const gh = (...args) => command("gh", ...args);
const readJSON = (path) => JSON.parse(readFileSync(path, "utf8"));
const authorizations = ["PLVS_HANDOFF_ACTOR", "PLVS_HANDOFF_ACTOR_ID"];

function temporary(work) {
  const dir = mkdtempSync(join(tmpdir(), "plvs-firmware-"));
  try {
    return work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function verifier(key, executable) {
  return (plan, files, prior) =>
    temporary((dir) => {
      const publicKey = join(dir, "firmware.pub"),
        catalog = join(dir, "catalog.json"),
        assets = join(dir, "assets");
      writeFileSync(publicKey, key);
      const trust = ["--public-key", publicKey, "--catalog", catalog];
      const run = (args) =>
        JSON.parse(
          execFileSync(executable, args, {
            encoding: "utf8",
            env: { SystemRoot: process.env.SystemRoot },
          })
        );
      if (prior) {
        writeFileSync(catalog, prior);
        const old = run(["--catalog-only", ...trust]);
        check(
          old.verified === true && old.catalogSha256 === plan.baseCatalogSha256,
          "Untrusted prior catalog."
        );
      }
      writeFileSync(catalog, plan.catalog);
      mkdirSync(assets);
      for (const [name, bytes] of Object.entries(files)) writeFileSync(join(assets, name), bytes);
      return run([
        ...trust,
        "--assets",
        assets,
        "--version",
        plan.version,
        ...models.flatMap((model) => ["--image-sha256", `${model}=${plan.images[model]}`]),
      ]);
    });
}

function cleanMain(head) {
  check(
    git("branch", "--show-current") === "main" &&
      git("rev-parse", "HEAD") === head &&
      !git("status", "--porcelain", "--untracked-files=all"),
    "Use a clean main checkout."
  );
}

// The OS releases SQLite's exclusive transaction even when the writer is killed.
// Keep the shared file in place to prevent a second writer locking a different inode.
export function withCatalogLock(common, write) {
  const lock = new DatabaseSync(join(common, "plvs-catalog.sqlite"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
    return write();
  } finally {
    lock.close();
  }
}

export function stageCatalog(head, bytes, base) {
  const common = git("rev-parse", "--git-common-dir");
  return withCatalogLock(common, () => {
    cleanMain(head);
    check(lstatSync("firmware").isDirectory(), "Expected the firmware directory.");
    const previous = existsSync(catalogPath)
      ? lstatSync(catalogPath).isFile() && sha(readFileSync(catalogPath))
      : "absent";
    check(
      previous === base,
      "Local baseline changed. Obtain a revised signed catalog and approval."
    );
    const scratch = mkdtempSync(join("firmware", ".plvs-staging-"));
    try {
      const candidate = join(scratch, "catalog.json");
      writeFileSync(candidate, bytes, { flag: "wx" });
      renameSync(candidate, catalogPath);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
}

export function validateRun(run, id, env) {
  check(
    String(run.id) === id &&
      run.run_attempt === 1 &&
      run.event === "workflow_dispatch" &&
      run.head_repository?.full_name === repository &&
      run.path === ".github/workflows/firmware-release.yml" &&
      run.status === "completed" &&
      run.conclusion === "success" &&
      run.head_branch === "main",
    "Expected a successful approved firmware publication on main."
  );
  checkActor(run.actor, env);
  checkActor(run.triggering_actor, env);
}

async function approvedReceipt(repo, id) {
  const env = Object.fromEntries(
    authorizations.map((name) => [name, gh("variable", "get", name, "--repo", repository)])
  );
  const run = await repo.read(`actions/runs/${id}`);
  validateRun(run, id, env);
  const receipt = temporary((dir) => {
    gh("run", "download", id, "--repo", repository, "--name", "catalog-rollout", "--dir", dir);
    const file = join(dir, "catalog-rollout.json");
    const info = lstatSync(file);
    check(info.isFile() && info.size < 262144, "Invalid publication receipt.");
    return readJSON(file);
  });
  check(
    receipt.runId === id &&
      receipt.proof.head === run.head_sha &&
      receipt.actor.login === run.actor.login &&
      receipt.actor.id === run.actor.id,
    "Mismatched publication evidence."
  );
  return receipt;
}

async function main([operation, id, ...extra], env) {
  check(!extra.length, "Unexpected command arguments.");
  const head = git("rev-parse", "HEAD");
  const key = readFileSync("firmware/firmware.pub");
  const executable = resolve(
    "src-tauri",
    "target",
    "release",
    `plvs-firmware-verifier${process.platform === "win32" ? ".exe" : ""}`
  );
  const verify = verifier(key, executable);
  if (["authorize", "publish"].includes(operation)) {
    check(id === undefined, "Dispatch inputs must come from the event.");
    const event = readJSON(env.GITHUB_EVENT_PATH);
    authorize(env, event, head);
    const inputs = event.inputs;
    const plan = handoff(inputs, key);
    if (operation === "authorize") return { approved: plan.manifestId };
    const actor = { login: event.sender.login, id: event.sender.id };
    const proof = await execute({
      operation,
      repo: github(env.GH_TOKEN),
      plan,
      head,
      actor,
      verify,
    });
    const receipt = { inputs, proof, actor, runId: env.GITHUB_RUN_ID };
    writeFileSync(join(env.RUNNER_TEMP, "catalog-rollout.json"), JSON.stringify(receipt), {
      flag: "wx",
    });
    return proof;
  }
  check(
    ["stage-catalog", "verify-catalog"].includes(operation) &&
      /^[1-9]\d*$/.test(id) &&
      !env.GITHUB_ACTIONS,
    "Expected stage-catalog or verify-catalog with the trusted public workflow run ID in a local main checkout."
  );
  cleanMain(head);
  const repo = github(gh("auth", "token", "--hostname", "github.com"));
  const { inputs, proof, actor } = await approvedReceipt(repo, id);
  const plan = handoff(inputs, key);
  return execute({
    operation,
    repo,
    plan,
    head,
    actor,
    verify,
    proof,
    stage: (catalog, base) => stageCatalog(head, catalog, base),
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), process.env)
    .then((proof) => console.log(JSON.stringify(proof)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
