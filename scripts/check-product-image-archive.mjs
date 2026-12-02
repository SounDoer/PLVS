import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Lexer } from "marked";
import { WEBSITE_URL } from "./website-location.mjs";
import { validateWebsiteMarker } from "./website-publication.mjs";

const PRODUCT = "SounDoer/PLVS";
const SITE = "SounDoer/PLVS-Website";
const ASSET = "website/assets/landing-hero";
const TITLE = "Product image archive queue";
const ISSUE_MARKER = "<!-- plvs-product-image-archive -->";
const PREVIOUS = {
  website: "ba26b80053552f98162330c136e969c1246adfd1",
  readme: "391d483b23c643f3eee0186e2f918631fcd31f10",
};
// The first Promo batch already contains both pairs.
const BASELINE_PAIR = {
  website:
    "98f0911e9b4d42b80422beaa61246ae13739b67c759e3b85b542978e833589b9:dd151960d0f46b4acb856951e0b17e2bd513e9a5d5dfcadfc335ef003d9d0186",
  readme:
    "2f08117b246a94ba440de0afa4cc4372de00e32b2c60b584cc7dda0ea665a0ea:b4493fd65f8ad7c07b44beb2ab0ecf9e669ca50caf4f26e849fe1be310dbbd46",
};
const BASELINE = new Set(Object.values(BASELINE_PAIR));
const raw = (repo, ref, path) => ["https://raw.githubusercontent.com", repo, ref, path].join("/");
const image = (ref) => raw(SITE, ref, ASSET + ".webp");
const checksum = (bytes) => createHash("sha256").update(bytes).digest("hex");
const key = ({ pngSha256, webpSha256 }) => pngSha256 + ":" + webpSha256;

async function read(url, options) {
  const target = new URL(url);
  const headers = new Headers(options?.headers);
  const isGitHubApi = target.origin === "https://api.github.com";
  if (isGitHubApi && process.env.GH_TOKEN && !headers.has("Authorization")) {
    headers.set("Authorization", "Bearer " + process.env.GH_TOKEN);
  }
  const result = await fetch(target, {
    signal: AbortSignal.timeout(15000),
    ...options,
    headers,
  });
  if (isGitHubApi && [403, 429].includes(result.status) && !headers.has("Authorization")) {
    return new Response(
      execFileSync("gh", ["api", "--hostname", "github.com", target.pathname], {
        timeout: 15000,
      })
    );
  }
  if (!result.ok) throw new Error("HTTP " + result.status + " for " + url);
  return result;
}

