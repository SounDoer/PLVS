import { describe, expect, it } from "vitest";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";
import { MAX_LAYOUT_DEPTH, MAX_LAYOUT_PANELS } from "../workspace/workspaceLayout.js";
import { createDefaultPanelControls } from "../workspace/panelControlInstances.js";
import { normalizeAxisViewportsState } from "../workspace/axisViewports.js";
import { buildPublicPresetSnapshot } from "../agentControl/presetSnapshot.js";
import {
  PortablePresetError,
  assessPortablePresetSharesetsPublication,
  hashPortablePreset,
  portableToStoredPreset,
  presetToPortable,
  serializePortablePreset,
  validatePortablePreset,
} from "./portablePreset.js";

import { standIn } from "../testing/standIn.js";
function storedPreset(overrides = {}) {
  return {
    id: "local-preset",
    name: "Mixing",
    ...structuredClone(DEFAULT_WORKSPACE_STATE),
    windowBounds: { x: 100, y: 200, width: 900, height: 700, isMaximized: false },
    windowPinned: true,
    focusView: { autoHideControls: true, compactPanels: false, borderless: true },
    surfaceOpacity: 78,
    glassEnabled: true,
    dock: { enabled: false },
    loudnessProfileActive: "off",
    ...overrides,
  };
}

