import process from "node:process";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const tauriConfig = JSON.parse(
  readFileSync(join(process.cwd(), "src-tauri", "tauri.conf.json"), "utf8")
);
const tauriWindowsConfig = JSON.parse(
  readFileSync(join(process.cwd(), "src-tauri", "tauri.windows.conf.json"), "utf8")
);
const tauriPreviewConfig = JSON.parse(
  readFileSync(join(process.cwd(), "src-tauri", "tauri.preview.conf.json"), "utf8")
);
const tauriCliSidecarConfig = JSON.parse(
  readFileSync(join(process.cwd(), "src-tauri", "tauri.cli-sidecar.conf.json"), "utf8")
);
const nsisInstallerHooks = readFileSync(
  join(process.cwd(), "src-tauri", "nsis", "installer-hooks.nsh"),
  "utf8"
);
const nsisAgentDiscovery = readFileSync(
  join(process.cwd(), "src-tauri", "nsis", "agent-discovery.nsh"),
  "utf8"
);
const previewNsisInstallerHooks = readFileSync(
  join(process.cwd(), "src-tauri", "nsis", "preview-installer-hooks.nsh"),
  "utf8"
);
const windowsInstallerVerification = readFileSync(
  join(process.cwd(), "scripts", "verify-windows-installer.ps1"),
  "utf8"
);
const macosInstallerVerification = readFileSync(
  join(process.cwd(), "scripts", "verify-macos-dmg.sh"),
  "utf8"
);
const agentManifest = JSON.parse(
  readFileSync(join(process.cwd(), "src-tauri", "plvs-agent.json"), "utf8")
);
const previewAgentManifest = JSON.parse(
  readFileSync(join(process.cwd(), "src-tauri", "plvs-preview-agent.json"), "utf8")
);
const defaultCapability = JSON.parse(
  readFileSync(join(process.cwd(), "src-tauri", "capabilities", "default.json"), "utf8")
);

