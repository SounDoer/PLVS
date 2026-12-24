// The private handoff owns approvals. Only its dedicated GitHub App may present a draft.
// All network paths are constructed locally, including anonymous public asset downloads.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { releaseAssetNames } from "./release-assets.mjs";

export const repository = "SounDoer/PLVS";
export const catalogPath = "firmware/catalog.json";
export const models = ["guition-jc1060p470c-i-w-y-lcd2", "guition-jc8012p4a1c-i-w-y-lcd2"];
const api = `https://api.github.com/repos/${repository}/`;
const releases = `https://github.com/${repository}/releases/`;
const rawCatalog = `https://raw.githubusercontent.com/${repository}/main/${catalogPath}`;
const digest = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const decimal = /^[1-9]\d*$/;
export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function check(ok, message) {
  if (!ok) throw new Error(message);
}

function exactKeys(object, keys) {
  return Boolean(object && isDeepStrictEqual(Object.keys(object).sort(), [...keys].sort()));
}

export function checkActor(actor, env) {
  check(
    /^[a-z0-9-]+\[bot\]$/.test(env.PLVS_HANDOFF_ACTOR) &&
      decimal.test(env.PLVS_HANDOFF_ACTOR_ID) &&
      actor?.type === "Bot" &&
      actor.login === env.PLVS_HANDOFF_ACTOR &&
      String(actor.id) === env.PLVS_HANDOFF_ACTOR_ID,
    "Only the approved handoff App may dispatch."
  );
}

export function authorize(env, event, head) {
  checkActor(event.sender, env);
  check(
    env.GITHUB_REPOSITORY === repository &&
      event.repository?.full_name === repository &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_REF_PROTECTED === "true" &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_ACTOR === env.PLVS_HANDOFF_ACTOR &&
      env.GITHUB_ACTOR_ID === env.PLVS_HANDOFF_ACTOR_ID &&
      env.GITHUB_TRIGGERING_ACTOR === env.GITHUB_ACTOR &&
      env.GITHUB_SHA === head &&
      commit.test(head),
    "Expected the approved dispatch on protected main. Resume from the original private handoff."
  );
}

export function handoff(inputs, key) {
  const { release_id, metadata, catalog } = inputs;
  check(
    typeof release_id === "string" &&
      decimal.test(release_id) &&
      Number.isSafeInteger(Number(release_id)),
    "Invalid release ID."
  );
  const m = JSON.parse(metadata);
  check(
    JSON.stringify(m) === metadata &&
      exactKeys(m, [
        "version",
        "hardwareCommit",
        "desktopCommit",
        "manifestId",
        "assets",
        "images",
        "releaseSha256",
        "catalogSha256",
        "baseCatalogSha256",
        "publicKeyFileSha256",
      ]),
    "Unexpected or ambiguous handoff metadata."
  );
  check(
    [
      m.version,
      m.desktopCommit,
      m.hardwareCommit,
      m.manifestId,
      m.releaseSha256,
      m.baseCatalogSha256,
    ].every((value) => typeof value === "string") &&
      stable.test(m.version) &&
      commit.test(m.desktopCommit) &&
      commit.test(m.hardwareCommit) &&
      digest.test(m.manifestId) &&
      digest.test(m.releaseSha256),
    "Invalid source, version or manifest."
  );
  const names = [
    "SHA256SUMS.txt",
    "SHA256SUMS.txt.sig",
    ...models.flatMap((model) => [
      `PLVS-${model}-${m.version}.plvsfw`,
      `PLVS-${model}-${m.version}-initial.bin`,
    ]),
  ];
  check(
    exactKeys(m.assets, names) &&
      exactKeys(m.images, models) &&
      [...Object.values(m.assets), ...Object.values(m.images)].every(
        (d) => typeof d === "string" && digest.test(d)
      ),
    "Expected approved digests for both boards and six assets."
  );
  check(
    key.toString().trim() && sha(key) === m.publicKeyFileSha256,
    "Missing or different dedicated firmware key."
  );
  check(
    typeof catalog === "string" &&
      Buffer.byteLength(catalog) <= 65536 &&
      sha(catalog) === m.catalogSha256 &&
      m.catalogSha256 !== m.baseCatalogSha256 &&
      (m.baseCatalogSha256 === "absent" || digest.test(m.baseCatalogSha256)),
    "Different catalog or missing baseline."
  );
  return { ...m, id: Number(release_id), catalog, tag: `firmware-v${m.version}` };
}