describe("Portable Preset", () => {
  it("exports public semantic content without local identities or host geometry", () => {
    const portable = presetToPortable(storedPreset());
    expect(portable).toMatchObject({
      kind: "plvs-preset",
      formatVersion: 2,
      semanticsVersion: 1,
      name: "Mixing",
      presentation: {
        alwaysOnTop: true,
        focusView: { autoHideControls: true, compactPanels: false, borderless: true },
        panelOpacityPercent: 78,
        glassEnabled: true,
      },
      dock: { enabled: false },
      loudnessProfile: { dependencyId: null },
    });
    expect(portable.workspace.panels).toHaveLength(DEFAULT_WORKSPACE_STATE.panelOrder.length);
    expect(portable.workspace.panels[0]).toHaveProperty("key", "panel-1");
    expect(portable.workspace.panels[0]).not.toHaveProperty("id");
    expect(JSON.stringify(portable)).not.toContain("local-preset");
    expect(portable).not.toHaveProperty("windowBounds");
  });

  it("writes only the controls that differ from their defaults", () => {
    const source = storedPreset({
      dock: {
        enabled: true,
        edge: "bottom",
        monitor: null,
        reserveSpace: false,
        height: 72,
        panelsById: {
          meter: { id: "meter", moduleId: "levelMeter" },
          scope: { id: "scope", moduleId: "vectorscope" },
        },
        panelOrder: ["meter", "scope"],
        panelSizesById: {},
        controlsByPanelId: { meter: { levelMeterPeakWarningDb: -8 } },
      },
    });
    const portable = presetToPortable(source);
    const controlsOf = (moduleId) =>
      portable.workspace.panels.find((panel) => panel.moduleId === moduleId).controls;

    // The first-run Level Meter differs only in its TP Max marker and level range, so the
    // thresholds that older builds do not know about are not written.
    expect(controlsOf("levelMeter")).toEqual({
      tpMaxMarker: true,
      levelRangeDbfs: { min: -60, max: 0 },
    });
    expect(controlsOf("loudness")).toEqual({ loudnessRangeLufs: { min: -48, max: -6 } });
    expect(portable.dock.panels.map(({ controls }) => controls)).toEqual([
      { peakThresholdsDbfs: { warning: -8, critical: -1 } },
      {},
    ]);
  });

  it("round-trips independent Workspace and Dock Waveform ranges", () => {
    const source = storedPreset({
      panelControlsById: { waveform: { waveformAmplitudeRangeDbfs: -12 } },
      dock: {
        enabled: true,
        edge: "bottom",
        height: 90,
        reserveSpace: false,
        panelsById: { wave: { id: "wave", moduleId: "waveform" } },
        panelOrder: ["wave"],
        panelSizesById: {},
        controlsByPanelId: { wave: { waveformAmplitudeRangeDbfs: -6 } },
      },
    });
    const portable = presetToPortable(source);
    const restored = portableToStoredPreset(portable, "imported");
    const snapshot = buildPublicPresetSnapshot(restored);
    expect(
      snapshot.workspace.panels.find((panel) => panel.moduleId === "waveform").controls
    ).toMatchObject({ amplitudeRangeDbfs: -12 });
    expect(snapshot.dock.panels[0].controls).toMatchObject({ amplitudeRangeDbfs: -6 });
  });

  it("imports a default-omitting export exactly like a fully written one", () => {
    const source = storedPreset({
      dock: {
        enabled: true,
        edge: "top",
        monitor: null,
        reserveSpace: false,
        height: 72,
        panelsById: Object.fromEntries(
          ["levelMeter", "loudness", "stats", "vectorscope", "spectrum", "stereo-map"].map(
            (moduleId) => [moduleId, { id: moduleId, moduleId }]
          )
        ),
        panelOrder: ["levelMeter", "loudness", "stats", "vectorscope", "spectrum", "stereo-map"],
        panelSizesById: {},
        controlsByPanelId: { levelMeter: { readout: "truePeakMax" } },
      },
    });
    /** @type {Record<string, unknown>} */ (
      source.panelControlsById.vectorscope
    ).vectorscopeMaxHold = true;
    const sparse = presetToPortable(source);
    const full = structuredClone(sparse);
    const snapshot = buildPublicPresetSnapshot(source);
    full.workspace.panels.forEach((panel, index) => {
      panel.controls = snapshot.workspace.panels[index].controls;
    });
    full.dock.panels.forEach((panel, index) => {
      panel.controls = snapshot.dock.panels[index].controls;
    });

    const controlsInOrder = (stored) => ({
      workspace: stored.panelOrder.map((id) => stored.panelControlsById[id]),
      dock: stored.dock.panelOrder.map((id) => stored.dock.controlsByPanelId[id]),
    });
    expect(controlsInOrder(portableToStoredPreset(sparse, "sparse"))).toEqual(
      controlsInOrder(portableToStoredPreset(full, "full"))
    );
  });

  it("imports a 0.20.0 Dock with the removed Timecode module and strip-only switches", () => {
    const portable = presetToPortable(
      storedPreset({
        dock: {
          enabled: true,
          edge: "bottom",
          monitor: null,
          reserveSpace: false,
          height: 72,
          panelsById: {
            meter: { id: "meter", moduleId: "levelMeter" },
            loudness: { id: "loudness", moduleId: "loudness" },
          },
          panelOrder: ["meter", "loudness"],
          panelSizesById: {},
          controlsByPanelId: {},
        },
      })
    );
    portable.dock.panels.unshift({
      key: "dock-timecode",
      moduleId: "transport",
      preferredWidthCssPx: 90,
      controls: {},
    });
    portable.dock.panels[1].controls = { ...portable.dock.panels[1].controls, showLabels: false };
    portable.dock.panels[2].controls = { ...portable.dock.panels[2].controls, showReadouts: true };

    portable.formatVersion = 1;
    for (const panel of portable.workspace.panels) delete panel.controls.maxHold;
    const stored = portableToStoredPreset(validatePortablePreset(portable), "legacy-dock");
    expect(stored.dock.panelOrder.map((id) => stored.dock.panelsById[id].moduleId)).toEqual([
      "levelMeter",
      "loudness",
    ]);
  });

  it("allocates fresh panel identities and resets transient history offsets on import", () => {
    const source = storedPreset();
    source.panelControlsById.loudness.historyOffsetSec = 12;
    source.panelControlsById.loudness.linkTimeViewport = false;
    const portable = presetToPortable(source);
    const stored = portableToStoredPreset(portable, "imported-preset");

    expect(stored.id).toBe("imported-preset");
    expect(stored.panelOrder).toHaveLength(source.panelOrder.length);
    expect(stored.panelOrder).not.toEqual(source.panelOrder);
    expect(
      stored.panelControlsById[
        stored.panelOrder.find((id) => stored.panelsById[id].moduleId === "loudness")
      ].historyOffsetSec
    ).toBe(0);
    expect(stored).not.toHaveProperty("windowBounds");
    expect(stored.loudnessProfileActive).toBe("off");
  });

  it("round-trips an empty Workspace", () => {
    const portable = presetToPortable(
      storedPreset({
        tree: null,
        panelsById: {},
        panelOrder: [],
        panelControlsById: {},
        pinnedPanelsById: {},
        axisViewports: normalizeAxisViewportsState(),
      })
    );
    expect(portable.workspace).toEqual({ layout: null, panels: [] });
    expect(portableToStoredPreset(portable, "empty")).toMatchObject({
      tree: null,
      panelsById: {},
      panelOrder: [],
    });
  });

  it("preserves tabs and weighted splits", () => {
    const portable = presetToPortable(storedPreset());
    expect(portable.workspace.layout).toMatchObject({
      type: "split",
      direction: "horizontal",
      weights: expect.any(Array),
    });

    const first = portable.workspace.panels[0];
    const second = portable.workspace.panels[1];
    portable.workspace.layout = {
      type: "tabs",
      active: second.key,
      children: [
        { type: "panel", key: first.key },
        { type: "panel", key: second.key },
      ],
    };
    portable.workspace.panels = [first, second];
    const imported = portableToStoredPreset(portable, "tabs");
    expect(imported.tree).toMatchObject({
      type: "leaf",
      tabs: imported.panelOrder,
      activeTab: imported.panelOrder[1],
    });
  });

  it("never carries an author's custom panel identity into the portable or imported Preset", () => {
    const privateId = "author-machine-spectrum-99";
    const portable = presetToPortable(
      storedPreset({
        tree: { type: "leaf", tabs: [privateId], activeTab: privateId },
        panelsById: { [privateId]: { id: privateId, moduleId: "spectrum" } },
        panelOrder: [privateId],
        panelControlsById: { [privateId]: createDefaultPanelControls() },
        pinnedPanelsById: {},
        axisViewports: normalizeAxisViewportsState(),
      })
    );
    expect(JSON.stringify(portable)).not.toContain(privateId);
    const imported = portableToStoredPreset(portable, "imported");
    expect(imported.panelOrder).toHaveLength(1);
    expect(imported.panelOrder[0]).not.toBe(privateId);
    expect(imported.tree.tabs).toEqual([imported.panelOrder[0]]);
  });

  it("requires and remaps the bundled Loudness Profile dependency", () => {
    const profile = { id: "broadcast", name: "Broadcast", referenceLufs: -23, rules: [] };
    const portable = presetToPortable(
      storedPreset({ loudnessProfileActive: "profile:broadcast" }),
      { loudnessProfiles: [profile] }
    );
    expect(portable.loudnessProfile.dependencyId).toBe("broadcast");
    expect(
      portableToStoredPreset(portable, "imported", {
        resolveDependencyId: (id) => (id === "broadcast" ? "local-copy" : null),
      }).loudnessProfileActive
    ).toBe("profile:local-copy");
    expect(() =>
      portableToStoredPreset(portable, "imported", { resolveDependencyId: () => null })
    ).toThrowError(
      expect.objectContaining({
        issues: [expect.objectContaining({ code: "missingDependency" })],
      })
    );
  });

  it("retains multichannel selections for Apply-time adaptation", () => {
    const portable = presetToPortable(storedPreset());
    const vectorscope = portable.workspace.panels.find(
      ({ moduleId }) => moduleId === "vectorscope"
    );
    vectorscope.controls.channelPair = { x: 4, y: 5 };

    const imported = portableToStoredPreset(portable, "surround");
    const panelId = imported.panelOrder.find(
      (id) => imported.panelsById[id].moduleId === "vectorscope"
    );
    expect(imported.panelControlsById[panelId].vectorscopePair).toEqual({ x: 4, y: 5 });
  });

  it("round-trips an enabled Dock through semantic controls", () => {
    const source = storedPreset({
      dock: {
        enabled: true,
        edge: "top",
        monitor: "host-monitor",
        reserveSpace: true,
        height: 84,
        panelsById: { meter: { id: "meter", moduleId: "levelMeter", customTitle: "Peaks" } },
        panelOrder: ["meter"],
        panelSizesById: { meter: 180 },
        controlsByPanelId: {
          meter: { levelMeterMode: "peak", readout: "truePeakMax", showLabels: false },
        },
      },
    });
    const portable = presetToPortable(source);
    expect(portable.dock).toEqual({
      enabled: true,
      edge: "top",
      reserveSpace: true,
      heightCssPx: 84,
      panels: [
        {
          key: "dock-1",
          moduleId: "levelMeter",
          title: "Peaks",
          preferredWidthCssPx: 180,
          controls: { tpMaxMarker: true },
        },
      ],
    });
    const stored = portableToStoredPreset(portable, "imported");
    expect(stored.dock).toMatchObject({
      enabled: true,
      edge: "top",
      monitor: null,
      reserveSpace: true,
      height: 84,
    });
    expect(stored.dock.panelOrder).toHaveLength(1);

    const legacy = structuredClone(portable);
    legacy.formatVersion = 1;
    for (const panel of legacy.workspace.panels) delete panel.controls.maxHold;
    legacy.dock.panels[0].controls = { readout: "truePeakMax" };
    expect(JSON.parse(serializePortablePreset(legacy)).dock.panels[0].controls).toEqual({
      readout: "truePeakMax",
    });
    const migrated = portableToStoredPreset(legacy, "legacy");
    expect(migrated.dock.controlsByPanelId[migrated.dock.panelOrder[0]]).toMatchObject({
      levelMeterTpMaxMarker: true,
      levelMeterReadoutByMode: {},
      levelMeterAxisMarkerByMode: {},
    });

    const modern = structuredClone(portable);
    const choices = {
      readoutByMode: { peak: "truePeakMax", rms: "playbackMax" },
      axisMarkerByMode: { peak: "truePeakMax", rms: "readout" },
    };
    modern.dock.panels[0].controls = choices;
    const modernStored = portableToStoredPreset(modern, "modern");
    expect(presetToPortable(modernStored)).toMatchObject({
      formatVersion: 2,
      semanticsVersion: 1,
      dock: { panels: [{ controls: choices }] },
    });
  });

  describe("Dock Above Full Screen", () => {
    const dockedPreset = (dock = {}) =>
      storedPreset({
        dock: {
          enabled: true,
          edge: "top",
          monitor: null,
          reserveSpace: true,
          height: 84,
          panelsById: { meter: { id: "meter", moduleId: "levelMeter" } },
          panelOrder: ["meter"],
          panelSizesById: { meter: 180 },
          controlsByPanelId: {},
          ...dock,
        },
      });

    it("omits aboveFullScreen when on", () => {
      expect(
        serializePortablePreset(presetToPortable(dockedPreset({ aboveFullScreen: true })))
      ).toBe(serializePortablePreset(presetToPortable(dockedPreset())));
      expect(presetToPortable(dockedPreset({ aboveFullScreen: true })).dock).not.toHaveProperty(
        "aboveFullScreen"
      );
    });

    it("writes aboveFullScreen false when off", () => {
      const portable = presetToPortable(dockedPreset({ aboveFullScreen: false }));
      expect(portable.dock.aboveFullScreen).toBe(false);
      expect(portableToStoredPreset(portable, "imported").dock.aboveFullScreen).toBe(false);
    });

    it("compiles a missing aboveFullScreen to true", () => {
      const portable = presetToPortable(dockedPreset());
      expect(portableToStoredPreset(portable, "imported").dock.aboveFullScreen).toBe(true);
    });

    it("rejects a non-boolean aboveFullScreen", () => {
      const portable = presetToPortable(dockedPreset());
      portable.dock.aboveFullScreen = "no";
      expect(() => portableToStoredPreset(portable, "imported")).toThrowError(
        expect.objectContaining({
          issues: expect.arrayContaining([
            expect.objectContaining({ code: "invalidType", path: "$.dock.aboveFullScreen" }),
          ]),
        })
      );
    });

    it("reports dockAboveFullScreen capability only when off", () => {
      const capabilities = (dock) =>
        assessPortablePresetSharesetsPublication(presetToPortable(dockedPreset(dock))).compatibility
          .optionalCapabilities;
      expect(capabilities({ aboveFullScreen: true })).not.toContain("dockAboveFullScreen");
      expect(capabilities({ aboveFullScreen: false })).toContain("dockAboveFullScreen");
    });
  });

  it.each([0, 100])("preserves panelOpacityPercent at %i on import", (value) => {
    const portable = presetToPortable(storedPreset());
    portable.presentation.panelOpacityPercent = value;
    expect(portableToStoredPreset(portable, "imported").surfaceOpacity).toBe(value);
  });

  it.each([-1, 101, 40.5, "40"])("rejects panelOpacityPercent %j", (value) => {
    const portable = presetToPortable(storedPreset());
    portable.presentation.panelOpacityPercent = value;
    expect(() => validatePortablePreset(portable)).toThrowError(
      expect.objectContaining({
        issues: expect.arrayContaining([
          expect.objectContaining({
            code: "invalidOpacity",
            path: "$.presentation.panelOpacityPercent",
          }),
        ]),
      })
    );
  });

  describe("Dock surface opacity", () => {
    const dockedPreset = (dock = {}) =>
      storedPreset({
        dock: {
          enabled: true,
          edge: "bottom",
          monitor: null,
          reserveSpace: true,
          height: 84,
          panelsById: { meter: { id: "meter", moduleId: "levelMeter" } },
          panelOrder: ["meter"],
          panelSizesById: { meter: 180 },
          controlsByPanelId: {},
          ...dock,
        },
      });

    it("omits an opaque Dock, so the file stays readable by earlier releases", () => {
      expect(presetToPortable(dockedPreset({ surfaceOpacity: 100 })).dock).not.toHaveProperty(
        "surfaceOpacityPercent"
      );
    });

    it.each([0, 100])("preserves explicit surfaceOpacityPercent at %i on import", (value) => {
      const portable = presetToPortable(dockedPreset());
      portable.dock.surfaceOpacityPercent = value;
      expect(portableToStoredPreset(portable, "imported").dock.surfaceOpacity).toBe(value);
    });

    it("round-trips a faded Dock", () => {
      const portable = presetToPortable(dockedPreset({ surfaceOpacity: 35 }));
      expect(portable.dock.surfaceOpacityPercent).toBe(35);
      expect(portableToStoredPreset(portable, "imported").dock.surfaceOpacity).toBe(35);
    });

    it("compiles a Dock without one as opaque", () => {
      const portable = presetToPortable(dockedPreset());
      expect(portableToStoredPreset(portable, "imported").dock.surfaceOpacity).toBe(100);
    });

    it.each([-1, 101, 40.5, "40"])("rejects surfaceOpacityPercent %j", (value) => {
      const portable = presetToPortable(dockedPreset());
      portable.dock.surfaceOpacityPercent = value;
      expect(() => portableToStoredPreset(portable, "imported")).toThrowError(
        expect.objectContaining({
          issues: expect.arrayContaining([
            expect.objectContaining({
              code: "invalidOpacity",
              path: "$.dock.surfaceOpacityPercent",
            }),
          ]),
        })
      );
    });
  });

  it("round-trips Level Meter thresholds for both a Workspace panel and a Dock module", () => {
    const source = storedPreset({
      dock: {
        enabled: true,
        edge: "top",
        monitor: null,
        reserveSpace: false,
        height: 72,
        panelsById: { meter: { id: "meter", moduleId: "levelMeter" } },
        panelOrder: ["meter"],
        panelSizesById: { meter: 180 },
        controlsByPanelId: {
          meter: {
            levelMeterPeakWarningDb: -8,
            levelMeterPeakCriticalDb: -3,
            levelMeterRmsWarningDb: -30,
            levelMeterRmsCriticalDb: -15,
          },
        },
      },
    });
    source.panelControlsById.levelMeter = {
      ...source.panelControlsById.levelMeter,
      levelMeterPeakWarningDb: -10,
      levelMeterPeakCriticalDb: -2,
      levelMeterRmsWarningDb: -24,
      levelMeterRmsCriticalDb: -12,
      levelMeterBarColors: "levelZones",
    };

    const portable = presetToPortable(source);
    const imported = portableToStoredPreset(portable, "level-meter-thresholds");

    const panelId = imported.panelOrder.find(
      (id) => imported.panelsById[id].moduleId === "levelMeter"
    );
    expect(imported.panelControlsById[panelId]).toMatchObject({
      levelMeterPeakWarningDb: -10,
      levelMeterPeakCriticalDb: -2,
      levelMeterRmsWarningDb: -24,
      levelMeterRmsCriticalDb: -12,
      levelMeterBarColors: "levelZones",
    });

    const dockPanelId = imported.dock.panelOrder[0];
    expect(imported.dock.controlsByPanelId[dockPanelId]).toMatchObject({
      levelMeterPeakWarningDb: -8,
      levelMeterPeakCriticalDb: -3,
      levelMeterRmsWarningDb: -30,
      levelMeterRmsCriticalDb: -15,
      levelMeterBarColors: "gradient",
    });
  });

  it("keeps repeated Dock module instances distinct", () => {
    const source = storedPreset({
      dock: {
        enabled: true,
        edge: "bottom",
        monitor: null,
        reserveSpace: false,
        height: 72,
        panelsById: {
          first: { id: "first", moduleId: "levelMeter" },
          second: { id: "second", moduleId: "levelMeter" },
        },
        panelOrder: ["first", "second"],
        panelSizesById: { first: 120, second: 240 },
        controlsByPanelId: {},
      },
    });
    const portable = presetToPortable(source);
    expect(portable.dock.panels.map(({ moduleId }) => moduleId)).toEqual([
      "levelMeter",
      "levelMeter",
    ]);
    const imported = portableToStoredPreset(portable, "repeated-dock");
    expect(new Set(imported.dock.panelOrder).size).toBe(2);
    expect(imported.dock.panelOrder.map((id) => imported.dock.panelsById[id].moduleId)).toEqual([
      "levelMeter",
      "levelMeter",
    ]);
  });

  it("enforces Workspace panel and depth limits", () => {
    const portable = presetToPortable(storedPreset());
    const template = portable.workspace.panels[0];
    portable.workspace.panels = Array.from({ length: MAX_LAYOUT_PANELS + 1 }, (_, index) => ({
      ...structuredClone(template),
      key: `limit-${index}`,
    }));
    portable.workspace.layout = {
      type: "tabs",
      active: "limit-0",
      children: portable.workspace.panels.map(({ key }) => ({ type: "panel", key })),
    };
    expect(() => validatePortablePreset(portable)).toThrowError(
      expect.objectContaining({
        issues: expect.arrayContaining([expect.objectContaining({ code: "too_many_panels" })]),
      })
    );

    const deep = presetToPortable(storedPreset());
    deep.workspace.panels = Array.from({ length: MAX_LAYOUT_DEPTH + 2 }, (_, index) => ({
      ...structuredClone(template),
      key: `deep-${index}`,
    }));
    let layout = { type: "panel", key: "deep-0" };
    for (let index = 1; index < MAX_LAYOUT_DEPTH + 2; index += 1) {
      layout = standIn({
        type: "split",
        direction: "horizontal",
        children: [layout, { type: "panel", key: `deep-${index}` }],
      });
    }
    deep.workspace.layout = layout;
    expect(() => validatePortablePreset(deep)).toThrowError(
      expect.objectContaining({
        issues: expect.arrayContaining([expect.objectContaining({ code: "layout_too_deep" })]),
      })
    );
  });

  it("strictly rejects unknown modules and fields", () => {
    const portable = presetToPortable(storedPreset());
    portable.extra = true;
    portable.workspace.panels[0].moduleId = "unknown";
    expect(() => validatePortablePreset(portable)).toThrowError(
      expect.objectContaining({
        issues: expect.arrayContaining([
          expect.objectContaining({ code: "unknownField", path: "$.extra" }),
          expect.objectContaining({ code: "unknownModule" }),
        ]),
      })
    );
  });

  it("rejects inconsistent linked axes", () => {
    const portable = presetToPortable(storedPreset());
    const linked = portable.workspace.panels.filter((panel) => panel.axes.frequency?.linked);
    linked[1].axes.frequency.minHz += 10;
    expect(() => validatePortablePreset(portable)).toThrowError(
      expect.objectContaining({
        issues: expect.arrayContaining([
          expect.objectContaining({ code: "inconsistentLinkedAxis" }),
        ]),
      })
    );
  });

  it("has stable canonical serialization", () => {
    const portable = presetToPortable(storedPreset());
    const reordered = Object.fromEntries(Object.entries(portable).reverse());
    expect(serializePortablePreset(reordered)).toBe(serializePortablePreset(portable));
    expect(() => portableToStoredPreset(portable, "bad id")).toThrow(PortablePresetError);
  });

  it("derives Sharesets compatibility facets and a stable content hash", async () => {
    const portable = presetToPortable(storedPreset());
    const assessment = assessPortablePresetSharesetsPublication(portable);
    expect(assessment).toMatchObject({
      compatibility: {
        moduleIds: expect.arrayContaining(["levelMeter", "spectrum"]),
        dependencyIds: [],
        optionalCapabilities: ["glass"],
      },
      sharesetsPublication: { eligible: true, blockers: [] },
    });
    expect(await hashPortablePreset(portable)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});

it("preserves annotation choices and accepts legacy V1 documents", () => {
  const panelPresentation = {
    workspace: { hidePanelHeaders: true, hideAxesAndLabels: true },
    dock: { hideAxesAndLabels: true },
  };
  const portable = presetToPortable(storedPreset({ panelPresentation }));
  expect(portable.presentation.panelPresentation).toMatchObject({
    workspace: { hideAxesAndLabels: true },
    dock: { hideAxesAndLabels: true },
  });
  const legacy = structuredClone(portable);
  legacy.formatVersion = 1;
  for (const panel of legacy.workspace.panels) delete panel.controls.maxHold;
  delete legacy.presentation.panelPresentation;
  expect(
    portableToStoredPreset(validatePortablePreset(legacy), "legacy").panelPresentation
  ).toEqual({
    workspace: { hidePanelHeaders: false, hideAxesAndLabels: false },
    dock: { hideAxesAndLabels: false },
  });
  expect(portableToStoredPreset(portable, "round-trip").panelPresentation).toEqual(
    panelPresentation
  );
});

it("retains Dock frequency membership and local ranges through portable Presets", () => {
  const raw = storedPreset({
    dock: {
      enabled: true,
      edge: "bottom",
      height: 128,
      panelsById: { plot: { id: "plot", moduleId: "spectrum" } },
      panelOrder: ["plot"],
      panelSizesById: { plot: 300 },
      controlsByPanelId: {
        plot: { linkFrequencyViewport: false, spectrumXMinFreq: 80, spectrumXMaxFreq: 8000 },
      },
    },
  });
  const portable = presetToPortable(raw);
  const restored = portableToStoredPreset(portable, "roundtrip");
  expect(restored.dock.controlsByPanelId[restored.dock.panelOrder[0]]).toMatchObject({
    linkFrequencyViewport: false,
    spectrumXMinFreq: 80,
    spectrumXMaxFreq: 8000,
  });
});