describe("Tauri security configuration", () => {
  it("builds the Web Display guest after the desktop for every app identity", () => {
    const dev = JSON.parse(readFileSync("src-tauri/tauri.dev.conf.json", "utf8"));
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
    for (const overlay of [{}, tauriPreviewConfig, dev]) {
      const build = { ...tauriConfig.build, ...overlay.build };
      expect(build.beforeBuildCommand).toBe("npm run build");
    }
    expect(scripts.build).toBe("vite build && npm run build:web-display");
    expect(scripts["build:web-display"]).toBe("vite build --config vite.web-display.config.js");
  });

  it("keeps a production CSP enabled", () => {
    expect(tauriConfig.app.security.csp).toEqual(expect.stringContaining("default-src 'self'"));
  });

  it("keeps local Vite HMR available only in dev CSP", () => {
    expect(tauriConfig.app.security.csp).not.toContain("ws://localhost");
    expect(tauriConfig.app.security.devCsp).toEqual(expect.stringContaining("ws://localhost:1421"));
  });

  it("allows production update checks to GitHub releases", () => {
    expect(tauriConfig.app.security.csp).toEqual(
      expect.stringContaining("connect-src ipc: http://ipc.localhost https://api.github.com")
    );
  });

  it("allows dev update checks to GitHub releases", () => {
    expect(tauriConfig.app.security.devCsp).toEqual(
      expect.stringContaining("https://api.github.com")
    );
  });

  it("allows opening PLVS releases and guide links from update notes in the system browser", () => {
    const opener = defaultCapability.permissions.find(
      (permission) => permission?.identifier === "opener:allow-open-url"
    );
    expect(opener?.allow).toEqual(
      expect.arrayContaining([
        { url: "https://github.com/SounDoer/PLVS/releases" },
        { url: "https://github.com/SounDoer/PLVS/releases/*" },
        { url: "https://plvs.soundoer.com/docs/*" },
      ])
    );
  });

  it("allows opening the Privacy Policy in the system browser", () => {
    const opener = defaultCapability.permissions.find(
      (permission) => permission?.identifier === "opener:allow-open-url"
    );
    expect(opener?.allow).toContainEqual({ url: "https://plvs.soundoer.com/privacy/" });
  });

  it("allows Sharesets browsing only at the catalogue and category entry points", () => {
    const opener = defaultCapability.permissions.find(
      (permission) => permission?.identifier === "opener:allow-open-url"
    );
    expect(opener.allow.filter(({ url }) => url.includes("/sharesets"))).toEqual([
      { url: "https://plvs.soundoer.com/sharesets/" },
      { url: "https://plvs.soundoer.com/sharesets/themes/" },
      { url: "https://plvs.soundoer.com/sharesets/presets/" },
      { url: "https://plvs.soundoer.com/sharesets/loudness/" },
    ]);
  });

  it("does not grant local path opening after removing the in-app license entry", () => {
    const opener = defaultCapability.permissions.find(
      (permission) => permission?.identifier === "opener:allow-open-path"
    );
    expect(opener).toBeUndefined();
  });

  it("scopes default capabilities to known app windows", () => {
    expect(defaultCapability.windows).toContain("main");
    expect(defaultCapability.windows).not.toContain("*");
  });

  it("keeps the Windows installer current-user scoped", () => {
    expect(tauriWindowsConfig.bundle.windows.nsis.installMode).toBe("currentUser");
  });

  it("declares asInvoker so Windows installer detection never elevates the update helper", () => {
    const manifest = readFileSync(
      join(process.cwd(), "src-tauri", "windows-app-manifest.xml"),
      "utf8"
    );
    const buildScript = readFileSync(join(process.cwd(), "src-tauri", "build.rs"), "utf8");
    expect(manifest).toMatch(/<requestedExecutionLevel level="asInvoker" uiAccess="false"\s*\/>/);
    expect(manifest).toContain("Microsoft.Windows.Common-Controls");
    expect(buildScript).toContain('app_manifest(include_str!("windows-app-manifest.xml"))');
  });

  it("matches Windows installer and uninstaller icons to the app identity", () => {
    const dev = JSON.parse(readFileSync("src-tauri/tauri.dev.conf.json", "utf8"));
    for (const [overlay, expected] of [
      [tauriConfig, "icons/icon.ico"],
      [tauriPreviewConfig, "icons/icon.ico"],
      [dev, "icons/dev/icon.ico"],
    ]) {
      const nsis = {
        ...tauriWindowsConfig.bundle.windows.nsis,
        ...overlay.bundle.windows?.nsis,
      };
      expect(overlay.bundle.icon ?? tauriConfig.bundle.icon).toContain(expected);
      expect(nsis.installerIcon).toBe(expected);
      expect(nsis.uninstallerIcon).toBe(expected);
    }
  });

  it("keeps desktop shortcut creation opt-in on the NSIS finish page", () => {
    expect(tauriWindowsConfig.bundle.windows.nsis.installerHooks).toBe("nsis/installer-hooks.nsh");
    expect(nsisInstallerHooks).toContain("MUI_FINISHPAGE_SHOWREADME_NOTCHECKED");
  });

  it("ships an agent discovery manifest with per-platform CLI paths", () => {
    expect(tauriConfig.bundle.resources["plvs-agent.json"]).toBe("plvs-agent.json");
    expect(agentManifest).toMatchObject({
      schemaVersion: 2,
      productName: "PLVS",
      identifier: tauriConfig.identifier,
      version: tauriConfig.version,
      cli: {
        relativePath: {
          windows: "plvs-cli.exe",
          macos: "Contents/MacOS/plvs-cli",
          linux: "usr/bin/plvs-cli",
        },
        doctor: ["doctor", "--json"],
      },
    });
  });

  it("gives installable Preview packages a separate application and discovery identity", () => {
    expect(tauriPreviewConfig).toMatchObject({
      productName: "PLVS Preview",
      identifier: "com.soundoer.plvs.preview",
      bundle: {
        createUpdaterArtifacts: false,
        resources: { "plvs-preview-agent.json": "plvs-agent.json" },
        windows: { nsis: { installerHooks: "nsis/preview-installer-hooks.nsh" } },
      },
    });
    expect(previewAgentManifest).toMatchObject({
      schemaVersion: 2,
      productName: "PLVS Preview",
      identifier: "com.soundoer.plvs.preview",
      version: tauriConfig.version,
    });
    expect(previewNsisInstallerHooks).toContain(
      '!define PLVS_AGENT_REG_KEY "Software\\SounDoer\\PLVS Preview"'
    );
    expect(previewNsisInstallerHooks).toContain(
      '!define PLVS_AGENT_IDENTIFIER "com.soundoer.plvs.preview"'
    );
  });

  it("stages the isolated CLI as a Tauri external binary", () => {
    expect(tauriCliSidecarConfig.bundle.externalBin).toEqual([
      "binaries/ffmpeg",
      "binaries/ffprobe",
      "binaries/plvs-cli",
    ]);
  });

  it("validates the doctor v1 envelope in installer smoke checks", () => {
    expect(windowsInstallerVerification).toContain("$doctor.ok");
    expect(windowsInstallerVerification).toContain("$doctor.result.report.status");
    expect(macosInstallerVerification).toContain('doctor["ok"]');
    expect(macosInstallerVerification).toContain('doctor["result"]["report"]["status"]');
  });

  it("writes installed CLI discovery to current-user Windows registry", () => {
    expect(nsisInstallerHooks).toContain("BEGIN GENERATED PLVS AGENT DISCOVERY");
    expect(nsisInstallerHooks).toContain(`!define PLVS_AGENT_VERSION "${tauriConfig.version}"`);
    expect(nsisInstallerHooks).toContain('!define PLVS_AGENT_REG_KEY "Software\\SounDoer\\PLVS"');
    expect(nsisInstallerHooks).toContain("NSIS_HOOK_POSTINSTALL");
    expect(nsisInstallerHooks).toContain('WriteRegStr HKCU "${PLVS_AGENT_REG_KEY}" "CliPath"');
    expect(nsisInstallerHooks).toContain("NSIS_HOOK_POSTUNINSTALL");
    expect(nsisInstallerHooks).toContain('DeleteRegKey HKCU "${PLVS_AGENT_REG_KEY}"');
    expect(nsisAgentDiscovery).toContain(`!define PLVS_AGENT_VERSION "${tauriConfig.version}"`);
    expect(nsisAgentDiscovery).toContain('!define PLVS_AGENT_REG_KEY "Software\\SounDoer\\PLVS"');
  });
});