async function limited(response, limit) {
  check(
    response.status === 200 && Number(response.headers.get("content-length")) <= limit,
    "Download failed or exceeded the size limit."
  );
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    check(length <= limit, "Oversize download.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function github(token, request = fetch) {
  check(token, "GitHub authorization is missing.");
  async function send(
    url,
    { binary = false, patch, missing = false, limit = 1048576, desktopTag } = {}
  ) {
    const headers = {};
    if (url.startsWith(api)) {
      headers.Authorization = `Bearer ${token}`;
      headers.Accept = binary ? "application/octet-stream" : "application/vnd.github+json";
      headers["X-GitHub-Api-Version"] = "2022-11-28";
    }
    if (patch) headers["Content-Type"] = "application/json";
    const options = { redirect: "manual", signal: AbortSignal.timeout(120000) };
    let response = await request(url, {
      ...options,
      headers,
      method: patch ? "PATCH" : "GET",
      body: patch && JSON.stringify(patch),
    });
    if (missing && response.status === 404) return null;
    if (desktopTag) {
      const target = `${releases}download/${desktopTag}/latest.json`;
      check(
        [301, 302, 307, 308].includes(response.status) &&
          response.headers.get("location") === target,
        "Desktop latest.json points to another release."
      );
      response = await request(target, options);
    }
    if (binary && [301, 302, 307, 308].includes(response.status)) {
      const location = new URL(response.headers.get("location"));
      check(
        ["release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(
          location.host
        ) &&
          location.protocol === "https:" &&
          !location.username &&
          !location.password,
        "Unexpected asset redirect."
      );
      response = await request(location, options);
    }
    const bytes = await limited(response, limit);
    return binary ? bytes : JSON.parse(bytes.toString());
  }
  return {
    read: (path, options) => send(api + path, options),
    publish: (id) =>
      send(`${api}releases/${id}`, {
        patch: { draft: false, prerelease: false, make_latest: "false" },
      }),
    asset: (row, tag) =>
      send(tag ? `${releases}download/${tag}/${row.name}` : `${api}releases/assets/${row.id}`, {
        binary: true,
        limit: row.size,
      }),
    updater: (desktopTag) =>
      send(releases + "latest/download/latest.json", { binary: true, desktopTag }),
    served: () => send(rawCatalog, { binary: true, limit: 65536 }),
  };
}

function compareVersions(a, b) {
  check(stable.test(a) && stable.test(b), "Expected stable versions.");
  const left = a.split(".").map(BigInt),
    right = b.split(".").map(BigInt);
  for (const i of [0, 1, 2]) if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  return 0;
}

async function desktop(repo) {
  const info = await repo.read("releases/latest");
  const tag = info.tag_name,
    version = tag.slice(1);
  check(
    tag.startsWith("v") &&
      stable.test(version) &&
      info.draft === false &&
      info.prerelease === false,
    "Latest must be desktop Stable."
  );
  const files = info.assets.filter((asset) => asset.name === "latest.json");
  const bytes = await repo.updater(tag);
  check(
    files.length === 1 &&
      files[0].size === bytes.length &&
      files[0].state === "uploaded" &&
      files[0].digest === "sha256:" + sha(bytes),
    "Desktop updater manifest mismatch."
  );
  const manifest = JSON.parse(bytes);
  const names = releaseAssetNames(version);
  const platforms = {
    "darwin-aarch64": names.macosUpdater,
    "linux-x86_64-deb": names.linuxDeb,
    "windows-x86_64": names.windowsInstaller,
  };
  check(
    manifest.version === version &&
      Object.entries(platforms).every(
        ([platform, file]) =>
          manifest.platforms?.[platform]?.url === `${releases}download/${tag}/${file}`
      ),
    "Desktop updater URLs or version changed."
  );
  return { tag, sha256: sha(bytes) };
}

export async function verifyCI(repo, sha) {
  check(commit.test(sha), "Invalid public commit.");
  const {
    workflow_runs: [run],
  } = await repo.read(
    `actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=1`
  );
  check(
    run?.event === "push" &&
      run.head_branch === "main" &&
      run.head_sha === sha &&
      run.status === "completed" &&
      run.conclusion === "success" &&
      run.head_repository?.full_name === repository,
    "Expected successful main CI for the exact commit."
  );
  return run.id;
}

async function baseline(repo, head) {
  const files = await repo.read(`contents/firmware?ref=${head}`);
  check(
    Array.isArray(files) &&
      files.length < 1000 &&
      files.some((f) => f.name === "firmware.pub" && f.type === "file"),
    "Unconfirmed catalog baseline."
  );
  if (!files.some((f) => f.name === "catalog.json")) return { hash: "absent" };
  const data = await repo.read(`contents/${catalogPath}?ref=${head}`);
  check(
    data.type === "file" && data.encoding === "base64" && data.size <= 65536,
    "Invalid catalog file."
  );
  const bytes = Buffer.from(data.content, "base64");
  check(bytes.length === data.size, "Incomplete catalog file.");
  return { hash: sha(bytes), bytes };
}

async function current(repo, head) {
  const branch = await repo.read("branches/main");
  check(
    branch.protected === true && branch.commit.sha === head,
    "Protected main moved. Reconcile the approved baseline."
  );
  return baseline(repo, head);
}

function checkRelease(release, plan, actor, publicOnly) {
  check(
    release.id === plan.id &&
      release.author?.login === actor.login &&
      release.author?.id === actor.id &&
      release.tag_name === plan.tag &&
      release.target_commitish === plan.desktopCommit &&
      release.name === `PLVS Firmware v${plan.version}` &&
      sha(release.body) === plan.releaseSha256 &&
      release.body.includes(plan.hardwareCommit) &&
      release.prerelease === false &&
      (release.draft === true
        ? !publicOnly
        : release.draft === false && release.immutable === true),
    "Conflicting, mutable or unpublished release."
  );
}

async function inspect(repo, plan, actor, publicOnly) {
  const release = await repo.read(`releases/${plan.id}`);
  checkRelease(release, plan, actor, publicOnly);
  const tag = await repo.read(`git/ref/tags/${plan.tag}`, { missing: release.draft });
  check(
    tag === null
      ? release.draft
      : tag.object.type === "commit" && tag.object.sha === plan.desktopCommit,
    "Conflicting firmware tag."
  );
  const assets = await repo.read(`releases/${plan.id}/assets?per_page=100`);
  const records = {};
  check(assets.length === 6, "Expected six release files.");
  for (const row of assets) {
    check(
      Object.hasOwn(plan.assets, row.name) &&
        !Object.hasOwn(records, row.name) &&
        Number.isSafeInteger(row.id) &&
        row.id > 0 &&
        Number.isSafeInteger(row.size) &&
        row.size > 0 &&
        row.size <= 5 * 1024 * 1024 &&
        row.state === "uploaded" &&
        row.digest === "sha256:" + plan.assets[row.name] &&
        (release.draft ||
          row.browser_download_url === `${releases}download/${plan.tag}/${row.name}`),
      "Unapproved asset, digest, size or URL."
    );
    records[row.name] = { id: row.id, name: row.name, size: row.size };
  }
  return { draft: release.draft, notes: release.body, records };
}

function boards(bytes) {
  return JSON.parse(JSON.parse(bytes).payload).boards;
}

async function verifyDownload(repo, plan, state, latest, verifier, prior, unchangedCatalog) {
  const files = {};
  for (const row of Object.values(state.records)) {
    const file = await repo.asset(row, state.draft ? null : plan.tag);
    check(
      file.length === row.size && sha(file) === plan.assets[row.name],
      "Asset bytes differ from approval."
    );
    files[row.name] = file;
  }
  const report = await verifier(plan, files, prior);
  check(
    report.verified === true &&
      report.catalogSha256 === plan.catalogSha256 &&
      report.publicKeyFileSha256 === plan.publicKeyFileSha256 &&
      report.version === plan.version,
    "Firmware verifier rejected the release."
  );
  const entries = boards(plan.catalog);
  for (const model of models) {
    const minimum = report.boards[model].minimumPlvs;
    check(
      report.boards[model].imageSha256 === plan.images[model] &&
        compareVersions(latest.tag.slice(1), minimum) >= 0 &&
        state.notes
          .split("\n")
          .some((line) => line.includes(model) && line.includes(`| ${minimum} | Passed |`)),
      "Desktop compatibility or acceptance evidence mismatch."
    );
  }
  if (unchangedCatalog) return report;
  const previous = prior ? boards(prior) : {};
  for (const model of new Set([...Object.keys(previous), ...Object.keys(entries)])) {
    if (models.includes(model)) {
      if (previous[model])
        check(
          compareVersions(plan.version, previous[model].version) > 0,
          "Firmware must advance both models."
        );
    } else
      check(isDeepStrictEqual(previous[model], entries[model]), "Unrelated catalog entry changed.");
  }
  return report;
}

export async function execute({ repo, plan, head, actor, verify, operation, proof, stage }) {
  const publish = operation === "publish";
  const landed = operation === "verify-catalog";
  check(publish || landed || operation === "stage-catalog", "Unknown publication step.");
  check(commit.test(head), "Expected precise main revision.");
  const base = await current(repo, head);
  if (plan.desktopCommit !== head) {
    const compare = await repo.read(`compare/${plan.desktopCommit}...${head}?per_page=1`);
    check(compare.status === "ahead", "The approved PLVS revision must be on main.");
  }
  const sourceCI = await verifyCI(repo, plan.desktopCommit);
  const latest = await desktop(repo);
  if (!publish)
    check(
      isDeepStrictEqual(latest, proof.latest),
      "Latest changed since the approved publication."
    );
  let state = await inspect(repo, plan, actor, !publish);
  const offered = base.hash === plan.catalogSha256;
  check(
    (!state.draft && offered) || (!landed && base.hash === plan.baseCatalogSha256),
    "Missing or changed catalog baseline."
  );
  let prior, rollout;
  if (landed) {
    const history = await repo.read(`commits?sha=${head}&path=${catalogPath}&per_page=1`);
    rollout = history[0]?.sha;
    check(
      commit.test(rollout) && (await baseline(repo, rollout)).hash === plan.catalogSha256,
      "No approved catalog commit on main."
    );
    const change = await repo.read(`commits/${rollout}`);
    check(
      change.parents.length === 1 &&
        change.files.length === 1 &&
        change.files[0].filename === catalogPath &&
        ["added", "modified"].includes(change.files[0].status),
      "Expected a dedicated catalog commit."
    );
    prior = await baseline(repo, change.parents[0].sha);
    check(
      prior.hash === plan.baseCatalogSha256,
      "The approved baseline did not precede this rollout."
    );
  } else if (!offered) prior = base;
  const validate = (s) =>
    verifyDownload(repo, plan, s, latest, verify, prior?.bytes, offered && !landed);
  async function unchanged() {
    check(
      isDeepStrictEqual(state, await inspect(repo, plan, actor, !state.draft)),
      "Draft or release changed during verification."
    );
    check(isDeepStrictEqual(latest, await desktop(repo)), "Desktop Latest changed.");
    check((await current(repo, head)).hash === base.hash, "Catalog changed during verification.");
  }
  if (state.draft) {
    await validate(state);
    await unchanged();
    // The only release mutation. A lost response is resolved by re-reading this ID on retry.
    await repo.publish(plan.id);
    const published = await inspect(repo, plan, actor, true);
    check(
      isDeepStrictEqual(state.records, published.records),
      "Asset identities changed at publication."
    );
    state = published;
  }
  const verification = await validate(state);
  if (!publish)
    check(
      isDeepStrictEqual(proof.verification, verification),
      "Published verifier evidence changed."
    );
  const catalogCI = landed ? await verifyCI(repo, rollout) : undefined;
  if (landed)
    check(
      sha(await repo.served()) === plan.catalogSha256,
      "The fixed raw URL is not serving the approved catalog yet."
    );
  await unchanged();
  if (operation === "stage-catalog" && !offered) stage(plan.catalog, base.hash);
  return {
    tag: plan.tag,
    manifestId: plan.manifestId,
    head,
    latest,
    sourceCI,
    rollout,
    catalogCI,
    verification,
    offered,
  };
}
