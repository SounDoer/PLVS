import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  authorize,
  authorizeReaderCheck,
  catalogPath,
  check,
  checkActor,
  execute,
  github,
  handoff,
  models,
  publisher,
  stageDraft,
  verifyCI,
  repository,
  sha,
} from "./firmware-publication.mjs";

const command = (file, ...args) => execFileSync(file, args, { encoding: "utf8" }).trim();
const git = (...args) => command("git", ...args);
const gh = (...args) => command("gh", ...args);
const readJSON = (path) => JSON.parse(readFileSync(path, "utf8"));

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

export function scopeHash({ hardwareCommit, desktopCommit }) {
  return sha(`PLVS Firmware v1\n${hardwareCommit}\n${desktopCommit}\n`);
}

export async function validateEnvironment(repo, head) {
  const policy = await repo.read("environments/firmware-publication");
  check(
    policy.name === "firmware-publication" &&
      policy.deployment_branch_policy?.protected_branches === true &&
      policy.deployment_branch_policy?.custom_branch_policies === false,
    "Restrict the publication environment to protected branches."
  );
  const main = await repo.read("branches/main");
  check(main.protected === true && main.commit.sha === head, "Protected main has moved.");
  await verifyCI(repo, head);
}

// Only publication material may enter the public receipt. A private plan is
// represented by its digest. The release ID is assigned by GitHub after review.
export function delivery(root, pin, key) {
  const read = (name, max) => {
    const path = join(root, name);
    const stat = lstatSync(path);
    check(stat.isFile() && stat.size > 0 && stat.size <= max, "Invalid delivery file.");
    return readFileSync(path);
  };
  check(lstatSync(root).isDirectory(), "Expected isolated delivery.");
  const raw = read("delivery.json", 524288);
  check(sha(raw) === pin, "Delivery changed.");
  const packet = JSON.parse(raw.toString("utf8"));
  const { format, metadata, catalog, release, planSha256 } = packet;
  check(
    isDeepStrictEqual(Object.keys(packet).sort(), [
      "catalog",
      "format",
      "metadata",
      "planSha256",
      "release",
    ]) &&
      format === 1 &&
      typeof planSha256 === "string" &&
      /^[0-9a-f]{64}$/.test(planSha256),
    "Invalid delivery schema."
  );
  const inputs = { metadata: JSON.stringify(metadata), catalog };
  const plan = handoff({ ...inputs, release_id: "1" }, key);
  check(
    typeof release === "string" && sha(release) === plan.releaseSha256,
    "Different release notes."
  );
  const names = Object.keys(plan.assets);
  check(readdirSync(root).length === names.length + 1, "Unexpected delivery files.");
  const files = Object.fromEntries(
    names.map((name) => {
      const bytes = read(name, 5 * 1024 * 1024);
      check(sha(bytes) === plan.assets[name], "Different firmware artifact.");
      return [name, bytes];
    })
  );
  return { plan, inputs, files, notes: release };
}

export async function publishDelivery({ root, pin, scope, key, repo, head, verify }) {
  const { plan, inputs, files, notes } = delivery(root, pin, key);
  check(scope === scopeHash(plan), "Delivery is outside the approved source revisions.");
  const actor = publisher;
  const id = await stageDraft({ repo, plan, head, actor, verify, files, notes });
  const proof = await execute({
    operation: "publish",
    repo,
    plan: { ...plan, id },
    head,
    actor,
    verify,
  });
  return { inputs: { ...inputs, release_id: String(id) }, proof, actor };
}

export function validateRun(run, id) {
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
  checkActor(run.actor, run.head_repository.owner);
  checkActor(run.triggering_actor, run.head_repository.owner);
}

async function approvedReceipt(repo, id) {
  const run = await repo.read(`actions/runs/${id}`);
  validateRun(run, id);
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
      receipt.actor.login === publisher.login &&
      receipt.actor.id === publisher.id,
    "Mismatched publication evidence."
  );
  return receipt;
}

async function main([operation, id, ...extra], env) {
  check(!extra.length, "Unexpected command arguments.");
  const head = git("rev-parse", "HEAD");
  if (["inspect-reader", "check-reader"].includes(operation)) {
    check(id === undefined, "Reader checks accept no arguments.");
    authorizeReaderCheck(env, readJSON(env.GITHUB_EVENT_PATH), head, operation);
    await validateEnvironment(github(env.GH_TOKEN), head);
    return { readerCheck: operation };
  }
  const key = readFileSync("firmware/firmware.pub");
  const executable = resolve(
    "src-tauri",
    "target",
    "release",
    `plvs-firmware-verifier${process.platform === "win32" ? ".exe" : ""}`
  );
  const verify = verifier(key, executable);
  if (["inspect", "authorize", "publish"].includes(operation)) {
    check(id === undefined, "Dispatch inputs must come from the event.");
    const event = readJSON(env.GITHUB_EVENT_PATH);
    const pin = authorize(env, event, head);
    const repo = github(env.GH_TOKEN);
    await validateEnvironment(repo, head);
    if (operation === "inspect") return { delivery: pin };
    const scope = env.PLVS_FIRMWARE_SCOPE_SHA256;
    check(
      typeof scope === "string" && /^[a-f0-9]{64}$/.test(scope),
      "Missing approved source revisions."
    );
    if (operation === "authorize") return { delivery: pin };
    const result = await publishDelivery({
      root: join(env.RUNNER_TEMP, "firmware-delivery"),
      pin,
      scope,
      key,
      head,
      repo,
      verify,
    });
    const receipt = { ...result, runId: env.GITHUB_RUN_ID };
    writeFileSync(join(env.RUNNER_TEMP, "catalog-rollout.json"), JSON.stringify(receipt), {
      flag: "wx",
    });
    return result.proof;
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
