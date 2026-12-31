import process from "node:process";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { beginCheck, finishCheck } from "./pre-push.mjs";

const frontendFiles = new Set([
  ".nvmrc",
  ".prettierrc",
  "components.json",
  "eslint-plugin-plvs-adr-theme.js",
  "eslint.config.js",
  "scripts/eslint-desktop-controls.mjs",
  "scripts/check-web-display.mjs",
  "index.html",
  "web-display.html",
  "jsconfig.json",
  "sharesets-preview.html",
  "vite.config.js",
  "vite.web-display.config.js",
  "vitest.setup.js",
]);
// npm supplies both build toolchains. The frontend imports the same manifest that
// cli_manifest.rs embeds in every packaged CLI.
const sharedBuildInputs = new Set([
  "package.json",
  "package-lock.json",
  "src/agentControl/commandManifest.json",
]);
// The Dock check needs AppKit even when only its test or runner changes.
const nativeFiles = new Set([
  "rust-toolchain.toml",
  "scripts/macosDockPolicy.test.js",
  "scripts/macos/check-dock-policy.mjs",
]);
const classifierFiles = new Set(["scripts/check-changes.mjs", "scripts/check-changes.test.js"]);
const sharedPackageFiles = new Set([
  ...sharedBuildInputs,
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
  "src-tauri/build.rs",
  "src-tauri/plvs-agent.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/tauri.cli-sidecar.conf.json",
  "src-tauri/tauri.no-updater.conf.json",
  "scripts/build-plvs-cli.mjs",
  "scripts/fetch-ffmpeg-sidecar.mjs",
  "scripts/verify-license-assets.mjs",
]);
const sharedPackageSourcePattern = /^src-tauri\/src\/(?:doctor|cli_[^/]+|sidecar)\.rs$/;
const windowsPackageFiles = new Set([
  "src-tauri/tauri.windows.conf.json",
  "scripts/verify-windows-installer.ps1",
]);
const macosPackageFiles = new Set([
  "src-tauri/tauri.macos.conf.json",
  "scripts/verify-macos-dmg.sh",
]);
const linuxPackageFiles = new Set([
  "scripts/build-linux-deb.mjs",
  "scripts/generate-sidecar-fixtures.mjs",
  "scripts/verify-linux-deb-clean.sh",
  "scripts/verify-linux-deb.sh",
  "scripts/verify-linux-desktop.py",
]);
// These are the application version fields written by bump-version.mjs.
const versionedJsonFiles = new Set([
  "package.json",
  "package-lock.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/plvs-agent.json",
  "src-tauri/plvs-preview-agent.json",
]);
const versionedTextFiles = new Map([
  ["src-tauri/Cargo.toml", /^(\[workspace\.package\]\nversion = )"\d+\.\d+\.\d+"$/m],
  [
    "src-tauri/Cargo.lock",
    /^(\[\[package\]\]\nname = "(?:plvs|plvs-cli|plvs-firmware-verifier|plvs-update-installer)"\nversion = )"\d+\.\d+\.\d+"$(?!\nsource = )/gm,
  ],
  ...["agent-discovery", "installer-hooks", "preview-installer-hooks"].map((file) => [
    "src-tauri/nsis/" + file + ".nsh",
    /^(!define PLVS_AGENT_VERSION )"\d+\.\d+\.\d+"$/m,
  ]),
]);

function withoutAppVersion(file, contents) {
  if (!versionedJsonFiles.has(file)) {
    return contents.replace(versionedTextFiles.get(file), '$1"<version>"');
  }
  const json = JSON.parse(contents);
  if (typeof json?.version !== "string" || !/^\d+\.\d+\.\d+$/.test(json.version)) return undefined;
  if (file === "package-lock.json") {
    if (json.packages?.[""]?.version !== json.version) return undefined;
    delete json.packages[""].version;
  }
  delete json.version;
  return JSON.stringify(json);
}

// Only public release data is independent of the desktop build. The firmware
// key is compiled into PLVS, and unfamiliar files must keep the full fallback.
const noticePath =
  /^firmware\/notices\/(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}\/guition-(?:jc1060p470c|jc8012p4a1c)-i-w-y-lcd2\.txt$/;

const contractRoots = [
  ".agents/",
  ".claude/",
  ".codex/",
  ".github/",
  ".superpowers/",
  "assets/",
  "docs/",
  "fixtures/",
  "licenses/",
  "scripts/",
  "sharesets/",
  "website/", // Historical paths and the README image compatibility URL.
];
const contractFiles = new Set([
  ".editorconfig",
  ".gitattributes",
  ".gitignore",
  "AGENTS.md",
  "CHANGELOG.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
  "firmware/README.md",
  "LICENSE",
  "README.md",
  "THIRD-PARTY-NOTICES.md",
]);

