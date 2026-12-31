import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";
import {
  buildAgentControlCapabilities,
  buildAgentControlSnapshot,
  readAgentControlRuntime,
} from "./appSnapshot.js";
import { normalizeAgentControlRequest } from "./protocol.js";
import { commandEntriesForFamily } from "./commandManifest.js";

function request(method, params = {}) {
  return { jsonrpc: "2.0", id: "req-1", method, params };
}

const runtime = {
  available: true,
  appName: "PLVS Dev",
  appVersion: "0.14.5",
  identifier: "com.soundoer.plvs.dev",
  platform: "windows",
};

describe("agent-control app snapshots", () => {
  afterEach(() => {
    if (globalThis.window) delete globalThis.window.__PLVS_INITIAL_STATE__;
  });

  it.each(["windows", "macos", "linux"])("advertises Mix Control on %s", (platform) => {
    const { features, methods } = buildAgentControlCapabilities(
      { platform, appVersion: "0.26.4" },
      1
    );
    expect(methods).toContain("mix.list");
    expect(features.editorDraft.kinds).toContain("mix");
    expect(features.uiNavigation.show.sourceGroup).toMatchObject({
      groups: expect.arrayContaining(["channels", "mixes"]),
    });
  });

  it("reports deterministic runtime and module capabilities at the current revision", () => {
    const capabilities = buildAgentControlCapabilities(runtime, 11);
    expect(capabilities).toMatchObject({
      revision: 11,
      appVersion: "0.14.5",
      protocolVersion: 1,
      runtime,
      methods: [
        "app.capabilities",
        "app.inspect",
        "ui.inspect",
        "ui.show.settings",
        "ui.show.panelSettings",
        "ui.show.themeEditor",
        "ui.show.loudnessProfileEditor",
        "ui.show.feedback",
        "ui.show.toolbarMenu",
        "ui.show.dockToolbar",
        "ui.show.panelHelp",
        "ui.show.panelFullscreen",
        "ui.show.addPanel",
        "ui.show.sourceGroup",
        "ui.show.dropdown",
        "ui.quickTour.start",
        "ui.quickTour.next",
        "ui.quickTour.back",
        "ui.action",
        "ui.scroll",
        "ui.reveal",
        "ui.targets",
        "ui.locate",
        "ui.decide",
        "ui.close",
        "ui.cancel",
        "window.inspect",
        "window.resize",
        "window.move",
        "window.hide",
        "window.show",
        "window.locate",
        "window.maximize",
        "window.unmaximize",
        "window.minimize",
        "workbench.open",
        "workbench.quit",
        "workbench.quitAll",
        "update.inspect",
        "update.check",
        "update.install",
        "update.showDetails",
        "pointer.move",
        "measurement.describe",
        "measurement.inspect",
        "measurement.spectrum",
        "measurement.wait",
        "measurement.waitUntil",
        "measurement.resetHold",
        "measurement.resetTruePeakMax",
        "measurement.resetSamplePeakMax",
        "view.describe",
        "view.inspect",
        "view.update",
        "view.reset",
        "module.list",
        "module.describe",
        "workspace.applyLayout",
        "workspace.reset",
        "axis.describe",
        "axis.inspect",
        "axis.shared.update",
        "axis.shared.reset",
        "axis.panel.update",
        "axis.panel.reset",
        "panel.describe",
        "panel.update",
        "panel.reset",
        "panel.holdSlow",
        "panel.pin",
        "panel.rename",
        "panel.resetTitle",
        "panel.unpin",
        "preset.list",
        "preset.describe",
        "preset.rename",
        "preset.delete",
        "preset.reorder",
        "preset.save",
        "preset.update",
        "preset.apply",
        "preset.export",
        "preset.import",
        "theme.list",
        "theme.inspect",
        "theme.describe",
        "theme.select",
        "theme.followSystem",
        "theme.create",
        "theme.update",
        "theme.rename",
        "theme.duplicate",
        "theme.delete",
        "theme.reorder",
        "theme.export",
        "theme.import",
        "loudnessProfile.list",
        "loudnessProfile.describe",
        "loudnessProfile.select",
        "loudnessProfile.create",
        "loudnessProfile.update",
        "loudnessProfile.rename",
        "loudnessProfile.delete",
        "loudnessProfile.reorder",
        "loudnessProfile.export",
        "loudnessProfile.import",
        "config.export",
        "config.reset",
        "config.import",
        "settings.describe",
        "settings.inspect",
        "settings.update",
        "mix.list",
        "mix.rename",
        "mix.delete",
        "display.inspect",
        "display.startWeb",
        "display.stopWeb",
        "display.startRemote",
        "display.stopRemote",
        "display.remoteConnection",
        "display.allow",
        "display.deny",
        "display.assign",
        "display.unassign",
        "display.rename",
        "display.resetName",
        "display.forget",
        "desktop.closeChoice",
        "desktop.saveAndQuit",
        "desktop.showMissing",
        "desktop.retryAutostart",
        "desktop.copyPrompt",
        "panel.add",
        "panel.confirmPlacement",
        "display.screenPower",
        "display.webLink",
        "display.copyWebLink",
        "display.rotateWeb",
        "display.showWebQr",
        "display.closeWebQr",
        "display.showRemoteQr",
        "display.closeRemoteQr",
        "display.issueRemote",
        "display.revokeRemote",
        "firmware.inspect",
        "firmware.check",
        "firmware.stage",
        "firmware.review",
        "firmware.install",
        "firmware.retry",
        "firmware.dismiss",
        "device.list",
        "device.inspect",
        "device.select",
        "app.wait",
        "transport.inspect",
        "transport.snapshot.select",
        "transport.snapshot.clear",
        "transport.source.live",
        "transport.source.file",
        "transport.live.start",
        "transport.live.stop",
        "transport.live.clear",
        "transport.file.batch.inspect",
        "transport.file.batch.enqueue",
        "transport.file.batch.chooseTrack",
        "transport.file.batch.stop",
        "transport.file.batch.cancel",
        "transport.file.batch.resume",
        "transport.file.analyze",
        "transport.file.reanalyze",
        "transport.file.restore",
        "transport.file.stop",
        "transport.file.select",
        "transport.file.remove",
        "transport.file.clear",
        "transport.file.exportStatistics",
        "transport.file.wait",
        "transport.file.report",
        "dock.describe",
        "dock.inspect",
        "dock.enter",
        "dock.exit",
        "dock.layout.apply",
        "dock.layout.reset",
        "dock.panel.describe",
        "dock.panel.update",
        "dock.panel.reset",
        "editorDraft.describe",
        "editorDraft.inspect",
        "editorDraft.patch",
        "editorDraft.undo",
        "editorDraft.redo",
        "editorDraft.save",
        "editorDraft.discard",
      ],
      features: {
        measurementPrecisionLimited: true,
        measurementSpectrum: {
          modules: ["spectrum"],
          displaySources: ["live", "snapshot", "file"],
          resolutions: ["octave", "third", "sixth", "twelfth", "full"],
          maximumPeaksPerCurve: 5,
        },
        editorDraft: {
          kinds: ["theme", "loudness-profile", "feedback", "welcome", "mix"],
          describe: true,
          inspect: true,
          patch: true,
          undo: true,
          redo: true,
          discard: true,
          save: true,
        },
        uiNavigation: {
          inspect: true,
          scroll: true,
          reveal: true,
          close: true,
          show: {
            settings: {
              sections: [
                "behavior",
                "shortcuts",
                "appearance",
                "analysis",
                "transfer",
                "agent-control",
                "hardware-display",
                "about",
              ],
            },
            panelSettings: true,
            themeEditor: {
              modes: ["create", "edit", "customize", "duplicate"],
              pages: ["core", "palettes", "advanced"],
            },
            loudnessProfileEditor: { modes: ["create", "edit"] },
          },
        },
      },
    });
    expect(capabilities).not.toHaveProperty("cliVersion");
    expect(capabilities).not.toHaveProperty("commands");
    expect(capabilities).not.toHaveProperty("revisions");
    expect(capabilities.modules.map(({ moduleId }) => moduleId)).toContain("stereo-map");
    expect(JSON.parse(JSON.stringify(capabilities))).toEqual(capabilities);
  });

  it("builds a compact inspect snapshot without raw or transient runtime data", () => {
    const workspace = {
      ...DEFAULT_WORKSPACE_STATE,
      history: { rows: [1, 2, 3] },
      audioFrame: { seq: 99 },
      reactOnly: () => {},
    };
    const snapshot = buildAgentControlSnapshot({
      runtime,
      revision: 7,
      workspace,
      presets: { activeId: "p1", dirty: true, list: [{ id: "p1", name: "Mix" }] },
      appearance: {
        mode: "fixed",
        selectedThemeId: "studio-dark",
        resolvedThemeId: "studio-dark",
      },
      loudnessProfile: { activeId: "broadcast" },
      settings: { interfaceSize: "large" },
      transport: { source: "live", live: { state: "stopped" }, files: { sessions: [] } },
      dock: { supported: true, enabled: false, panels: [] },
      analysisContext: {
        channelCount: 2,
        dialogueDetectionActive: true,
        spectralWaveformActive: false,
      },
      device: undefined,
      view: undefined,
    });

    expect(snapshot).toMatchObject({
      revision: 7,
      app: {
        name: "PLVS Dev",
        version: "0.14.5",
        identifier: "com.soundoer.plvs.dev",
        platform: "windows",
      },
      protocolVersion: 1,
      runtime: {
        channelTopology: { status: "detected", channelCount: 2 },
        dialogueDetection: "active",
        spectralWaveform: "notRequested",
      },
      preset: { activeId: "p1", dirty: true },
      appearance: {
        mode: "fixed",
        selectedThemeId: "studio-dark",
        resolvedThemeId: "studio-dark",
      },
      loudnessProfile: { activeId: "broadcast" },
      settings: { interfaceSize: "large" },
      transport: { source: "live", live: { state: "stopped" }, files: { sessions: [] } },
      dock: { supported: true, enabled: false, panels: [] },
    });
    expect(snapshot).not.toHaveProperty("revisions");
    expect(snapshot.workspace.panels[0]).toEqual({
      id: "levelMeter",
      moduleId: "levelMeter",
      title: "Level Meter",
      pinned: false,
      controls: {
        mode: "peak",
        orientation: "bottom-to-top",
        playbackMax: false,
        floatingValue: false,
        tpMaxMarker: true,
        readoutByMode: {},
        release: "medium",
        maxHold: "off",
        axisMarkerByMode: {},
        barColors: "gradient",
        levelRangeDbfs: { min: -60, max: 0 },
        loudnessRangeLufs: { min: -64, max: 0 },
        peakThresholdsDbfs: { warning: -6, critical: -1 },
        rmsThresholdsDbfs: { warning: -18, critical: -9 },
      },
      axes: {},
      analysis: {},
    });
    expect(snapshot.workspace.panels.find(({ id }) => id === "spectrum").axes).toEqual({
      frequency: {
        linked: true,
        source: "workspace",
        writable: true,
        range: { minHz: 20, maxHz: 20000 },
      },
    });
    expect(snapshot.workspace.panels.find(({ id }) => id === "spectrum").analysis).toEqual({
      status: "active",
    });
    expect(snapshot.workspace.layout.type).toBe("split");
    const encoded = JSON.stringify(snapshot);
    expect(encoded).not.toMatch(/history|audioFrame|reactOnly|config|fullscreen/);
    expect(JSON.parse(encoded)).toEqual(snapshot);
  });

  it("reports the live enabled flag alongside platform availability", () => {
    globalThis.window = /** @type {typeof globalThis.window} */ (globalThis.window || {});
    globalThis.window.__PLVS_INITIAL_STATE__ = {
      agentControl: {
        available: true,
        enabled: false,
        appName: "PLVS",
        appVersion: "0.0.0",
        identifier: "com.soundoer.plvs",
        platform: "windows",
      },
    };
    expect(readAgentControlRuntime()).toMatchObject({ available: true, enabled: false });
  });

  it("publishes Linux backend Dock capabilities without inferring them from the session", () => {
    const runtime = {
      available: true,
      appVersion: "0.24.1",
      platform: "linux",
      dockCapabilities: { supported: true, reserveSpace: true, aboveFullScreen: false },
    };
    expect(buildAgentControlCapabilities(runtime, 2).features.dock).toEqual(
      runtime.dockCapabilities
    );
    expect(
      buildAgentControlCapabilities(
        {
          ...runtime,
          dockCapabilities: { supported: false, reserveSpace: false, aboveFullScreen: false },
        },
        2
      ).features.dock.supported
    ).toBe(false);
  });

  it("withholds absolute positioning on a desktop backend without global coordinates", () => {
    const runtime = { available: true, appVersion: "0.26.2", platform: "linux" };
    const wayland = buildAgentControlCapabilities(
      { ...runtime, windowPositionAvailable: false },
      2
    );
    const x11 = buildAgentControlCapabilities({ ...runtime, windowPositionAvailable: true }, 2);
    expect(wayland.features.window.move).toBe(false);
    expect(wayland.methods).toContain("window.resize");
    expect(wayland.methods).not.toContain("window.move");
    expect(wayland.features.window.minimize).toBe(false);
    expect(wayland.methods).not.toContain("window.minimize");
    expect(x11.features.window.move).toMatchObject({ unit: "cssPx" });
    expect(x11.methods).toContain("window.move");
    expect(x11.features.window.minimize).toBe(true);
  });

  it("advertises the library transfer methods", () => {
    const capabilities = buildAgentControlCapabilities(
      {
        available: true,
        appName: "PLVS",
        appVersion: "0.15.0",
        identifier: "x",
        platform: "windows",
      },
      7
    );
    for (const method of [
      "preset.export",
      "preset.import",
      "theme.list",
      "theme.inspect",
      "theme.describe",
      "theme.select",
      "theme.followSystem",
      "theme.create",
      "theme.update",
      "theme.rename",
      "theme.duplicate",
      "theme.delete",
      "theme.reorder",
      "theme.export",
      "theme.import",
      "loudnessProfile.list",
      "loudnessProfile.describe",
      "loudnessProfile.select",
      "loudnessProfile.create",
      "loudnessProfile.update",
      "loudnessProfile.rename",
      "loudnessProfile.delete",
      "loudnessProfile.reorder",
      "loudnessProfile.export",
      "loudnessProfile.import",
      "config.export",
      "config.import",
    ]) {
      expect(capabilities.methods).toContain(method);
    }
  });

  it("advertises every validated Device Control method", () => {
    const capabilities = buildAgentControlCapabilities(runtime, 4);
    for (const { wireMethod: method } of commandEntriesForFamily("device")) {
      expect(capabilities.methods).toContain(method);
      const params =
        method === "device.select"
          ? { deviceId: "default", expectedRevision: 4, expectedGeneration: 1 }
          : {};
      expect(normalizeAgentControlRequest(request(method, params)).ok).toBe(true);
    }
  });

  it("advertises visual methods and dynamic feature flags without inferring Windows support", () => {
    const unavailable = buildAgentControlCapabilities(runtime, 4);
    expect(unavailable.features).toHaveProperty("uiNavigation");
    expect(unavailable.methods).not.toContain("visual.describe");

    const available = buildAgentControlCapabilities(
      { ...runtime, visual: { screenshot: true, recording: false } },
      4
    );
    expect(available.features.visual).toEqual({ screenshot: true, recording: false });
    for (const [method, params] of [
      ["visual.describe", {}],
      ["visual.screenshot", { target: { kind: "main" } }],
    ]) {
      expect(available.methods).toContain(method);
      expect(normalizeAgentControlRequest(request(method, params)).ok).toBe(true);
    }

    const knownUnsupported = buildAgentControlCapabilities(
      { ...runtime, visual: { screenshot: false, recording: false } },
      4
    );
    expect(knownUnsupported.features.visual).toEqual({ screenshot: false, recording: false });
    expect(knownUnsupported.methods).toContain("visual.describe");
    expect(knownUnsupported.methods).not.toContain("visual.screenshot");

    const fullyAvailable = buildAgentControlCapabilities(
      { ...runtime, visual: { screenshot: true, recording: true } },
      4
    );
    expect(fullyAvailable.methods.filter((method) => method.startsWith("visual."))).toEqual([
      "visual.describe",
      "visual.screenshot",
      "visual.recording.start",
      "visual.recording.inspect",
      "visual.recording.wait",
      "visual.recording.stop",
    ]);
    expect(fullyAvailable.methods).not.toContain("doctor");
  });
});