export async function detectProductImages(request = read, retryDelays = [], expectedMarker = null) {
  async function source(placement, expected = expectedMarker) {
    if (placement === "website") {
      const markerUrl = new URL("publication.json", WEBSITE_URL);
      markerUrl.searchParams.set("verify", String(Date.now()));
      const marker = await request(markerUrl, {
        headers: { "Cache-Control": "no-cache" },
      }).then((response) => response.json());
      const live = validateWebsiteMarker(marker, PRODUCT);
      if (expected && !isDeepStrictEqual(live, validateWebsiteMarker(expected, PRODUCT)))
        throw new Error("Live marker differs from the verified deployment.");
      if (live.siteRepository !== SITE)
        throw new Error("Unexpected production website repository.");
      return {
        marker: live,
        sourceCommit: live.siteSourceSha,
        publicUrl: new URL("assets/landing-hero.webp", WEBSITE_URL).href,
      };
    }
    const [productHead, head] = await Promise.all(
      [PRODUCT, SITE].map((repo) =>
        request("https://api.github.com/repos/" + repo + "/commits/main", {
          headers: { "Cache-Control": "no-cache" },
        }).then((response) => response.json())
      )
    );
    if (!/^[a-f0-9]{40}$/.test(productHead.sha)) throw new Error("Invalid README source revision.");
    const readme = await request(raw(PRODUCT, productHead.sha, "README.md")).then((response) =>
      response.text()
    );
    // The supported README hero is the standalone centred image in its introduction.
    let hero;
    for (const token of Lexer.lex(readme)) {
      if (token.type === "heading" && token.depth === 2) break;
      if (token.type === "html") {
        hero = /^<p align="center">\s*<img src="([^"]+)"[^>]*\/>\s*<\/p>$/.exec(token.raw.trim());
        if (hero) break;
      }
    }
    if (hero?.[1] !== image("main")) throw new Error("The README hero reference changed.");
    return { sourceCommit: head.sha, publicUrl: image("main"), head };
  }
  const placements = ["website", "readme"];
  const results = await Promise.allSettled(
    placements.map(async (placement) => {
      const { sourceCommit, publicUrl, head, marker } = await source(placement);
      if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw new Error("Invalid site source revision.");
      const [metaResponse, pngResponse, webpResponse] = await Promise.all([
        request(raw(SITE, sourceCommit, "website/assets/raw/landing-hero.json")),
        request(raw(SITE, sourceCommit, "website/assets/raw/landing-hero.png")),
        request(image(sourceCommit)),
      ]);
      const [meta, png, webp] = await Promise.all([
        metaResponse.json(),
        pngResponse.arrayBuffer(),
        webpResponse.arrayBuffer(),
      ]);
      const pngSha256 = checksum(Buffer.from(png));
      const webpSha256 = checksum(Buffer.from(webp));
      if (pngSha256 !== meta.rawSha256 || webpSha256 !== meta.sha256)
        throw new Error("Invalid pinned provenance for " + placement + ".");
      for (let attempt = 0; ; attempt++) {
        try {
          const response = await request(publicUrl, { headers: { "Cache-Control": "no-cache" } });
          if (checksum(Buffer.from(await response.arrayBuffer())) === webpSha256) break;
          throw new Error("Public image disagrees with the pinned " + placement + " image.");
        } catch (error) {
          if (attempt === retryDelays.length) throw error;
          await delay(retryDelays[attempt]);
        }
      }
      // Bracket the public byte read with the triggering deployment identity.
      // Distinct raw PNGs can produce the same public WebP.
      const confirmed = await source(placement, marker);
      if (confirmed.sourceCommit !== sourceCommit)
        throw new Error("The " + placement + " source changed during verification.");
      const { commit } =
        head ??
        (await request("https://api.github.com/repos/" + SITE + "/commits/" + sourceCommit).then(
          (response) => response.json()
        ));
      const sourceDate = new Date(commit.author.date).toLocaleDateString("sv-SE", {
        timeZone: "Asia/Shanghai",
      });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(sourceDate)) throw new Error("Invalid source commit date.");
      const scene =
        meta.fixture === "7.1.4"
          ? "measured-7-1-4"
          : meta.fixture === "stereo"
            ? "measured-stereo"
            : "workspace";
      return { placement, scene, sourceCommit, sourceDate, pngSha256, webpSha256 };
    })
  );
  const observed = [],
    errors = [];
  for (const [i, result] of results.entries()) {
    if (result.status === "fulfilled") observed.push(result.value);
    else errors.push(placements[i] + ": " + result.reason.message);
  }
  return { observed, errors };
}

export function archiveCandidates(observed, recorded = []) {
  const known = new Set([...BASELINE, ...recorded.map(key)]);
  const pending = [];
  for (const candidate of observed) {
    if (known.has(key(candidate))) continue;
    known.add(key(candidate));
    pending.push(candidate);
  }
  return pending;
}

const marker = (candidate) => "<!-- plvs-hero-pair:" + JSON.stringify(candidate) + " -->";
const placementMarker = (items) => "<!-- plvs-hero-placements:" + JSON.stringify(items) + " -->";
function queueHistory(comments) {
  const recorded = [];
  const latest = new Map();
  for (const { user, body } of comments) {
    if (user?.login !== "github-actions[bot]" || typeof body !== "string") continue;
    const pair = /^<!-- plvs-hero-pair:(.+) -->$/m.exec(body);
    if (pair) {
      const item = JSON.parse(pair[1]);
      recorded.push(item);
      latest.set(item.placement, item);
    }
    const placements = /^<!-- plvs-hero-placements:(.+) -->$/m.exec(body);
    if (placements) for (const item of JSON.parse(placements[1])) latest.set(item.placement, item);
  }
  return { recorded, latest };
}