function laneForPath(path) {
  if (path === "firmware/catalog.json" || noticePath.test(path))
    return { frontend: false, native: false, known: true };
  if (
    path === ".github/workflows/ci.yml" ||
    classifierFiles.has(path) ||
    sharedBuildInputs.has(path)
  )
    return { frontend: true, native: true, known: true };
  if (
    path.startsWith("src-tauri/") ||
    path.startsWith("scripts/metering/") ||
    ["scripts/verify-metering.mjs", "scripts/metering-acceptance.mjs"].includes(path) ||
    nativeFiles.has(path)
  ) {
    return { frontend: false, native: true, known: true };
  }
  if (path.startsWith("shared/")) return { frontend: true, native: true, known: true };
  if (path.startsWith("src/") || path.startsWith("public/") || frontendFiles.has(path)) {
    return { frontend: true, native: false, known: true };
  }
  if (contractFiles.has(path) || contractRoots.some((root) => path.startsWith(root))) {
    return { frontend: false, native: false, known: true };
  }
  return { frontend: true, native: true, known: false };
}

function packageLanesForPath(path) {
  const all =
    classifierFiles.has(path) ||
    path === ".github/workflows/package-check.yml" ||
    sharedPackageFiles.has(path) ||
    sharedPackageSourcePattern.test(path);
  return {
    package_windows: all || windowsPackageFiles.has(path) || path.startsWith("src-tauri/nsis/"),
    package_macos: all || macosPackageFiles.has(path),
    package_linux:
      all ||
      linuxPackageFiles.has(path) ||
      path.startsWith("src-tauri/linux-update-installer/") ||
      /^src-tauri\/tauri\.linux-[^/]+\.conf\.json$/.test(path),
  };
}

const fullLanes = {
  firmware: true,
  contracts: true,
  frontend: true,
  native: true,
  package_windows: true,
  package_macos: true,
  package_linux: true,
};

export function classifyPaths(paths, { versionOnlyFiles = new Set() } = {}) {
  const files = [...new Set(paths)].sort();
  let frontend = false;
  let native = false;
  let packageWindows = false;
  let packageMacos = false;
  let packageLinux = false;
  const unknown = [];
  for (const file of files) {
    const lane = laneForPath(file);
    frontend ||= lane.frontend;
    native ||= lane.native;
    if (!lane.known) unknown.push(file);
    if (versionOnlyFiles.has(file)) continue;
    const packages = packageLanesForPath(file);
    packageWindows ||= packages.package_windows;
    packageMacos ||= packages.package_macos;
    packageLinux ||= packages.package_linux;
  }
  if (!files.length) {
    return { scope: "native", files, unknown, lanes: { ...fullLanes } };
  }
  if (unknown.length) {
    packageWindows = true;
    packageMacos = true;
    packageLinux = true;
  }
  return {
    scope: native ? "native" : frontend ? "frontend" : "contracts",
    files,
    unknown,
    lanes: {
      contracts: true,
      firmware: files.some(
        (file) =>
          (file.startsWith("firmware/") && file !== "firmware/README.md") ||
          classifierFiles.has(file) ||
          file === ".github/workflows/ci.yml" ||
          file === "package.json" ||
          file.startsWith("src-tauri/firmware-verifier/")
      ),
      frontend,
      native,
      package_windows: packageWindows,
      package_macos: packageMacos,
      package_linux: packageLinux,
    },
  };
}

export function inspectChanges({ base, head = "HEAD", working = true, cwd = process.cwd() }) {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      maxBuffer: 64 * 1024 * 1024,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  let range = {};
  try {
    const headSha = git("rev-parse", "--verify", `${head}^{commit}`).trim();
    const baseSha = git("rev-parse", "--verify", base + "^{commit}").trim();
    git("merge-base", "--is-ancestor", baseSha, headSha);
    range = { head: headSha, base: baseSha };
    const files = new Set();
    const packageInputsChanged = new Set();
    const recordChanges = (...args) => {
      const fields = git(...args, "--raw", "--no-abbrev", "--no-renames", "-z").split("\0");
      for (let i = 0; i < fields.length - 1; i += 2) {
        const [mode, newMode, before, after, status] = fields[i].slice(1).split(" ");
        const file = fields[i + 1];
        files.add(file);
        // Any substantive edit anywhere in the range keeps the package checks selected.
        if (packageInputsChanged.has(file)) continue;
        if (
          status === "M" &&
          mode === "100644" &&
          newMode === mode &&
          (versionedJsonFiles.has(file) || versionedTextFiles.has(file))
        ) {
          try {
            const original = withoutAppVersion(file, git("cat-file", "blob", before));
            const changed = /^0+$/.test(after)
              ? readFileSync(resolve(cwd, file), "utf8")
              : git("cat-file", "blob", after);
            if (original !== undefined && original === withoutAppVersion(file, changed)) continue;
          } catch {
            // Treat unreadable or malformed content as a substantive change.
          }
        }
        packageInputsChanged.add(file);
      }
    };
    recordChanges("diff", baseSha, headSha);
    // Include every pending commit, including changes subsequently reverted within the push.
    for (const commit of git("rev-list", baseSha + ".." + headSha)
      .trim()
      .split(/\s+/)
      .filter(Boolean)) {
      recordChanges("diff-tree", "--root", "-m", "-r", "--no-commit-id", commit);
    }
    if (working) {
      // Index and worktree must be checked separately: unstaged edits can undo a staged change.
      recordChanges("diff", "--cached", "HEAD");
      recordChanges("diff");
      for (const file of git("ls-files", "--others", "--exclude-standard", "-z").split("\0")) {
        if (!file) continue;
        files.add(file);
        packageInputsChanged.add(file);
      }
    }
    return {
      ...classifyPaths(files, { versionOnlyFiles: files.difference(packageInputsChanged) }),
      base: baseSha,
      head: headSha,
    };
  } catch (error) {
    return {
      scope: "native",
      files: [],
      unknown: [],
      lanes: { ...fullLanes },
      ...range,
      reason: `Cannot establish change range: ${error.message}`,
    };
  }
}

