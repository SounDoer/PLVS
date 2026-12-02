import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { archiveCandidates, detectProductImages, notify } from "./check-product-image-archive.mjs";

const sha = "1".repeat(40);
const png = "PNG bytes";
const webp = "WebP bytes";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const record = {
  placement: "website",
  sourceCommit: sha,
  sourceDate: "2026-12-03",
  scene: "measured-stereo",
  pngSha256: hash(png),
  webpSha256: hash(webp),
};

function publication({ liveImage = webp, readme = null } = {}) {
  const repository = "SounDoer/PLVS";
  const siteRepository = "SounDoer/PLVS-Website";
  const head = { sha, commit: { author: { date: "2026-12-02T23:00:00Z" } } };
  return async (url) => {
    const path = new URL(url).pathname;
    if (path === "/publication.json") {
      return Response.json({
        schemaVersion: 1,
        repository,
        siteRepository,
        websiteSha: sha,
        productSha: sha,
        siteSourceSha: sha,
        contentSha: sha,
        policySha: sha,
      });
    }
    if (path.endsWith("/README.md")) {
      return new Response(
        readme ??
          '<p align="center">\n  <img src="https://raw.githubusercontent.com/' +
            siteRepository +
            '/main/website/assets/landing-hero.webp" width="100%"/>\n</p>'
      );
    }
    if (path.endsWith("/commits/main") || path.endsWith("/commits/" + sha))
      return Response.json(head);
    if (path.endsWith("/landing-hero.json")) {
      return Response.json({ fixture: "stereo", rawSha256: hash(png), sha256: hash(webp) });
    }
    if (path.endsWith("/landing-hero.png")) return new Response(png);
    if (path === "/assets/landing-hero.webp") return new Response(liveImage);
    if (path.endsWith("/landing-hero.webp")) return new Response(webp);
    throw new Error("Unexpected read: " + url);
  };
}

