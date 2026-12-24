import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { github, models, repository, sha, stageDraft } from "./firmware-publication.mjs";
import { simulation } from "./firmware-rehearsal.mjs";

function fixture() {
  const s = simulation();
  const { repo, actor, plan } = s.options;
  const args = {
    ...s.options,
    head: s.flags.head,
    files: s.files,
    plan: { ...plan, id: 1 },
    notes: s.release.body,
  };
  const releases = [];
  const uploaded = new Map();
  const records = s.assets.splice(0);
  const read = repo.read;
  repo.read = (path, opts) => {
    if (path.startsWith("releases?")) {
      const page = Number(new URLSearchParams(path.split("?")[1]).get("page"));
      return releases.slice((page - 1) * 20, page * 20);
    }
    return read(path, opts);
  };
  repo.createDraft = vi.fn((body) => {
    Object.assign(s.release, body, { author: actor });
    releases.push(s.release);
    return s.release;
  });
  function add(name) {
    const row = records.find((r) => r.name === name);
    s.assets.push({ ...row });
    uploaded.set(name, Buffer.from(s.files[name]));
    return row;
  }
  repo.upload = vi.fn((id, name, bytes) => {
    expect(id).toBe(s.release.id);
    expect(uploaded.has(name)).toBe(false);
    expect(bytes).toEqual(s.files[name]);
    return add(name);
  });
  repo.asset = (row) => uploaded.get(row.name);
  return { ...s, repo, args, releases, uploaded, add, names: Object.keys(s.files) };
}

