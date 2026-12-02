import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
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
const BASELINE = new Set([
  "98f0911e9b4d42b80422beaa61246ae13739b67c759e3b85b542978e833589b9:dd151960d0f46b4acb856951e0b17e2bd513e9a5d5dfcadfc335ef003d9d0186",
  "2f08117b246a94ba440de0afa4cc4372de00e32b2c60b584cc7dda0ea665a0ea:b4493fd65f8ad7c07b44beb2ab0ecf9e669ca50caf4f26e849fe1be310dbbd46",
]);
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

export async function detectProductImages(request = read) {
  const [marker, readme, readmeHead] = await Promise.all([
    request(new URL("publication.json", WEBSITE_URL), {
      headers: { "Cache-Control": "no-cache" },
    }).then((response) => response.json()),
    request(raw(PRODUCT, "main", "README.md")).then((response) => response.text()),
    request("https://api.github.com/repos/" + SITE + "/commits/main").then((response) =>
      response.json()
    ),
  ]);
  const live = validateWebsiteMarker(marker, PRODUCT);
  if (live.siteRepository !== SITE) throw new Error("Unexpected production website repository.");
  if (!readme.includes(image("main"))) throw new Error("The README hero reference changed.");
  const placements = [
    {
      placement: "website",
      sourceCommit: live.siteSourceSha,
      publicUrl: new URL("assets/landing-hero.webp", WEBSITE_URL).href,
    },
    { placement: "readme", sourceCommit: readmeHead.sha, publicUrl: image("main") },
  ];
  return Promise.all(
    placements.map(async ({ placement, sourceCommit, publicUrl }) => {
      if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw new Error("Invalid site source revision.");
      const [metaResponse, pngResponse, webpResponse, liveResponse] = await Promise.all([
        request(raw(SITE, sourceCommit, "website/assets/raw/landing-hero.json")),
        request(raw(SITE, sourceCommit, "website/assets/raw/landing-hero.png")),
        request(image(sourceCommit)),
        request(publicUrl, { headers: { "Cache-Control": "no-cache" } }),
      ]);
      const [meta, png, webp, distributed] = await Promise.all([
        metaResponse.json(),
        pngResponse.arrayBuffer(),
        webpResponse.arrayBuffer(),
        liveResponse.arrayBuffer(),
      ]);
      const pngSha256 = checksum(Buffer.from(png));
      const webpSha256 = checksum(Buffer.from(webp));
      if (
        pngSha256 !== meta.rawSha256 ||
        webpSha256 !== meta.sha256 ||
        checksum(Buffer.from(distributed)) !== webpSha256
      ) {
        throw new Error(
          "Public image or provenance disagrees with the pinned " + placement + " image."
        );
      }
      const { commit } =
        sourceCommit === readmeHead.sha
          ? readmeHead
          : await request("https://api.github.com/repos/" + SITE + "/commits/" + sourceCommit).then(
              (response) => response.json()
            );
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
const parseRecorded = (comments) =>
  comments.flatMap(({ user, body }) => {
    if (user?.login !== "github-actions[bot]" || typeof body !== "string") return [];
    const match = /^<!-- plvs-hero-pair:(.+) -->$/m.exec(body);
    return match ? [JSON.parse(match[1])] : [];
  });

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
      const batch = await api(url + "&per_page=100&page=" + page);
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
  const recorded = parseRecorded(comments);
  const pending = archiveCandidates(observed, recorded);
  if (!pending.length) return 0;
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
  if (issue.state === "closed") await api(base + "/" + issue.number, "PATCH", { state: "open" });
  for (const item of pending) {
    const last = recorded.findLast((candidate) => candidate.placement === item.placement);
    const previous = last?.sourceCommit ?? PREVIOUS[item.placement];
    const body = [
      marker(item),
      "### New " + item.placement + " hero",
      "[Previous image](" + image(previous) + ") · [New image](" + image(item.sourceCommit) + ")",
      "[Source commit](https://github.com/" + SITE + "/commit/" + item.sourceCommit + ")",
      "Save this record as a JSON file for the Promo importer.",
      ["```json", JSON.stringify(item, null, 2), "```"].join("\n"),
    ].join("\n\n");
    await api(base + "/" + issue.number + "/comments", "POST", { body });
    recorded.push(item);
  }
  return pending.length;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  try {
    if (args.length && (args.length !== 1 || args[0] !== "--notify"))
      throw new Error("Expected --notify or no arguments.");
    if (args.length && !process.env.GH_TOKEN)
      throw new Error("GH_TOKEN is required to update the queue.");
    const observed = await detectProductImages();
    if (args.length)
      console.log("Queued image pairs: " + (await notify(observed, process.env.GH_TOKEN)));
    else console.log(JSON.stringify({ observed, pending: archiveCandidates(observed) }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