function main(args) {
  let base;
  let head = "HEAD";
  let working = true;
  let run = false;
  let full = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--base") base = args[++i];
    else if (args[i] === "--head") head = args[++i];
    else if (args[i] === "--committed-only") working = false;
    else if (args[i] === "--full") full = true;
    else if (args[i] === "--run") run = true;
    else throw new Error(`Unknown argument: ${args[i]}`);
  }
  // A custom comparison must never authorize a push of a wider range.
  const before =
    run && working && base === undefined && head === "HEAD" ? beginCheck(process.cwd()) : null;
  let result;
  let destination = "refs/heads/main";
  let remoteTip;
  if (!base) {
    try {
      execFileSync("git", ["fetch", "origin", "main"], { stdio: "pipe" });
      base = "origin/main";
      const git = (...args) =>
        execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim();
      const branch = git("branch", "--show-current");
      if (/^(hotfix|rehearsal)\//.test(branch)) {
        full = true;
        destination = "refs/heads/" + branch;
        const remote = git("ls-remote", "--heads", "origin", destination);
        remoteTip = remote ? remote.split(/\s/)[0] : "0".repeat(40);
        if (remote) git("fetch", "origin", branch);
        base = remote ? remoteTip : git("merge-base", "origin/main", "HEAD");
      }
    } catch {
      result = {
        scope: "native",
        lanes: { ...fullLanes },
        reason: "Cannot refresh the comparison branch; using the full gate.",
      };
    }
  }
  result ??= inspectChanges({ base, head, working });
  // A removed version directory leaves no files for the notice-pair test.
  // Compare endpoints so a later push can repair an earlier failed deletion.
  if (result.base && result.lanes.firmware) {
    // Read trees directly, including when a diff failure selected the full gate.
    const notices = (revision) =>
      new Set(
        execFileSync("git", ["ls-tree", "-rz", revision, "--", "firmware/notices/"], {
          encoding: "utf8",
        })
          .split("\0")
          .filter((entry) => entry.startsWith("100")) // Regular files only, never symlinks.
          .map((entry) => entry.slice(entry.indexOf("\t") + 1))
          .filter((path) => noticePath.test(path))
      );
    const removed = notices(result.base).difference(notices(result.head));
    if (removed.size)
      throw new Error("Retain published firmware notices: " + [...removed].join(", "));
  }
  if (full && !working) result = { ...result, scope: "native", lanes: { ...fullLanes } };
  console.log(JSON.stringify(result, null, 2));
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `scope=${result.scope}\n`);
    for (const lane of [
      "contracts",
      "firmware",
      "frontend",
      "native",
      "package_windows",
      "package_macos",
      "package_linux",
    ]) {
      appendFileSync(process.env.GITHUB_OUTPUT, `${lane}=${result.lanes?.[lane] === true}\n`);
    }
  }
  if (run) {
    const command = full
      ? "check"
      : result.scope === "contracts"
        ? "check:contracts"
        : result.scope === "frontend"
          ? "check:frontend"
          : "check";
    // Only fixed script names enter cmd.exe; no revision or path is interpolated into a shell.
    const commands = result.lanes.firmware ? ["check:firmware", command] : [command];
    for (const script of commands) {
      const child =
        process.platform === "win32"
          ? spawnSync("cmd.exe", ["/d", "/s", "/c", `npm run ${script}`], { stdio: "inherit" })
          : spawnSync("npm", ["run", script], { stdio: "inherit" });
      if (child.error) throw child.error;
      process.exitCode = child.status ?? 1;
      if (process.exitCode !== 0) break;
    }
    if (before && process.exitCode === 0) {
      if (result.head && result.head !== before.head)
        throw new Error("Checkout changed before classification.");
      if (result.base) finishCheck(process.cwd(), before, remoteTip ?? result.base, destination);
      else
        console.warn(
          "Full validation completed without a push receipt. Refresh origin/main and rerun npm run check:changes before pushing."
        );
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  main(process.argv.slice(2));
