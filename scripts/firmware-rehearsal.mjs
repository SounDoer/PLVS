// In-memory GitHub and catalog for the offline release rehearsal. No network or repository writes.
import { strict as assert } from "node:assert";
import { Buffer } from "node:buffer";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { verifier, publishDelivery, scopeHash } from "./firmware-release.mjs";
import { execute, handoff, models, publisher, repository, sha } from "./firmware-publication.mjs";
import { releaseAssetNames } from "./release-assets.mjs";

const mockBytes = (object) => Buffer.from(JSON.stringify(object));
export function sample() {
  const version = "0.2.0",
    key = Buffer.from("mock public key");
  const files = Object.fromEntries(
    [
      "SHA256SUMS.txt",
      "SHA256SUMS.txt.sig",
      ...models.flatMap((m) => [`PLVS-${m}-${version}.plvsfw`, `PLVS-${m}-${version}-initial.bin`]),
    ].map((name) => [name, Buffer.from(name)])
  );
  const boards = Object.fromEntries(
    models.map((m) => [m, { version, minimumPlvs: "0.29.0", imageSha256: sha(m) }])
  );
  const catalog = JSON.stringify({ payload: JSON.stringify({ format: 1, boards }) });
  return {
    version,
    boards,
    key,
    catalog,
    files,
    hardwareCommit: "a".repeat(40),
    desktopCommit: "b".repeat(40),
    manifestId: sha("mock run"),
  };
}

