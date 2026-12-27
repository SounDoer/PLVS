#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
identity="${1:-stable}"
verification="${2:-release}"
case "$identity" in
  stable) app_name=PLVS; app_id=com.soundoer.plvs ;;
  preview) app_name="PLVS Preview"; app_id=com.soundoer.plvs.preview ;;
  *) echo "Usage: verify-macos-dmg.sh [stable|preview] [release|routine]" >&2; exit 2 ;;
esac
case "$verification" in
  release|routine) ;;
  *) echo "Usage: verify-macos-dmg.sh [stable|preview] [release|routine]" >&2; exit 2 ;;
esac
dmg_dir="$repo_root/src-tauri/target/release/bundle/dmg"
dmg="$(find "$dmg_dir" -maxdepth 1 -name '*.dmg' -print -quit)"

if [[ -z "${dmg:-}" ]]; then
  echo "DMG not found in $dmg_dir" >&2
  exit 1
fi

mount_point="$(mktemp -d "${TMPDIR:-/tmp}/plvs-dmg-smoke.XXXXXX")"
doctor_output="$(mktemp "${TMPDIR:-/tmp}/plvs-cli-doctor.XXXXXX.json")"
updater_dir="$(mktemp -d "${TMPDIR:-/tmp}/plvs-updater-smoke.XXXXXX")"

cleanup() {
  hdiutil detach "$mount_point" -quiet >/dev/null 2>&1 || true
  rm -rf "$mount_point"
  rm -rf "$updater_dir"
  rm -f "$doctor_output"
}
trap cleanup EXIT

if [[ "$verification" == release ]]; then
  codesign --verify --strict --verbose=2 "$dmg"
  xcrun stapler validate "$dmg"
  spctl --assess --type open --context context:primary-signature --verbose=4 "$dmg"
fi

hdiutil attach "$dmg" -mountpoint "$mount_point" -nobrowse -quiet

app="$mount_point/$app_name.app"
if [[ ! -d "$app" ]]; then
  echo "No $app_name.app bundle found in DMG $dmg" >&2
  exit 1
fi
bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")"
if [[ "$bundle_id" != "$app_id" ]]; then
  echo "Bundle identifier is $bundle_id, expected $app_id" >&2
  exit 1
fi

# Tauri skips the layered icon with only a log line when actool is missing or older than 26.
icon_name="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIconName' "$app/Contents/Info.plist" 2>/dev/null || true)"
icon_file="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIconFile' "$app/Contents/Info.plist" 2>/dev/null || true)"
if [[ -z "$icon_name" || ! -s "$app/Contents/Resources/Assets.car" ]]; then
  echo "App bundle has no layered macOS 26 icon; build with Xcode 26 or later" >&2
  exit 1
fi
if [[ -z "$icon_file" || ! -s "$app/Contents/Resources/$icon_file" ]]; then
  echo "App bundle has no .icns fallback icon" >&2
  exit 1
fi

if [[ "$verification" == release ]]; then
  codesign --verify --deep --strict --verbose=2 "$app"
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose=4 "$app"
fi

main_binary="$app/Contents/MacOS/plvs"
if [[ ! -x "$main_binary" ]]; then
  echo "Missing or non-executable app binary: $main_binary" >&2
  exit 1
fi

cli_binary="$app/Contents/MacOS/plvs-cli"
if [[ ! -x "$cli_binary" ]]; then
  echo "Missing or non-executable CLI binary: $cli_binary" >&2
  exit 1
fi

agent_manifest="$app/Contents/Resources/plvs-agent.json"
if [[ ! -f "$agent_manifest" ]]; then
  echo "Missing agent discovery manifest: $agent_manifest" >&2
  exit 1
fi
if ! grep -q "\"identifier\": \"$app_id\"" "$agent_manifest"; then
  echo "Agent discovery manifest does not name $app_id" >&2
  cat "$agent_manifest" >&2
  exit 1
fi
if ! grep -q '"macos": "Contents/MacOS/plvs-cli"' "$agent_manifest"; then
  echo "Agent discovery manifest does not point to plvs-cli" >&2
  cat "$agent_manifest" >&2
  exit 1
fi
if ! grep -q '"doctor"' "$agent_manifest" || ! grep -q '"--json"' "$agent_manifest"; then
  echo "Agent discovery manifest does not include doctor --json" >&2
  cat "$agent_manifest" >&2
  exit 1
fi

for sidecar in ffmpeg ffprobe; do
  path="$app/Contents/MacOS/$sidecar"
  if [[ ! -x "$path" ]]; then
    echo "Missing or non-executable sidecar: $path" >&2
    exit 1
  fi
done

node "$repo_root/scripts/verify-license-assets.mjs" "$app/Contents/Resources"

unexpected_binaries="$(find "$app/Contents/MacOS" -maxdepth 1 -type f \
  ! -name plvs \
  ! -name plvs-cli \
  ! -name ffmpeg \
  ! -name ffprobe \
  -print)"
if [[ -n "$unexpected_binaries" ]]; then
  echo "App bundle contains unexpected executable(s):" >&2
  echo "$unexpected_binaries" >&2
  exit 1
fi

"$cli_binary" doctor --json >"$doctor_output"
DOCTOR_OUTPUT="$doctor_output" APP_NAME="$app_name" APP_ID="$app_id" node <<'NODE'
const { readFileSync } = require("node:fs");
const doctor = JSON.parse(readFileSync(process.env.DOCTOR_OUTPUT, "utf8"));
const report = doctor["result"]["report"];
if (
  doctor["schemaVersion"] !== 1 ||
  doctor["ok"] !== true ||
  !["ok", "warning"].includes(doctor["result"]["report"]["status"])
) {
  console.error("CLI doctor returned an unexpected v1 envelope:", doctor);
  process.exit(1);
}
if (report["app"]["name"] !== process.env.APP_NAME) {
  console.error(`CLI doctor targets ${report["app"]["name"]}, expected ${process.env.APP_NAME}`);
  process.exit(1);
}
if (!report["paths"]["dataDir"].endsWith(process.env.APP_ID)) {
  console.error(`CLI doctor data directory is not isolated: ${report["paths"]["dataDir"]}`);
  process.exit(1);
}
NODE

if [[ "$identity" == preview || "$verification" == routine ]]; then
  # Preview and routine CI compile updater artifacts out and must not ship an update payload.
  if find "$repo_root/src-tauri/target/release/bundle/macos" -maxdepth 1 -name '*.app.tar.gz*' |
    grep -q .; then
    echo "$identity $verification build produced a macOS updater payload" >&2
    exit 1
  fi
  echo "macOS $identity $verification DMG smoke check passed: $dmg"
  exit 0
fi

updater_tarball="$(find "$repo_root/src-tauri/target/release/bundle/macos" \
  -maxdepth 1 -name '*.app.tar.gz' -print -quit)"
if [[ -z "${updater_tarball:-}" || ! -s "$updater_tarball.sig" ]]; then
  echo "Missing macOS updater payload or Tauri signature" >&2
  exit 1
fi
tar -xzf "$updater_tarball" -C "$updater_dir"
updater_app="$(find "$updater_dir" -maxdepth 1 -name '*.app' -print -quit)"
if [[ -z "${updater_app:-}" ]]; then
  echo "No .app bundle found in updater payload $updater_tarball" >&2
  exit 1
fi
codesign --verify --deep --strict --verbose=2 "$updater_app"
xcrun stapler validate "$updater_app"
spctl --assess --type execute --verbose=4 "$updater_app"

echo "macOS DMG smoke check passed: $dmg"
