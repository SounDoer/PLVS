import { Buffer } from "node:buffer";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  authorize,
  catalogPath,
  authorizeReaderCheck,
  publisher,
  github,
  handoff,
  models,
  repository,
  sha,
} from "./firmware-publication.mjs";
import {
  publishDelivery,
  validateEnvironment,
  validateRun,
  withCatalogLock,
} from "./firmware-release.mjs";
import { rehearse, rehearseDelivery, sample, simulation } from "./firmware-rehearsal.mjs";

const actor = { type: "User", id: 45, login: "SounDoer" };
const head = "a".repeat(40);
const env = {
  GITHUB_WORKFLOW_REF: repository + "/.github/workflows/firmware-release.yml@refs/heads/main",
  GITHUB_REPOSITORY_OWNER_ID: String(actor.id),
  GITHUB_REPOSITORY: repository,
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_REF_PROTECTED: "true",
  GITHUB_SHA: head,
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_ACTOR: actor.login,
  GITHUB_ACTOR_ID: String(actor.id),
  GITHUB_TRIGGERING_ACTOR: actor.login,
};
const event = {
  sender: actor,
  repository: { private: false, full_name: repository, owner: actor },
  inputs: { approval_sha256: sha("delivery"), desktop_commit: head },
};

describe("public firmware handoff", () => {
  it("keeps model-specific notices together for each release, including current offers", () => {
    const root = "firmware/notices";
    const versions = readdirSync(root, { withFileTypes: true }).filter((entry) =>
      entry.isDirectory()
    );
    const { payload } = JSON.parse(readFileSync(catalogPath, "utf8"));
    for (const offer of Object.values(JSON.parse(payload).boards)) {
      expect(versions.map((entry) => entry.name)).toContain(offer.version);
    }
    for (const { name } of versions) {
      const dir = join(root, name);
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const model of models) {
        const file = model + ".txt";
        expect(
          entries.some((entry) => entry.name === file && entry.isFile()),
          join(dir, file)
        ).toBe(true);
        const text = readFileSync(join(dir, file), "utf8");
        expect(text.startsWith("PLVS Firmware third-party notices\n\n" + model + "\n\n")).toBe(
          true
        );
        expect(text.endsWith("\nEnd PLVS Firmware third-party notices\n")).toBe(true);
      }
    }
  });

  it("limits the reader check to a separate read-only workflow without release inputs", () => {
    const workflow = parse(readFileSync(".github/workflows/firmware-reader-check.yml", "utf8"));
    const release = parse(readFileSync(".github/workflows/firmware-release.yml", "utf8"));
    expect(workflow.on).toEqual({ workflow_dispatch: null });
    expect(workflow.permissions).toEqual({});
    expect(workflow.concurrency.group).toBe("plvs-firmware-reader-check");
    expect(workflow.concurrency.group).not.toBe(release.concurrency.group);
    expect(Object.keys(workflow.jobs)).toEqual(["inspect", "check"]);
    const { inspect, check } = workflow.jobs;
    expect(inspect.environment).toBeUndefined();
    expect(inspect.steps[1].env.EXPOSED).toContain("secrets.PLVS_FIRMWARE_READER_KEY");
    expect(check.needs).toBe("inspect");
    expect(check.environment).toBe("firmware-publication");
    for (const job of [inspect, check]) {
      expect(job.permissions).toEqual({ contents: "read", actions: "read" });
      expect(job.steps.find((s) => s.uses?.startsWith("actions/checkout@")).with).toEqual({
        ref: "${{ github.sha }}",
        "persist-credentials": false,
      });
    }
    expect(inspect.steps.at(-1).run).toBe("node scripts/firmware-release.mjs inspect-reader");
    expect(check.steps.at(-3).run).toBe("node scripts/firmware-release.mjs check-reader");
    expect(check.steps.at(-2)).toEqual(release.jobs.publish.steps.find((s) => s.id === "reader"));
    expect(check.steps.at(-1)).toMatchObject({
      run: "python3 -B scripts/firmware-download.py --check-reader",
      env: {
        GH_TOKEN: "${{ steps.reader.outputs.token }}",
        PLVS_FIRMWARE_READER_CHECK: "${{ secrets.PLVS_FIRMWARE_READER_CHECK }}",
      },
    });
    expect(JSON.stringify(workflow)).not.toMatch(
      /upload-artifact|git push|:write|\.mjs publish|stage-catalog|SIGNING_PRIVATE|PLVS_FIRMWARE_SCOPE/
    );
  });

  it("rejects cross-use, stale checks and mismatched revisions before requesting a token", () => {
    const run = {
      ...env,
      GITHUB_WORKFLOW_REF:
        repository + "/.github/workflows/firmware-reader-check.yml@refs/heads/main",
    };
    const check = { ...event, inputs: {} };
    const pin = (rev, offset) =>
      [rev, 123, sha("fixture"), Math.floor(Date.now() / 1000) + offset].join(":");
    const selected = { ...run, PLVS_FIRMWARE_READER_CHECK: pin(head, 1800) };
    authorizeReaderCheck(run, check, head, "inspect-reader");
    authorizeReaderCheck(selected, check, head, "check-reader");
    expect(() => authorize(selected, event, head)).toThrow();
    expect(() => authorizeReaderCheck(selected, event, head, "check-reader")).toThrow();
    for (const change of [
      env,
      { GITHUB_RUN_ATTEMPT: "2" },
      { GITHUB_TRIGGERING_ACTOR: "other" },
      { GITHUB_REF_PROTECTED: "false" },
      { PLVS_FIRMWARE_READER_CHECK: undefined },
      { PLVS_FIRMWARE_READER_CHECK: pin(head, -1) },
      { PLVS_FIRMWARE_READER_CHECK: pin(head, 7200) },
      { PLVS_FIRMWARE_READER_CHECK: pin("b".repeat(40), 600) },
    ])
      expect(() =>
        authorizeReaderCheck({ ...selected, ...change }, check, head, "check-reader")
      ).toThrow();
  });

  it("allows only fresh owner dispatch on protected main with separate read and publication tokens", () => {
    const workflow = parse(readFileSync(".github/workflows/firmware-release.yml", "utf8"));
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toEqual([
      "desktop_commit",
      "approval_sha256",
    ]);
    expect(workflow.permissions).toEqual({});
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
    const { inspect, publish: job } = workflow.jobs;
    expect(inspect.permissions).toEqual({ contents: "read", actions: "read" });
    expect(inspect.steps[0].if).toContain("github.ref_protected");
    expect(inspect.steps[0].run).toBe("exit 1");
    expect(inspect.steps.at(-1).run).toBe("node scripts/firmware-release.mjs inspect");
    expect(job.needs).toBe("inspect");
    expect(job.environment).toBe("firmware-publication");
    expect(job.permissions).toEqual({ contents: "write", actions: "read" });
    expect(job.steps[0].with).toEqual({ ref: "${{ github.sha }}", "persist-credentials": false });
    const reader = job.steps.findIndex((step) => step.id === "reader");
    const authorizeIndex = job.steps.findIndex(
      (step) => step.run === "node scripts/firmware-release.mjs authorize"
    );
    expect(authorizeIndex).toBeGreaterThan(0);
    expect(reader).toBeGreaterThan(authorizeIndex);
    expect(job.steps[reader].with).toEqual({
      "client-id": "${{ vars.PLVS_FIRMWARE_READER_ID }}",
      "private-key": "${{ secrets.PLVS_FIRMWARE_READER_KEY }}",
      owner: "SounDoer",
      repositories: "PLVS-Hardware",
      "permission-actions": "read",
    });
    expect(
      job.steps.filter((step) => step.env?.GH_TOKEN).map((step) => [step.run, step.env.GH_TOKEN])
    ).toEqual([
      ["node scripts/firmware-release.mjs authorize", "${{ github.token }}"],
      ["python3 -B scripts/firmware-download.py", "${{ steps.reader.outputs.token }}"],
      ["node scripts/firmware-release.mjs publish", "${{ github.token }}"],
    ]);
    expect(JSON.stringify(workflow)).not.toMatch(
      /git push|stage-catalog|SIGNING_PRIVATE|PLVS_HANDOFF/
    );
    expect(authorize(env, event, head)).toBe(event.inputs.approval_sha256);
    for (const change of [
      { GITHUB_REPOSITORY_OWNER_ID: "46" },
      { GITHUB_WORKFLOW_REF: "other" },
      { GITHUB_REPOSITORY: "some/fork" },
      { GITHUB_ACTOR_ID: "12" },
      { GITHUB_TRIGGERING_ACTOR: "human" },
      { GITHUB_RUN_ATTEMPT: "2" },
      { GITHUB_EVENT_NAME: "push" },
      { GITHUB_REF_PROTECTED: "false" },
      { GITHUB_REF: "refs/heads/other" },
      { GITHUB_SHA: "c".repeat(40) },
    ])
      expect(() => authorize({ ...env, ...change }, event, head)).toThrow();
    for (const change of [
      { sender: { ...actor, type: "Bot" } },
      { sender: { ...actor, id: 1 } },
      { inputs: {} },
      { inputs: { ...event.inputs, desktop_commit: "main" } },
      { inputs: { approval_sha256: "wrong" } },
      { inputs: { ...event.inputs, catalog: "alternate" } },
    ])
      expect(() => authorize(env, { ...event, ...change }, head)).toThrow();
  });

  it("requires the protected branch restriction and green CI before acquiring a reader token", async () => {
    const {
      options: { repo },
      flags,
    } = simulation();
    const original = repo.read;
    const policy = {
      name: "firmware-publication",
      deployment_branch_policy: { protected_branches: true, custom_branch_policies: false },
    };
    repo.read = (path) => (path === "environments/firmware-publication" ? policy : original(path));
    await validateEnvironment(repo, flags.head);
    await expect(validateEnvironment(repo, "a".repeat(40))).rejects.toThrow(/moved/);
    flags.ci = "failure";
    await expect(validateEnvironment(repo, flags.head)).rejects.toThrow(/CI/);
    flags.ci = "success";
    policy.deployment_branch_policy.protected_branches = false;
    await expect(validateEnvironment(repo, flags.head)).rejects.toThrow(/protected/);
  });

  it("accepts only the exact delivery and source pair, then resumes without republishing", async () => {
    const root = mkdtempSync(join(tmpdir(), "plvs-fw-delivery-"));
    try {
      const s = simulation(),
        { repo, verify } = s.options;
      const read = repo.read;
      repo.read = (path, opts) => (path.startsWith("releases?") ? [s.release] : read(path, opts));
      s.release.author = publisher;
      const bytes = Buffer.from(
        JSON.stringify({
          format: 1,
          planSha256: sha("private decision"),
          metadata: s.metadata,
          catalog: s.inputs.catalog,
          release: s.release.body,
        })
      );
      writeFileSync(join(root, "delivery.json"), bytes);
      for (const [name, data] of Object.entries(s.files)) writeFileSync(join(root, name), data);
      const args = {
        root,
        repo,
        verify,
        head: s.flags.head,
        pin: sha(bytes),
        key: sample().key,
        scope: sha(
          "PLVS Firmware v1\n" + s.metadata.hardwareCommit + "\n" + s.metadata.desktopCommit + "\n"
        ),
      };
      for (const change of [{ pin: sha("other") }, { scope: sha("other") }, { head: head }])
        await expect(publishDelivery({ ...args, ...change })).rejects.toThrow();
      expect(s.flags.patches).toBe(0);
      const recovery = { ...args, head: "c".repeat(40) };
      s.flags.head = recovery.head;
      await expect(publishDelivery(recovery)).rejects.toThrow(/immutable/);
      expect(s.flags.patches).toBe(0);
      s.flags.head = args.head;
      const receipt = await publishDelivery(args);
      expect(receipt.inputs).toEqual(s.inputs);
      expect(receipt.actor).toEqual(publisher);
      expect((await publishDelivery(args)).inputs).toEqual(s.inputs);
      expect(s.flags.patches).toBe(1);
      s.flags.head = recovery.head;
      repo.createDraft =
        repo.upload =
        repo.publish =
          vi.fn(() => {
            throw new Error("Unexpected mutation");
          });
      expect((await publishDelivery(recovery)).inputs).toEqual(s.inputs);
      expect(repo.publish).not.toHaveBeenCalled();
      writeFileSync(join(root, "SHA256SUMS.txt"), "changed");
      await expect(publishDelivery(args)).rejects.toThrow(/Different/);
      writeFileSync(join(root, "private.json"), "unexpected");
      await expect(publishDelivery(args)).rejects.toThrow(/Unexpected/);
      expect(s.flags.patches).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("seeds a verified predecessor for a later release and refuses missing or altered prior bytes", async () => {
    const root = mkdtempSync(join(tmpdir(), "plvs-fw-prior-"));
    try {
      const input = sample(),
        s = simulation(input);
      const prior = Buffer.from(
        JSON.stringify({
          payload: JSON.stringify({
            boards: Object.fromEntries(models.map((model) => [model, { version: "0.1.0" }])),
          }),
        })
      );
      const packet = {
        format: 1,
        planSha256: sha("prior"),
        metadata: { ...s.metadata, baseCatalogSha256: sha(prior) },
        release: s.release.body,
        catalog: input.catalog,
      };
      writeFileSync(join(root, "delivery.json"), JSON.stringify(packet));
      for (const [name, data] of Object.entries(s.files)) writeFileSync(join(root, name), data);
      const verify = vi.fn((plan, files, baseline) => {
        expect(baseline).toEqual(prior);
        return s.options.verify(plan, files, baseline);
      });
      for (const invalid of [undefined, Buffer.from("other")])
        await expect(rehearseDelivery(root, input, verify, invalid)).rejects.toThrow(/baseline/);
      expect(verify).not.toHaveBeenCalled();
      expect(await rehearseDelivery(root, input, verify, prior)).toMatchObject({
        uploads: 6,
        publications: 1,
        offered: true,
      });
      expect(verify).toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("binds catalog evidence to a successfully completed run on the right workflow", () => {
    const run = {
      id: 2,
      run_attempt: 1,
      event: "workflow_dispatch",
      head_repository: event.repository,
      path: ".github/workflows/firmware-release.yml",
      status: "completed",
      conclusion: "success",
      head_branch: "main",
      actor,
      triggering_actor: actor,
    };
    validateRun(run, "2");
    for (const change of [
      { path: "other.yml" },
      { id: 3 },
      { conclusion: "skipped" },
      { run_attempt: 2 },
      { head_branch: "other" },
      { triggering_actor: { ...actor, id: 1 } },
    ])
      expect(() => validateRun({ ...run, ...change }, "2")).toThrow();
  });

  it("requires exact approved bytes, two boards, six safe names and an explicit baseline", () => {
    const { metadata, inputs } = simulation();
    const { key } = sample();
    for (const change of [
      { assets: { ...metadata.assets, "../extra": sha("extra") } },
      { images: { [models[0]]: sha("one") } },
      { baseCatalogSha256: "" },
      { catalogSha256: sha("other") },
      { publicKeyFileSha256: sha("") },
      { version: "0.2.0-beta" },
      { hardwareCommit: "HEAD" },
      { privateReceipt: {} },
    ])
      expect(() =>
        handoff({ ...inputs, metadata: JSON.stringify({ ...metadata, ...change }) }, key)
      ).toThrow();
    expect(() => handoff(inputs, Buffer.alloc(0))).toThrow();
    expect(() => handoff({ ...inputs, release_id: "1/../../2" }, key)).toThrow();
    expect(() => handoff({ ...inputs, catalog: inputs.catalog + "\n" }, key)).toThrow();
    expect(() =>
      handoff({ ...inputs, metadata: '{"version":"0.1.0",' + inputs.metadata.slice(1) }, key)
    ).toThrow();
  });
});

describe("publication and recovery", () => {
  it("resumes interrupted public verification and rolls out both models without republishing", async () => {
    expect(await rehearse()).toMatchObject({
      publicationRequests: 1,
      verifiedAnonymousDownloads: 18,
    });
  });
  it.each([
    ["partial draft", (s) => s.assets.pop()],
    ["extra asset", (s) => s.assets.push(s.assets[0])],
    ["duplicated asset", (s) => (s.assets[0] = s.assets[1])],
    ["wrong size", (s) => s.assets[0].size++],
    ["changed file", (s) => (s.files[s.assets[0].name] = Buffer.alloc(s.assets[0].size))],
    ["wrong uploader", (s) => (s.release.author = { login: "other", id: 7 })],
    ["unexpected tag", (s) => (s.release.tag_name = "v0.2.0")],
    ["wrong target", (s) => (s.release.target_commitish = "main")],
    ["unapproved notes", (s) => (s.release.body += "changed")],
    ["moved Latest", (s) => (s.latest.tag_name = s.options.plan.tag)],
    ["failed verification", (s) => (s.options.verify = () => ({ verified: false }))],
    ["missing prior catalog", (s) => (s.options.plan.baseCatalogSha256 = sha("prior"))],
    ["different catalog", (s) => s.revisions.set(s.flags.head, Buffer.from("other"))],
    ["pending CI", (s) => (s.flags.ci = "cancelled")],
    [
      "bad signature",
      (s) =>
        (s.options.verify = () => {
          throw new Error("Invalid signature.");
        }),
    ],
    [
      "asset changed during verification",
      (s) => {
        const verify = s.options.verify;
        s.options.verify = (...args) => {
          s.assets[0].id++;
          return verify(...args);
        };
      },
    ],
  ])("refuses publication for %s", async (_name, alter) => {
    const s = simulation();
    alter(s);
    await expect(s.run("publish")).rejects.toThrow();
    expect(s.flags.patches).toBe(0);
    expect(s.flags.staged).toBeUndefined();
  });

  it.each([
    ["unverified minimum", (line) => line.replace(/\d+\.\d+\.\d+/, "0.0.1")],
    ["extra test result", (line) => line + " Passed |"],
    ["wrong model", (line) => line.replace(models[0], models[1])],
    ["missing row", () => ""],
  ])("rejects a rehashed compatibility table with %s before publication", async (_, change) => {
    const input = sample();
    const line = `| \`${models[0]}\` | ${input.boards[models[0]].minimumPlvs} |`;
    const body = simulation(input).release.body.replace(line, change);
    const s = simulation({ ...input, dispatch: { body } });
    await expect(s.run("publish")).rejects.toThrow(/compatibility table/);
    expect(s.flags.patches).toBe(0);
  });

  it("stops on incompatibility even if the signatures are good", async () => {
    const input = sample();
    input.boards[models[0]].minimumPlvs = "0.30.0";
    const s = simulation(input);
    await expect(s.run("publish")).rejects.toThrow(/compatibility/);
    expect(s.flags.patches).toBe(0);
  });

  it("rechecks previously signed offers and rejects conflicting writers or dropped unrelated boards", async () => {
    const prior = Buffer.from(
      JSON.stringify({ payload: JSON.stringify({ boards: { another: { version: "0.1.0" } } }) })
    );
    const s = simulation();
    s.revisions.set(s.flags.head, prior);
    s.options.plan.baseCatalogSha256 = sha(prior);
    const validate = vi.fn(s.options.verify);
    s.options.verify = validate;
    await expect(s.run("publish")).rejects.toThrow(/Unrelated/);
    expect(validate.mock.calls[0][2]).toEqual(prior);
    expect(s.flags.patches).toBe(0);
    const competing = simulation();
    const proof = await competing.run("publish");
    competing.revisions.set(competing.flags.head, prior);
    await expect(competing.run("stage-catalog", proof)).rejects.toThrow(/baseline/);
    expect(competing.flags.staged).toBeUndefined();
  });

  it.each([
    ["mutable release", (s) => (s.release.immutable = false)],
    ["extra asset", (s) => s.assets.push(s.assets[0])],
    ["changed digest", (s) => (s.assets[0].digest = "sha256:" + sha("other"))],
    ["unsafe final URL", (s) => (s.assets[0].browser_download_url = "https://invalid.test/")],
    ["bad public bytes", (s) => (s.options.repo.asset = () => Buffer.from("corrupt"))],
    ["desktop Latest hijack", (s) => (s.latest.tag_name = s.options.plan.tag)],
    ["stale raw catalog", (s) => (s.options.repo.served = () => Buffer.from("other"))],
  ])("keeps a published version immutable on %s", async (name, alter) => {
    const s = simulation();
    const proof = await s.run("publish");
    if (name === "stale raw catalog") {
      await s.run("stage-catalog", proof);
      s.commit();
      alter(s);
      await expect(s.run("verify-catalog", proof)).rejects.toThrow(/raw URL/);
    } else {
      alter(s);
      await expect(s.run("stage-catalog", proof)).rejects.toThrow();
      expect(s.flags.staged).toBeUndefined();
    }
    expect(s.flags.patches).toBe(1);
  });
  it("serializes local writers and recovers after an interrupted write", () => {
    const dir = mkdtempSync(join(tmpdir(), "plvs-lock-"));
    try {
      expect(() =>
        withCatalogLock(dir, () => {
          expect(() => withCatalogLock(dir, () => 0)).toThrow(/locked/);
          throw new Error("interrupted");
        })
      ).toThrow("interrupted");
      expect(withCatalogLock(dir, () => 1)).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("checks the exact rollout after unrelated commits land on main", async () => {
    const s = simulation();
    const proof = await s.run("publish");
    await s.run("stage-catalog", proof);
    s.commit();
    const rollout = s.flags.head;
    s.flags.head = "d".repeat(40);
    s.revisions.set(s.flags.head, s.flags.staged);
    expect((await s.run("verify-catalog", proof)).rollout).toBe(rollout);
    s.revisions.set(rollout, Buffer.from("wrong"));
    await expect(s.run("verify-catalog", proof)).rejects.toThrow(/approved catalog/);
  });
  it("consumes the private dispatch and binds the release text to its digest", async () => {
    const data = sample();
    const s = simulation(data);
    const dispatch = { inputs: { ...s.inputs, release_id: "7" }, body: s.release.body };
    await expect(rehearse({ ...data, dispatch })).resolves.toMatchObject({
      publicationRequests: 1,
    });
    dispatch.body += "altered";
    await expect(simulation({ ...data, dispatch }).run("publish")).rejects.toThrow(/Conflicting/);
  });
  it("verifies the exact main CI and does not rewrite an already offered catalog", async () => {
    const s = simulation();
    const proof = await s.run("publish");
    await s.run("stage-catalog", proof);
    s.commit();
    s.options.stage = vi.fn();
    await s.run("stage-catalog", proof);
    expect(s.options.stage).not.toHaveBeenCalled();
    const read = s.options.repo.read;
    s.options.repo.read = (path) => {
      const result = read(path);
      if (path.includes("head_sha=" + s.flags.head)) result.workflow_runs[0].head_sha = head;
      return result;
    };
    await expect(s.run("verify-catalog", proof)).rejects.toThrow(/exact commit/);
  });
});

describe("GitHub transport", () => {
  it("drops authorization on storage redirects, anonymous downloads and raw catalog requests", async () => {
    const redirect = () =>
      Response.redirect("https://release-assets.githubusercontent.com/file", 302);
    const request = vi
      .fn()
      .mockImplementationOnce(redirect)
      .mockImplementationOnce(() => new Response("a"))
      .mockImplementationOnce(redirect)
      .mockImplementationOnce(() => new Response("a"))
      .mockImplementationOnce(() => new Response("c"));
    const repo = github("test-token", request);
    const row = { id: 12, size: 1, name: "file.bin" };
    await repo.asset(row, null);
    await repo.asset(row, "firmware-v0.2.0");
    await repo.served();
    expect(request.mock.calls[0][1].headers.Authorization).toBe("Bearer test-token");
    for (const [, options] of request.mock.calls.slice(1))
      expect(options.headers?.Authorization).toBeUndefined();
    expect(request.mock.calls[2][0]).toBe(
      "https://github.com/SounDoer/PLVS/releases/download/firmware-v0.2.0/file.bin"
    );
    expect(request.mock.calls[4][0]).toBe(
      "https://raw.githubusercontent.com/SounDoer/PLVS/main/firmware/catalog.json"
    );
  });
  it("never follows a write redirect and explicitly leaves Latest unchanged", async () => {
    const request = vi.fn(() => Response.redirect("https://invalid.test/redirect", 302));
    const repo = github("mock", request);
    await expect(repo.publish(23)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]).toMatchObject({
      method: "PATCH",
      redirect: "manual",
      body: JSON.stringify({ draft: false, prerelease: false, make_latest: "false" }),
    });
    await expect(repo.asset({ id: 1, size: 1 }, null)).rejects.toThrow(/redirect/);
    await expect(repo.updater("v0.29.0")).rejects.toThrow(/another release/);
    expect(request).toHaveBeenCalledTimes(3);
  });
});
