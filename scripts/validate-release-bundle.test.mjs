import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { samplePlatforms } from "./metering/publicFixture.mjs";
import { collectPlatforms } from "./metering/public.mjs";
import { releaseAssetNames } from "./release-assets.mjs";
import { validateReleaseBundle } from "./validate-release-bundle.mjs";

const revision = "a".repeat(40);

function createBundle(version = "1.2.3") {
  const directory = mkdtempSync(join(tmpdir(), "plvs-release-bundle-"));
  const names = releaseAssetNames(version);
  mkdirSync(directory, { recursive: true });

  for (const asset of [
    names.windowsInstaller,
    names.windowsPortable,
    names.macosDmg,
    names.macosUpdater,
    names.linuxDeb,
  ]) {
    writeFileSync(join(directory, asset), "candidate", "utf8");
  }

  writeFileSync(
    join(directory, names.updaterManifest),
    JSON.stringify({
      version,
      platforms: {
        "windows-x86_64": {
          signature: "windows-signature",
          url: `https://github.com/SounDoer/PLVS/releases/download/v${version}/${names.windowsInstaller}`,
        },
        "darwin-aarch64": {
          signature: "macos-signature",
          url: `https://github.com/SounDoer/PLVS/releases/download/v${version}/${names.macosUpdater}`,
        },
        "linux-x86_64-deb": {
          signature: "linux-signature",
          url: `https://github.com/SounDoer/PLVS/releases/download/v${version}/${names.linuxDeb}`,
        },
      },
    }),
    "utf8"
  );

  const identity = { version, revision, runId: "1" };
  const report = collectPlatforms(samplePlatforms(identity), identity);
  writeFileSync(join(directory, names.metering), JSON.stringify(report));
  return { directory, names };
}

describe("release bundle validation", () => {
  it("accepts the complete immutable release asset set", () => {
    const { directory } = createBundle();
    expect(() => validateReleaseBundle("1.2.3", directory, revision)).not.toThrow();
  });

  it("requires the metering attachment for this commit", () => {
    const { directory, names } = createBundle();
    expect(() => validateReleaseBundle("1.2.3", directory, "b".repeat(40))).toThrow("metering");
    expect(() => validateReleaseBundle("1.2.3", directory, revision, "2")).toThrow("metering");
    const path = join(directory, names.metering);
    const report = JSON.parse(readFileSync(path, "utf8"));
    report.platforms.linux.suites.core.rows[0].checks[0].observed = 0;
    writeFileSync(path, JSON.stringify(report));
    expect(() => validateReleaseBundle("1.2.3", directory, revision)).toThrow("samplePeak failed");
    rmSync(join(directory, names.metering));
    expect(() => validateReleaseBundle("1.2.3", directory, revision)).toThrow("asset set mismatch");
  });

  it("rejects a partial release before it can be published", () => {
    const { directory, names } = createBundle();
    rmSync(join(directory, names.macosDmg));
    expect(() => validateReleaseBundle("1.2.3", directory, revision)).toThrow(
      "Release asset set mismatch"
    );
  });

  it("rejects updater URLs that do not point to the staged immutable asset", () => {
    const { directory, names } = createBundle();
    const manifestPath = join(directory, names.updaterManifest);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.platforms["windows-x86_64"].url = "https://example.com/wrong.exe";
    writeFileSync(manifestPath, JSON.stringify(manifest), "utf8");

    expect(() => validateReleaseBundle("1.2.3", directory, revision)).toThrow(
      "Unexpected windows-x86_64 updater URL"
    );
  });

  it("rejects a manifest without the Linux deb descriptor", () => {
    const { directory, names } = createBundle();
    const manifestPath = join(directory, names.updaterManifest);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    delete manifest.platforms["linux-x86_64-deb"];
    writeFileSync(manifestPath, JSON.stringify(manifest), "utf8");

    expect(() => validateReleaseBundle("1.2.3", directory, revision)).toThrow(
      "Unexpected updater platforms"
    );
  });
});