export function simulation(input = sample(), verify) {
  const actor = { login: "test-app[bot]", id: 400 };
  const { version, boards, key, catalog, files, hardwareCommit, desktopCommit, manifestId } = input;
  const title = `PLVS Firmware v${version}`;
  const notes =
    input.dispatch?.body ??
    [
      title,
      "",
      "| Model | Minimum PLVS |",
      "| --- | --- |",
      ...models.map((m) => `| \`${m}\` | ${boards[m].minimumPlvs} |`),
      "",
      `Firmware source revision \`${hardwareCommit}\`.`,
    ].join("\n");
  const metadata = {
    version,
    hardwareCommit,
    desktopCommit,
    manifestId,
    releaseSha256: sha(notes),
    catalogSha256: sha(catalog),
    baseCatalogSha256: "absent",
    publicKeyFileSha256: sha(key),
    images: Object.fromEntries(models.map((m) => [m, boards[m].imageSha256])),
    assets: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha(bytes)])),
  };
  const inputs = input.dispatch?.inputs ?? {
    release_id: "23",
    metadata: JSON.stringify(metadata),
    catalog,
  };
  const plan = handoff(inputs, key);
  assert.equal(plan.manifestId, manifestId);
  assert.equal(plan.desktopCommit, desktopCommit);
  assert.equal(plan.hardwareCommit, hardwareCommit);
  assert.equal(plan.version, version);
  assert.equal(plan.catalog, catalog);
  const release = {
    id: plan.id,
    name: title,
    tag_name: plan.tag,
    target_commitish: desktopCommit,
    body: notes,
    author: actor,
    draft: true,
    prerelease: false,
  };
  const downloads = `https://github.com/${repository}/releases/download/`;
  const assets = Object.keys(files).map((name, i) => ({
    name,
    id: i + 1,
    digest: "sha256:" + sha(files[name]),
    state: "uploaded",
    size: files[name].length,
    browser_download_url: downloads + plan.tag + "/" + name,
  }));
  const desktop = "0.29.0";
  const names = releaseAssetNames(desktop);
  const updater = mockBytes({
    version: desktop,
    platforms: Object.fromEntries(
      Object.entries({
        "darwin-aarch64": names.macosUpdater,
        "linux-x86_64-deb": names.linuxDeb,
        "windows-x86_64": names.windowsInstaller,
      }).map(([id, name]) => [id, { url: downloads + "v" + desktop + "/" + name }])
    ),
  });
  const latest = {
    tag_name: "v" + desktop,
    prerelease: false,
    draft: false,
    assets: [
      {
        name: "latest.json",
        size: updater.length,
        digest: "sha256:" + sha(updater),
        state: "uploaded",
      },
    ],
  };
  const revisions = new Map([[desktopCommit, undefined]]);
  const flags = {
    patches: 0,
    publicFiles: 0,
    ci: "success",
    head: desktopCommit,
    verifications: 0,
  };
  const repo = {
    read(path) {
      if (path === "releases/latest") return latest;
      if (path === "branches/main") return { protected: true, commit: { sha: flags.head } };
      if (path.startsWith("actions/workflows/ci.yml/runs?")) {
        const head_sha = new URLSearchParams(path.split("?")[1]).get("head_sha");
        return {
          workflow_runs: [
            {
              id: 45,
              event: "push",
              head_branch: "main",
              head_sha,
              status: "completed",
              conclusion: flags.ci,
              head_repository: { full_name: repository },
            },
          ],
        };
      }
      if (path.startsWith("contents/firmware")) {
        const bytes = revisions.get(path.split("ref=")[1]);
        if (path.startsWith("contents/firmware?"))
          return [
            { name: "firmware.pub", type: "file" },
            ...(bytes ? [{ name: "catalog.json" }] : []),
          ];
        return {
          encoding: "base64",
          type: "file",
          size: bytes.length,
          content: bytes.toString("base64"),
        };
      }
      if (path === `releases/${plan.id}`) return release;
      if (path === `releases/${plan.id}/assets?per_page=100`) return assets;
      if (path === "git/ref/tags/" + plan.tag)
        return release.draft ? null : { object: { type: "commit", sha: desktopCommit } };
      if (path === `commits?sha=${flags.head}&path=firmware/catalog.json&per_page=1`)
        return [{ sha: flags.rollout }];
      if (path === "commits/" + flags.rollout)
        return {
          parents: [{ sha: desktopCommit }],
          files: [
            {
              filename: "firmware/catalog.json",
              status: revisions.get(desktopCommit) ? "modified" : "added",
            },
          ],
        };
      if (path === "compare/" + desktopCommit + "..." + flags.head + "?per_page=1")
        return { status: "ahead" };
      throw new Error(`Unexpected GitHub API call ${path}`);
    },
    asset(row, tag) {
      if (tag) {
        flags.publicFiles++;
        if (flags.offline) throw new Error("Public download interrupted.");
      }
      return files[row.name];
    },
    updater() {
      return updater;
    },
    served() {
      return revisions.get(flags.head);
    },
    publish(id) {
      assert.equal(id, release.id);
      assert.equal(release.draft, true);
      flags.patches++;
      Object.assign(release, { draft: false, immutable: true });
    },
  };
  const options = {
    repo,
    plan,
    actor,
    verify(...args) {
      flags.verifications++;
      if (verify) return verify(...args);
      return {
        verified: true,
        boards,
        version,
        catalogSha256: sha(catalog),
        publicKeyFileSha256: sha(key),
      };
    },
    stage(bytes) {
      flags.staged = Buffer.from(bytes);
    },
  };
  function run(operation, proof) {
    return execute({ ...options, operation, head: flags.head, proof });
  }
  function commit() {
    assert.ok(flags.staged);
    flags.head = "c".repeat(40);
    flags.rollout = flags.head;
    revisions.set(flags.head, flags.staged);
  }
  return {
    inputs,
    metadata,
    options,
    flags,
    files,
    assets,
    latest,
    release,
    revisions,
    run,
    commit,
  };
}

export async function rehearse(sample, verify) {
  const env = simulation(sample, verify);
  env.flags.offline = true;
  await assert.rejects(env.run("publish"), /interrupted/);
  assert.equal(env.flags.staged, undefined);
  env.flags.offline = false;
  const proof = await env.run("publish");
  await env.run("stage-catalog", proof);
  env.commit();
  const evidence = await env.run("verify-catalog", proof);
  assert.equal(env.flags.patches, 1);
  assert.equal(env.flags.publicFiles, 19);
  assert.equal(evidence.offered, true);
  return {
    simulation: true,
    publicationRequests: env.flags.patches,
    verifiedAnonymousDownloads: 18,
    verification: evidence.verification,
  };
}

