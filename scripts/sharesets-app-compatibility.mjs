import process from "node:process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
// Workspace panel orientation first appeared after the Sharesets launch release. Keep the
// requirement tied to the saved controls instead of a Listing ID or an unassigned app version.
function presetUsesPanelOrientation(pack) {
  return (pack?.items?.[0]?.workspace?.panels ?? []).some(
    (panel) => panel.controls?.orientation !== undefined
  );
}

// PLVS writes it only when off, but any explicit value is unknown to earlier releases.
function presetUsesDockAboveFullScreen(pack) {
  return pack?.items?.[0]?.dock?.aboveFullScreen !== undefined;
}

// Written only when the Dock is not opaque; any explicit value is unknown to earlier releases.
function presetUsesDockSurfaceOpacity(pack) {
  return pack?.items?.[0]?.dock?.surfaceOpacityPercent !== undefined;
}

export const SHARESETS_MINIMUM_APP_VERSION = "0.20.0";

// Record the FIRST stable release supporting a feature; never track the latest app version.
// null is allowed during development, but blocks a stable release. `uses` reads the saved content,
// so an Item's requirement follows the features it actually uses.
export const SHARESETS_APP_FEATURES = {
  waveformAmplitudeRange: {
    minimumAppVersion: "0.30.0",
    introducedAfter: "0.29.0",
    uses: (pack) =>
      pack?.items?.some((item) =>
        [item.workspace, item.dock].some((surface) =>
          surface?.panels?.some((panel) => panel.controls?.amplitudeRangeDbfs !== undefined)
        )
      ),
  },
  presetFormat2: {
    minimumAppVersion: "0.29.0",
    introducedAfter: "0.28.2",
    uses: (pack) =>
      pack?.items?.some((item) => item.kind === "plvs-preset" && item.formatVersion >= 2),
  },
  spatialScope: {
    minimumAppVersion: "0.28.0",
    introducedAfter: "0.27.2",
    uses: (pack) =>
      pack?.items?.some((item) =>
        item.workspace?.panels?.some((panel) => panel.moduleId === "spatial-scope")
      ),
  },
  panelOrientation: {
    minimumAppVersion: "0.21.0",
    introducedAfter: "0.20.0",
    uses: presetUsesPanelOrientation,
  },
  dockAboveFullScreen: {
    minimumAppVersion: "0.24.1",
    introducedAfter: "0.24.0",
    uses: presetUsesDockAboveFullScreen,
  },
  dockSurfaceOpacity: {
    minimumAppVersion: "0.24.1",
    introducedAfter: "0.24.0",
    uses: presetUsesDockSurfaceOpacity,
  },
};

const validVersion = (value) =>
  typeof value === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value);
const compare = (left, right) => {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
};

export function sharesetsAppRequirement(pack, features = SHARESETS_APP_FEATURES) {
  let highest = SHARESETS_MINIMUM_APP_VERSION;
  for (const [feature, { minimumAppVersion: minimum, uses }] of Object.entries(features)) {
    if (!uses(pack)) continue;
    if (minimum == null) return "Requires upcoming PLVS";
    if (!validVersion(minimum)) throw new Error(`Invalid ${feature} minimumAppVersion`);
    if (compare(minimum, highest) > 0) highest = minimum;
  }
  return `Requires PLVS ${highest}+`;
}

export function checkSharesetsAppCompatibility({ appVersion, features = SHARESETS_APP_FEATURES }) {
  if (!validVersion(appVersion)) return { ok: false, message: "Invalid release version" };
  for (const [feature, { minimumAppVersion: minimum, introducedAfter }] of Object.entries(
    features
  )) {
    if (
      !validVersion(minimum) ||
      compare(minimum, introducedAfter) <= 0 ||
      compare(minimum, appVersion) > 0
    ) {
      return {
        ok: false,
        message: `Register ${feature}'s first supported stable version in SHARESETS_APP_FEATURES (scripts/sharesets-app-compatibility.mjs): minimumAppVersion must be after ${introducedAfter} and no later than ${appVersion}.`,
      };
    }
  }
  return { ok: true, message: "Sharesets feature minimum app versions are registered" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const appVersion = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8")
  ).version;
  const result = checkSharesetsAppCompatibility({ appVersion });
  console.log(result.message);
  if (!result.ok) process.exitCode = 1;
}