describe("Product image archive queue", () => {
  it("pins both published placements and deduplicates matching image pairs", async () => {
    const { observed, errors } = await detectProductImages(publication());
    expect(errors).toEqual([]);
    expect(observed).toEqual([record, { ...record, placement: "readme" }]);
    expect(archiveCandidates(observed)).toEqual([record]);
    expect(archiveCandidates(observed, [record])).toEqual([]);
  });

  it("does not queue a site image when live bytes disagree with the publication marker", async () => {
    const { observed, errors } = await detectProductImages(publication({ liveImage: "old image" }));
    expect(observed).toEqual([{ ...record, placement: "readme" }]);
    expect(errors).toEqual([expect.stringContaining("disagrees with the pinned website image")]);
  });

  it("refuses a matching stale marker and image from an earlier deployment", async () => {
    const read = publication();
    const marker = await (await read("https://example.org/publication.json")).json();
    const { observed, errors } = await detectProductImages(read, [], {
      ...marker,
      contentSha: "2".repeat(40),
    });
    expect(observed).toEqual([{ ...record, placement: "readme" }]);
    expect(errors).toEqual([expect.stringContaining("differs from the verified deployment")]);
  });

  it.each([true, false])(
    "detects supersession during a public byte check (automatic=%s)",
    async (automatic) => {
      const read = publication();
      const marker = await (await read("https://example.org/publication.json")).json();
      let markerReads = 0;
      const { observed, errors } = await detectProductImages(
        (url) => {
          if (new URL(url).pathname === "/publication.json" && ++markerReads > 1)
            return Promise.resolve(Response.json({ ...marker, contentSha: "3".repeat(40) }));
          return read(url);
        },
        [],
        automatic ? marker : null
      );
      expect(observed).toEqual([{ ...record, placement: "readme" }]);
      expect(errors).toEqual([expect.stringContaining("differs from the verified deployment")]);
    }
  );

  it("rejects a README source that changed while its public bytes were verified", async () => {
    const read = publication();
    let heads = 0;
    const { observed, errors } = await detectProductImages(async (url) => {
      const response = await read(url);
      if (new URL(url).pathname.endsWith("/PLVS-Website/commits/main") && ++heads > 1) {
        return Response.json({ ...(await response.json()), sha: "3".repeat(40) });
      }
      return response;
    });
    expect(observed).toEqual([record]);
    expect(errors).toEqual([expect.stringContaining("readme source changed")]);
  });

  it("ignores a former README hero retained in a comment", async () => {
    const readme =
      '<!-- <p align="center"><img src="https://raw.githubusercontent.com/SounDoer/PLVS-Website/main/website/assets/landing-hero.webp"/></p> -->';
    const { observed, errors } = await detectProductImages(publication({ readme }));
    expect(observed).toEqual([record]);
    expect(errors).toEqual([expect.stringContaining("README hero reference changed")]);
  });

  it("ignores an example hero inside a tilde fence", async () => {
    const readme =
      '~~~html\n<p align="center"><img src="https://raw.githubusercontent.com/SounDoer/PLVS-Website/main/website/assets/landing-hero.webp"/></p>\n~~~';
    expect((await detectProductImages(publication({ readme }))).observed).toEqual([record]);
  });

  it("rechecks a stale public image against its pinned pair", async () => {
    const read = publication();
    let attempt = 0;
    const { observed, errors } = await detectProductImages(
      (url) => {
        if (new URL(url).pathname === "/assets/landing-hero.webp" && ++attempt < 3) {
          if (attempt === 1) throw new Error("HTTP 503");
          return Promise.resolve(new Response("stale bytes"));
        }
        return read(url);
      },
      [0, 0]
    );
    expect(errors).toEqual([]);
    expect(observed).toHaveLength(2);
  });

  it("keeps a verified website hero when the README CDN lags", async () => {
    const read = publication();
    const { observed, errors } = await detectProductImages((url) =>
      new URL(url).pathname.endsWith("/main/website/assets/landing-hero.webp")
        ? Promise.resolve(new Response("stale README image"))
        : read(url)
    );
    expect(observed).toEqual([record]);
    expect(errors).toEqual([expect.stringContaining("disagrees with the pinned readme image")]);
  });

  it("records a baseline swap before the queue exists without leaving archive work open", async () => {
    const readme = {
      ...record,
      placement: "readme",
      pngSha256: "98f0911e9b4d42b80422beaa61246ae13739b67c759e3b85b542978e833589b9",
      webpSha256: "dd151960d0f46b4acb856951e0b17e2bd513e9a5d5dfcadfc335ef003d9d0186",
    };
    const writes = [];
    async function api(url, { method, body }) {
      if (method === "GET") return Response.json([]);
      writes.push(JSON.parse(body));
      return Response.json({ number: 10, state: "open" });
    }
    expect(await notify([readme], "fake-token", api)).toBe(0);
    expect(writes).toHaveLength(3);
    expect(writes[1].body).toContain("readme: [Previous image]");
    expect(writes[2]).toEqual({ state: "closed" });
  });

  it("reopens the existing issue, posts once and preserves the existing issue body", async () => {
    const issue = {
      number: 10,
      state: "closed",
      closed_at: "2026-12-01T01:00:00Z",
      title: "Product image archive queue",
      body: "<!-- plvs-product-image-archive -->",
      user: { login: "github-actions[bot]" },
    };
    const comments = [];
    const timeline = [{ event: "closed" }];
    const mutations = [];
    async function api(url, { method, body }) {
      const path = new URL(url).pathname;
      if (method === "GET") {
        if (path.endsWith("/10")) return Response.json(issue);
        if (path.endsWith("/timeline")) return Response.json(timeline);
        return Response.json(path.endsWith("/comments") ? comments : [issue]);
      }
      mutations.push([method, JSON.parse(body)]);
      if (method === "PATCH") Object.assign(issue, JSON.parse(body));
      if (method === "POST") {
        comments.push({ ...JSON.parse(body), user: issue.user });
        timeline.push({ ...comments.at(-1), event: "commented" });
      }
      return Response.json({});
    }
    expect(await notify([record, { ...record, placement: "readme" }], "fake-token", api)).toBe(1);
    expect(await notify([record], "fake-token", api)).toBe(0);
    expect(mutations).toEqual([
      ["POST", { body: expect.stringContaining(JSON.stringify(record)) }],
      ["PATCH", { state: "open" }],
    ]);
    // Simulate the same issue still closed after an interrupted reopen.
    issue.state = "closed";
    expect(await notify([], "fake-token", api)).toBe(0);
    expect(issue.state).toBe("open");
    issue.state = "closed";
    timeline.push({ event: "closed" });
    expect(await notify([record], "fake-token", api)).toBe(0);
    expect(issue.state).toBe("closed");
    const next = {
      ...record,
      placement: "readme",
      sourceCommit: "2".repeat(40),
      pngSha256: hash("next"),
    };
    expect(await notify([next], "fake-token", api)).toBe(1);
    expect(comments.at(-1).body).toContain("/" + sha + "/website/assets/landing-hero.webp)");
    expect(await notify([{ ...record, placement: "readme" }], "fake-token", api)).toBe(0);
    expect(await notify([{ ...next, pngSha256: hash("third") }], "fake-token", api)).toBe(1);
    expect(comments.at(-1).body).toContain("/" + sha + "/website/assets/landing-hero.webp)");
  });
});