describe("approved firmware draft", () => {
  it("uses the returned ID and never rewrites complete drafts or published assets", async () => {
    const s = fixture();
    await expect(stageDraft(s.args)).resolves.toBe(23);
    expect(s.repo.createDraft).toHaveBeenCalledWith({
      tag_name: s.args.plan.tag,
      target_commitish: s.args.plan.desktopCommit,
      draft: true,
      prerelease: false,
      make_latest: "false",
      body: s.args.notes,
      name: "PLVS Firmware v0.2.0",
    });
    expect(s.flags.patches).toBe(0);
    await expect(stageDraft(s.args)).resolves.toBe(23);
    await s.run("publish");
    await expect(stageDraft(s.args)).resolves.toBe(23);
    s.revisions.set(s.flags.head, Buffer.from(s.args.plan.catalog));
    await expect(stageDraft(s.args)).resolves.toBe(23);
    expect(s.repo.createDraft).toHaveBeenCalledTimes(1);
    expect(s.repo.upload).toHaveBeenCalledTimes(6);
    expect(s.flags.patches).toBe(1);
  });

  it("finds a partial draft on later pages after a lost upload response", async () => {
    const s = fixture();
    const upload = s.repo.upload.getMockImplementation();
    s.repo.upload.mockImplementationOnce((...args) => {
      upload(...args);
      throw new Error("interrupted");
    });
    await expect(stageDraft(s.args)).rejects.toThrow("interrupted");
    expect(s.assets).toHaveLength(1);
    s.releases.unshift(
      ...Array.from({ length: 20 }, (_, i) => ({ id: 100 + i, tag_name: "other-" + i }))
    );
    await expect(stageDraft(s.args)).resolves.toBe(23);
    expect(s.repo.createDraft).toHaveBeenCalledTimes(1);
    expect(s.repo.upload).toHaveBeenCalledTimes(6);
    expect(s.assets).toHaveLength(6);
  });

  it.each([
    ["wrong release tag", (s) => (s.args.plan.tag = "v0.2.0")],
    [
      "unapproved name in metadata and archive",
      (s) => {
        const key = s.names[0];
        for (const obj of [s.args.plan.assets, s.files]) {
          obj["private.json"] = obj[key];
          delete obj[key];
        }
      },
    ],
    ["unapproved file", (s) => (s.files.extra = Buffer.from("private"))],
    ["omitted file", (s) => delete s.files[s.names.at(-1)]],
    ["changed bytes", (s) => (s.files[s.names.at(-1)][0] ^= 1)],
    ["changed notes", (s) => (s.args.notes += "altered")],
    ["unverified package", (s) => (s.args.verify = () => ({ verified: false }))],
    ["different main revision", (s) => (s.flags.head = "c".repeat(40))],
    ["failed push", (s) => (s.flags.ci = "failure")],
    ["missing baseline", (s) => (s.args.plan.baseCatalogSha256 = sha("other"))],
    [
      "catalog already live",
      (s) => s.revisions.set(s.flags.head, Buffer.from(s.args.plan.catalog)),
    ],
    ["conflicting tag without a release", (s) => (s.release.draft = false)],
    ["desktop too old", (s) => (s.args.verify().boards[models[0]].minimumPlvs = "0.30.0")],
    [
      "catalog changed during verification",
      (s) => {
        const verify = s.args.verify;
        s.args.verify = () => {
          s.revisions.set(s.flags.head, Buffer.from("new"));
          return verify();
        };
      },
    ],
  ])("does not create a draft or upload for %s", async (_label, alter) => {
    const s = fixture();
    alter(s);
    await expect(stageDraft(s.args)).rejects.toThrow();
    expect(s.repo.createDraft).not.toHaveBeenCalled();
    expect(s.repo.upload).not.toHaveBeenCalled();
  });

  it.each([
    ["duplicate drafts", (s) => s.releases.push(s.release)],
    ["other author", (s) => (s.release.author = { login: "other", id: 7 })],
    ["changed notes", (s) => (s.release.body += "changed")],
    ["failed upload", (s) => (s.assets[0].state = "starter")],
    ["unexpected file", (s) => (s.assets[0].name = "other")],
    ["replacement bytes", (s) => (s.uploaded.get(s.names[0])[0] ^= 1)],
    [
      "incomplete immutable release",
      (s) => {
        s.release.draft = false;
        s.release.immutable = true;
      },
    ],
  ])("preserves existing files on %s", async (_label, alter) => {
    const s = fixture();
    s.releases.push(s.release);
    s.add(s.names[0]);
    alter(s);
    await expect(stageDraft(s.args)).rejects.toThrow();
    expect(s.repo.createDraft).not.toHaveBeenCalled();
    expect(s.repo.upload).not.toHaveBeenCalled();
  });

  it("checks remote bytes after the last upload", async () => {
    const s = fixture();
    s.repo.asset = () => Buffer.from("changed");
    await expect(stageDraft(s.args)).rejects.toThrow(/Asset bytes/);
    expect(s.flags.patches).toBe(0);
  });
});

describe("authenticated draft transport", () => {
  it("posts metadata and bytes to the fixed API and upload paths only", async () => {
    const request = vi.fn(() => new Response('{"id":23}', { status: 201 }));
    const repo = github("mock", request);
    const draft = { draft: true, make_latest: "false" };
    const bytes = Buffer.from("asset");
    await repo.createDraft(draft);
    await repo.upload(23, "checksums.txt", bytes);
    expect(request.mock.calls[0][0]).toBe(
      "https://api.github.com/repos/" + repository + "/releases"
    );
    expect(request.mock.calls[1][0]).toBe(
      "https://uploads.github.com/repos/" + repository + "/releases/23/assets?name=checksums.txt"
    );
    for (const [, opts] of request.mock.calls)
      expect(opts).toMatchObject({
        method: "POST",
        redirect: "manual",
        headers: { Authorization: "Bearer mock" },
      });
    expect(request.mock.calls[0][1].body).toBe(JSON.stringify(draft));
    expect(request.mock.calls[1][1].body).toEqual(bytes);
    expect(request.mock.calls[1][1].headers["Content-Type"]).toBe("application/octet-stream");
  });

  it("rejects redirects on both writes", async () => {
    const request = vi.fn(() => Response.redirect("https://invalid.test", 307));
    const repo = github("mock", request);
    await expect(repo.createDraft({ draft: true })).rejects.toThrow();
    await expect(repo.upload(23, "checksums.txt", Buffer.from("test"))).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
  });
});