// Use the same bytes at every retry. Never call the network client or operate on
// a real release. The temporary key is supplied by the isolated rehearsal only.
export async function rehearseDelivery(root, input, verify, prior) {
  const s = simulation(input, verify);
  const rows = s.assets.splice(0);
  const { repo } = s.options;
  const read = repo.read;
  let created = 0;
  const accepted = new Map();
  repo.read = (path, opts) =>
    path === "releases?per_page=20&page=1" ? (created ? [s.release] : []) : read(path, opts);
  repo.createDraft = (body) => {
    assert.equal(created++, 0);
    return Object.assign(s.release, body, { author: publisher });
  };
  repo.upload = (id, name, bytes) => {
    assert.equal(id, s.release.id);
    assert.deepEqual(bytes, input.files[name]);
    assert.ok(!accepted.has(name));
    accepted.set(name, Buffer.from(bytes));
    s.assets.push(rows.find((row) => row.name === name));
    if (accepted.size === 2) throw new Error("Upload interrupted.");
  };
  const download = repo.asset;
  repo.asset = (row, tag) => {
    const bytes = download(row, tag);
    assert.deepEqual(bytes, accepted.get(row.name));
    return bytes;
  };
  const raw = readFileSync(join(root, "delivery.json"));
  const packet = JSON.parse(raw);
  assert.equal(packet.metadata.manifestId, input.manifestId);
  assert.equal(packet.catalog, input.catalog);
  assert.equal(
    prior ? sha(prior) : "absent",
    packet.metadata.baseCatalogSha256,
    "Incorrect rehearsal baseline."
  );
  if (prior) s.revisions.set(input.desktopCommit, prior);
  const request = {
    root,
    pin: sha(raw),
    scope: scopeHash(input),
    repo,
    head: input.desktopCommit,
    key: input.key,
    verify,
  };
  await assert.rejects(
    publishDelivery({ ...request, scope: sha("other source") }),
    /approved source/
  );
  assert.equal(created, 0);
  await assert.rejects(publishDelivery(request), /Upload interrupted/);
  assert.equal(s.flags.patches, 0);
  s.flags.offline = true;
  await assert.rejects(publishDelivery(request), /Public download interrupted/);
  s.flags.offline = false;
  const { proof, actor } = await publishDelivery(request);
  assert.equal(actor, publisher);
  s.options.actor = publisher;
  s.options.plan = handoff(
    {
      release_id: String(s.release.id),
      metadata: JSON.stringify(packet.metadata),
      catalog: packet.catalog,
    },
    input.key
  );
  await s.run("stage-catalog", proof);
  s.commit();
  const result = await s.run("verify-catalog", proof);
  assert.equal(result.offered, true);
  assert.equal(s.flags.patches, 1);
  assert.equal(accepted.size, 6);
  return {
    simulation: true,
    delivery: request.pin,
    scope: request.scope,
    drafts: created,
    uploads: accepted.size,
    publications: s.flags.patches,
    offered: result.offered,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [bundle, exe, dispatchFile, baselineFile] = process.argv.slice(2);
  assert.ok(bundle && exe, "Expected a rehearsal bundle and the local verifier executable.");
  const read = (name) => readFileSync(join(bundle, name));
  const raw = read("manifest.json"),
    manifest = JSON.parse(raw);
  assert.equal(manifest.mode, "rehearsal");
  const key = read("firmware.pub"),
    catalog = read("catalog.json").toString();
  const files = Object.fromEntries(
    Object.entries(manifest.assets).map(([name, hash]) => {
      assert.match(name, /^[a-zA-Z0-9.-]+$/);
      const bytes = read("assets/" + name);
      assert.equal(sha(bytes), hash);
      return [name, bytes];
    })
  );
  assert.equal(sha(key), manifest.publicKeyFileSha256);
  assert.equal(sha(catalog), manifest.catalogSha256);
  const root = dispatchFile && statSync(dispatchFile).isDirectory() ? dispatchFile : null;
  assert.ok(root || !baselineFile, "A prior catalog requires a delivery directory.");
  const dispatch = dispatchFile && !root ? JSON.parse(readFileSync(dispatchFile, "utf8")) : null;
  const input = { ...manifest, key, catalog, files, manifestId: sha(raw), dispatch };
  const verify = verifier(key, resolve(exe));
  console.log(
    JSON.stringify(
      root
        ? await rehearseDelivery(root, input, verify, baselineFile && readFileSync(baselineFile))
        : await rehearse(input, verify)
    )
  );
}