export async function notify(observed, token, request = read) {
  const base = "https://api.github.com/repos/" + PRODUCT + "/issues";
  const headers = {
    Authorization: "Bearer " + token,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
  };
  async function api(url, method = "GET", body) {
    return request(url, { headers, method, body: body && JSON.stringify(body) }).then((response) =>
      response.json()
    );
  }
  async function* pages(url) {
    for (let page = 1; ; page++) {
      const batch = await api(url + (url.includes("?") ? "&" : "?") + "per_page=100&page=" + page);
      yield* batch;
      if (batch.length < 100) break;
    }
  }
  let issue;
  for await (const entry of pages(base + "?state=all")) {
    if (
      entry.title === TITLE &&
      entry.user?.login === "github-actions[bot]" &&
      entry.body?.includes(ISSUE_MARKER)
    ) {
      issue = entry;
      break;
    }
  }
  const comments = [];
  if (issue) {
    for await (const comment of pages(base + "/" + issue.number + "/comments?sort=created"))
      comments.push(comment);
  }
  const { recorded, latest } = queueHistory(comments);
  const pending = archiveCandidates(observed, recorded);
  // Placement history also advances when a previously queued pair is reused or restored.
  const changes = observed.filter((item) => {
    const prior = latest.get(item.placement);
    return (prior ? key(prior) : BASELINE_PAIR[item.placement]) !== key(item);
  });
  function placementUpdate(items) {
    const comparisons = items.map((item) => {
      const previous = latest.get(item.placement)?.sourceCommit ?? PREVIOUS[item.placement];
      return (
        item.placement +
        ": [Previous image](" +
        image(previous) +
        ") · [New image](" +
        image(item.sourceCommit) +
        ")"
      );
    });
    return [placementMarker(items), ...comparisons].join("\n\n");
  }
  if (!issue && !changes.length && !pending.length) return 0;
  issue ??= await api(base, "POST", {
    title: TITLE,
    assignees: ["SounDoer"],
    body: [
      ISSUE_MARKER,
      "New public hero images appear in this queue.",
      "Import each accepted pair in PLVS-Promo and record the submitted Perforce changelist here. Record the reason for any skipped pair. Close the issue when the queue is clear.",
      "Select reusable feature images manually during the same review. A new hero reopens this issue.",
    ].join("\n\n"),
  });
  const issueUrl = base + "/" + issue.number;
  async function reopenForRecordedWork() {
    // The timeline orders closes and comments even within the same second.
    // A maintainer may have closed the queue while this run was verifying images.
    let unhandled = false;
    for await (const entry of pages(issueUrl + "/timeline")) {
      if (entry.event === "closed") unhandled = false;
      if (
        entry.event === "commented" &&
        entry.user?.login === "github-actions[bot]" &&
        /^<!-- plvs-hero-pair:/m.test(entry.body)
      )
        unhandled = true;
    }
    if (unhandled) await api(issueUrl, "PATCH", { state: "open" });
  }
  if (!pending.length) {
    if (recorded.length && (await api(issueUrl)).state === "closed") await reopenForRecordedWork();
    if (changes.length)
      await api(base + "/" + issue.number + "/comments", "POST", {
        body:
          placementUpdate(changes) + "\nVerified placement update. No new image pair to archive.",
      });
    if (!recorded.length && issue.state !== "closed")
      await api(base + "/" + issue.number, "PATCH", { state: "closed" });
    return 0;
  }
  for (const item of pending) {
    const transitions = changes.filter(
      (change) =>
        key(change) === key(item) ||
        (item === pending.at(-1) && !pending.some((candidate) => key(candidate) === key(change)))
    );
    const body = [
      marker(item),
      placementUpdate(transitions),
      "### New " + item.placement + " hero",
      "[Source commit](https://github.com/" + SITE + "/commit/" + item.sourceCommit + ")",
      "Save this record as a JSON file for the Promo importer.",
      ["```json", JSON.stringify(item, null, 2), "```"].join("\n"),
    ].join("\n\n");
    await api(base + "/" + issue.number + "/comments", "POST", { body });
  }
  if ((await api(issueUrl)).state === "closed") await reopenForRecordedWork();
  return pending.length;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  try {
    if (args.length && (args.length !== 1 || args[0] !== "--notify"))
      throw new Error("Expected --notify or no arguments.");
    if (args.length && !process.env.GH_TOKEN)
      throw new Error("GH_TOKEN is required to update the queue.");
    const expectedMarker = process.env.PLVS_HERO_MARKER
      ? validateWebsiteMarker(
          JSON.parse(await readFile(process.env.PLVS_HERO_MARKER, "utf8")),
          PRODUCT
        )
      : null;
    if (expectedMarker && expectedMarker.siteRepository !== SITE)
      throw new Error("The deployment artifact must identify the production website revision.");
    const { observed, errors } = await detectProductImages(
      read,
      args.length ? [15000, 60000, 240000] : [],
      expectedMarker
    );
    if (args.length)
      console.log("Queued image pairs: " + (await notify(observed, process.env.GH_TOKEN)));
    else console.log(JSON.stringify({ observed, pending: archiveCandidates(observed) }, null, 2));
    if (errors.length) throw new Error(errors.join("\n"));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
