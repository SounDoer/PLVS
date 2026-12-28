#!/usr/bin/env node
/**
 * Extract CHANGELOG sections for a semver tag (e.g. v0.0.11 -> ## [0.0.11]) to a file for GitHub Releases.
 * Modes:
 *   (default)               the tag's section body + install instructions (GitHub Release page)
 *   --changelog-only        the tag's section body only, no header (legacy single-version updater notes)
 *   --changelog-cumulative  the tag's section plus up to 19 older ones, headers kept, no install block.
 *                           Lets the updater client show every version an upgrade spans, sliced by the
 *                           installed version. Capped at MAX_CUMULATIVE_SECTIONS to bound manifest size.
 * Usage: node scripts/changelog-release-body.mjs <tag> <outfile.md> [--changelog-only|--changelog-cumulative]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { updaterGuideUrl } from "../src/lib/updaterGuideUrl.js";
import { releaseAssetNames } from "./release-assets.mjs";
import { unwrapReleaseListProse } from "./release-markdown.mjs";

const MAX_CUMULATIVE_SECTIONS = 20;

function updaterNotes(markdown) {
  return markdown.replace(/(?<=\]\()https:\/\/[^\s)]+(?=\))/g, updaterGuideUrl);
}

const tagArg = process.argv[2] ?? "";
const outFile = process.argv[3] ?? "";
const mode = process.argv[4] ?? "";
const changelogOnly = mode === "--changelog-only";
const cumulative = mode === "--changelog-cumulative";
const semver = tagArg.replace(/^v/i, "").trim();
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const changelogPath = join(root, "CHANGELOG.md");

if (!semver || !outFile || (mode && !changelogOnly && !cumulative)) {
  console.error(
    "Usage: node scripts/changelog-release-body.mjs <tag> <outfile.md> [--changelog-only|--changelog-cumulative]"
  );
  process.exit(1);
}

const changelog = readFileSync(changelogPath, "utf8");
const headerNeedle = `## [${semver}]`;
const idx = changelog.indexOf(headerNeedle);

if (cumulative) {
  if (idx === -1) {
    console.error(`Missing CHANGELOG.md section: ## [${semver}]`);
    process.exit(1);
  }
  const from = changelog.slice(idx);
  const sectionOffsets = [];
  const sectionRe = /^## \[[^\]]+\]/gm;
  let match;
  while ((match = sectionRe.exec(from))) sectionOffsets.push(match.index);
  const cumulativeBody =
    sectionOffsets.length > MAX_CUMULATIVE_SECTIONS
      ? from.slice(0, sectionOffsets[MAX_CUMULATIVE_SECTIONS]).trim()
      : from.trim();
  writeFileSync(outFile, `${updaterNotes(cumulativeBody)}\n`, "utf8");
  process.exit(0);
}

let body;
if (idx === -1) {
  if (changelogOnly) {
    console.error(`Missing CHANGELOG.md section: ## [${semver}]`);
    process.exit(1);
  }

  body = [
    `## PLVS v${semver}`,
    "",
    `See [CHANGELOG.md](https://github.com/SounDoer/PLVS/blob/main/CHANGELOG.md) on \`main\` for the full history.`,
    "",
    "_No dedicated section found for this tag in CHANGELOG.md — add \`## [${semver}]\` before tagging._",
  ].join("\n");
} else {
  const lineEnd = changelog.indexOf("\n", idx);
  const afterHeader =
    lineEnd === -1 ? changelog.slice(idx + headerNeedle.length) : changelog.slice(lineEnd + 1);
  const nextIdx = afterHeader.search(/\n## \[/);
  body = (nextIdx === -1 ? afterHeader : afterHeader.slice(0, nextIdx)).trim();
}

// Installation notes appended to every GitHub Release (Chinese and English), with the version filled in.
const assets = releaseAssetNames(semver);
const installSection = [
  "",
  "---",
  "",
  "## 安装",
  "",
  "### Windows",
  `- **安装版**：下载 \`${assets.windowsInstaller}\`，双击运行。`,
  `- **便携版**：下载 \`${assets.windowsPortable}\`，解压后运行 \`plvs.exe\`；请将解压出的所有文件保留在同一目录。`,
  "- 首次运行时 SmartScreen 可能拦截（未代码签名），点击「更多信息」→「仍要运行」。",
  "",
  "### macOS (Apple Silicon)",
  `- 下载 \`${assets.macosDmg}\`，打开后将 PLVS 拖到「应用程序」。`,
  "- macOS 版本使用 Developer ID 签名并经 Apple 公证，可通过 Gatekeeper 正常验证。",
  "",
  "### Linux (Ubuntu 24.04 x86_64)",
  `- 下载 \`${assets.linuxDeb}\`，运行 \`sudo apt install ./${assets.linuxDeb}\`。`,
  "- 安装了更新组件的 Linux 稳定版可在 PLVS 内下载签名更新，并通过系统授权提示安装；也可手动安装新的 `.deb`。",
  "",
  "---",
  "",
  "## Installation",
  "",
  "### Windows",
  `- **Installer**: Download \`${assets.windowsInstaller}\` and double-click to run.`,
  `- **Portable**: Download \`${assets.windowsPortable}\`, extract it, then run \`plvs.exe\`; keep all extracted files together.`,
  '- SmartScreen may warn on first launch (unsigned build). Click "More info" → "Run anyway".',
  "",
  "### macOS (Apple Silicon)",
  `- Download \`${assets.macosDmg}\`, open it and drag PLVS to Applications.`,
  "- The macOS build is Developer ID signed and Apple-notarized for normal Gatekeeper verification.",
  "",
  "### Linux (Ubuntu 24.04 x86_64)",
  `- Download \`${assets.linuxDeb}\` and run \`sudo apt install ./${assets.linuxDeb}\`.`,
  "- Stable Linux builds with the update component can download signed updates in PLVS and install them through the system authorization prompt; manual `.deb` installation remains available.",
  "",
].join("\n");

const output = changelogOnly
  ? `${updaterNotes(body)}\n`
  : `${unwrapReleaseListProse(body)}\n${installSection}\n`;
writeFileSync(outFile, output, "utf8");
