#!/usr/bin/env node
/**
 * Bump version across package.json, src-tauri/Cargo.toml, src-tauri/tauri.conf.json.
 * Usage: node scripts/bump-version.mjs <new-version>
 * Example: node scripts/bump-version.mjs 0.1.2
 */
import process from "node:process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const newVersion = process.argv[2]?.trim();
if (!newVersion || !/^\d+\.\d+\.\d+$/.test(newVersion)) {
  console.error("Usage: node scripts/bump-version.mjs <major.minor.patch>");
  console.error("Example: node scripts/bump-version.mjs 0.1.2");
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// package.json
const pkgPath = join(root, "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
const oldVersion = pkg.version;
pkg.version = newVersion;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
console.log(`package.json:          ${oldVersion} → ${newVersion}`);

// src-tauri/tauri.conf.json
const tauriConfPath = join(root, "src-tauri", "tauri.conf.json");
const tauriConf = JSON.parse(readFileSync(tauriConfPath, "utf8"));
tauriConf.version = newVersion;
writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + "\n", "utf8");
console.log(`tauri.conf.json:       ${oldVersion} → ${newVersion}`);

// src-tauri/Cargo.toml — replace only the shared [workspace.package] version line
const cargoPath = join(root, "src-tauri", "Cargo.toml");
const cargo = readFileSync(cargoPath, "utf8");
const pkgIdx = cargo.indexOf("[workspace.package]");
if (pkgIdx === -1) {
  console.error("Cargo.toml: [workspace.package] section not found");
  process.exit(1);
}
const before = cargo.slice(0, pkgIdx);
const after = cargo.slice(pkgIdx);
const nextSection = after.search(/\n\[(?!workspace\.package)/);
const block = nextSection === -1 ? after : after.slice(0, nextSection);
const rest = nextSection === -1 ? "" : after.slice(nextSection);
const updatedBlock = block.replace(/^(\s*version\s*=\s*)"[^"]+"/m, `$1"${newVersion}"`);
writeFileSync(cargoPath, before + updatedBlock + rest, "utf8");
console.log(`Cargo.toml:            ${oldVersion} → ${newVersion}`);

// Update Cargo.lock
try {
  execSync("cargo update --manifest-path src-tauri/Cargo.toml --workspace", {
    cwd: root,
    stdio: "pipe",
  });
  console.log("Cargo.lock:            updated");
} catch {
  console.warn("Cargo.lock:            skipped (cargo not available)");
}

// Regenerate the agent discovery manifest / NSIS hooks — they embed the version
// string and are committed to git, so they'd otherwise go stale until the next
// `npm run build` (too late: `npm test` asserts their content before `build` runs).
execSync("npm run agent:generate", { cwd: root, stdio: "inherit" });

// package-lock.json — sync root version mirrors (top-level + packages[""])
const lockPath = join(root, "package-lock.json");
try {
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  let lockChanged = false;
  if (typeof lock.version === "string" && lock.version !== newVersion) {
    lock.version = newVersion;
    lockChanged = true;
  }
  if (lock.packages?.[""]?.version !== newVersion) {
    lock.packages[""].version = newVersion;
    lockChanged = true;
  }
  if (lockChanged) {
    writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\n", "utf8");
    console.log(`package-lock.json:      ${oldVersion} → ${newVersion}`);
  }
} catch {
  console.warn("package-lock.json:      skipped (not found or unreadable)");
}

// The inventory contains the application package version and fingerprints both
// lockfiles, so a version bump must refresh it before the release gate runs.
execSync("node scripts/generate-license-inventory.mjs --write", {
  cwd: root,
  stdio: "inherit",
});

// Verify
try {
  execSync("node scripts/verify-versions.mjs", { cwd: root, stdio: "inherit" });
} catch {
  process.exit(1);
}

console.log("");
console.log("Next steps:");
console.log(`  1. Update CHANGELOG.md and reconcile the public documents`);
console.log(`  2. git add -A && git commit -m "chore(release): bump version to ${newVersion}"`);
console.log(`  3. npm run release:preflight`);
console.log(`  4. git push origin HEAD from the selected release branch and wait for exact-SHA CI`);
console.log(
  `  5. Dispatch release.yml with version ${newVersion} and the full commit SHA using the matching release:dispatch mode`
);
console.log("     Do not create or push the release tag manually; the workflow owns it.");
