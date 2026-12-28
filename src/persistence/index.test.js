/** @vitest-environment jsdom */
// src/persistence/index.test.js
import { afterEach, describe, expect, it } from "vitest";
import {
  settingsStore,
  sourceMixesStore,
  workspaceStore,
  presetsStore,
  themesStore,
  WORKSPACE_DOMAIN_VERSION,
  PRESETS_DOMAIN_VERSION,
  exportAll,
  flushPersistence,
  resetAll,
} from "./index.js";

describe("persistence index", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("settingsStore persists under plvs:settings", () => {
    settingsStore.patch({ referenceLufs: -23 });
    expect(JSON.parse(localStorage.getItem("plvs:settings"))).toEqual({ referenceLufs: -23 });
  });

  it("migrates the legacy panel opacity setting to surface opacity", () => {
    localStorage.setItem("plvs:settings", JSON.stringify({ panelOpacity: 72 }));

    expect(settingsStore.read()).toEqual({ surfaceOpacity: 72 });
    expect(settingsStore.export()).not.toHaveProperty("panelOpacity");
  });

  it("normalizes the removed TEN dialogue engine to FireRed", () => {
    localStorage.setItem("plvs:settings", JSON.stringify({ dialogueVadEngine: "ten" }));

    expect(settingsStore.read()).toEqual({ dialogueVadEngine: "firered" });
    expect(settingsStore.export()).toEqual({ dialogueVadEngine: "firered" });
  });

  it("workspaceStore persists under plvs:workspace", () => {
    workspaceStore.patch({ visibleModules: ["levelMeter"] });
    expect(JSON.parse(localStorage.getItem("plvs:workspace"))).toEqual({
      visibleModules: ["levelMeter"],
      version: WORKSPACE_DOMAIN_VERSION,
    });
  });

  it("presetsStore persists under plvs:presets", () => {
    presetsStore.patch({ list: [], activeId: null });
    expect(JSON.parse(localStorage.getItem("plvs:presets"))).toEqual({
      list: [],
      activeId: null,
      version: PRESETS_DOMAIN_VERSION,
    });
  });

  it("migrates legacy panel opacity in preset snapshots", () => {
    localStorage.setItem(
      "plvs:presets",
      JSON.stringify({ list: [{ id: "p1", name: "Legacy", panelOpacity: 41 }] })
    );

    expect(presetsStore.read().list[0]).toEqual({
      id: "p1",
      name: "Legacy",
      surfaceOpacity: 41,
    });
  });

  it("notifies same-window subscribers on patch", () => {
    let calls = 0;
    const unsubscribe = presetsStore.subscribe(() => {
      calls += 1;
    });

    presetsStore.patch({ list: [], activeId: null });

    unsubscribe();
    expect(calls).toBe(1);
  });

  it("does not notify settings subscribers for same-window patch", () => {
    let calls = 0;
    const unsubscribe = settingsStore.subscribe(() => {
      calls += 1;
    });

    settingsStore.patch({ referenceLufs: -18 });

    unsubscribe();
    expect(calls).toBe(0);
  });

  it("themesStore persists under plvs:themes", () => {
    themesStore.patch({ themes: {}, order: [] });
    expect(JSON.parse(localStorage.getItem("plvs:themes"))).toEqual({
      themes: {},
      order: [],
    });
  });

  it("workspaceStore strips old preset fields", () => {
    localStorage.setItem(
      "plvs:workspace",
      JSON.stringify({
        visibleModules: ["levelMeter"],
        activePresetId: "lls",
        customPresets: [{ id: "x" }],
      })
    );
    expect(workspaceStore.export()).toEqual({
      visibleModules: ["levelMeter"],
      version: WORKSPACE_DOMAIN_VERSION,
    });
  });

  it("exportAll returns all domains keyed by name", () => {
    settingsStore.patch({ referenceLufs: -23 });
    workspaceStore.patch({ visibleModules: ["levelMeter"] });
    presetsStore.patch({ list: [], activeId: null });
    themesStore.patch({ themes: {}, order: [] });
    expect(exportAll()).toEqual({
      sourceMixes: {},
      settings: { referenceLufs: -23 },
      workspace: { visibleModules: ["levelMeter"], version: WORKSPACE_DOMAIN_VERSION },
      presets: { list: [], activeId: null, version: PRESETS_DOMAIN_VERSION },
      themes: { themes: {}, order: [] },
    });
  });

  it("lands pending workspace writes on pagehide", () => {
    try {
      workspaceStore.patchCoalesced({ zoom: 42 });
      expect(localStorage.getItem("plvs:workspace")).toBeNull();
      window.dispatchEvent(new Event("pagehide"));
      expect(JSON.parse(localStorage.getItem("plvs:workspace")).zoom).toBe(42);
    } finally {
      workspaceStore.reset();
    }
  });

  it("flushPersistence lands pending domain writes before it resolves", async () => {
    workspaceStore.patchCoalesced({ visibleModules: ["spectrum"] });
    expect(localStorage.getItem("plvs:workspace")).toBeNull();

    await flushPersistence();

    expect(JSON.parse(localStorage.getItem("plvs:workspace"))).toEqual({
      visibleModules: ["spectrum"],
      version: WORKSPACE_DOMAIN_VERSION,
    });
  });

  it("turns the legacy Spectrogram grid off once in Workspace controls", () => {
    localStorage.setItem(
      "plvs:workspace",
      JSON.stringify({
        panelsById: { a: { moduleId: "spectrogram" }, b: { moduleId: "spectrogram" } },
        panelControlsById: {
          a: { spectrogram3dFloor: true, spectrumSpeedPercent: 10 },
          b: { spectrogram3dFloor: false },
        },
      })
    );

    expect(workspaceStore.read()).toMatchObject({
      version: WORKSPACE_DOMAIN_VERSION,
      panelControlsById: {
        a: { spectrogram3dFloor: false, spectrumSpeedPercent: 10 },
        b: { spectrogram3dFloor: false },
      },
    });

    workspaceStore.patch({
      panelControlsById: { a: { spectrogram3dFloor: true }, b: { spectrogram3dFloor: false } },
    });
    expect(workspaceStore.read().panelControlsById.a.spectrogram3dFloor).toBe(true);
  });

  it("turns the legacy Spectrogram grid off once in every saved Preset", () => {
    localStorage.setItem(
      "plvs:presets",
      JSON.stringify({
        list: [
          {
            id: "legacy",
            name: "Legacy",
            panelControlsById: {
              a: { spectrogram3dFloor: true },
              b: { spectrumSpeedPercent: 20 },
            },
          },
        ],
      })
    );

    const migrated = presetsStore.read();
    expect(migrated.version).toBe(PRESETS_DOMAIN_VERSION);
    expect(migrated.list[0].panelControlsById).toEqual({
      a: { spectrogram3dFloor: false },
      b: { spectrumSpeedPercent: 20, spectrogram3dFloor: false },
    });

    presetsStore.patch({
      list: [
        {
          ...migrated.list[0],
          panelControlsById: { a: { spectrogram3dFloor: true } },
        },
      ],
    });
    expect(presetsStore.read().list[0].panelControlsById.a.spectrogram3dFloor).toBe(true);
  });

  it("resetAll clears all domains", () => {
    settingsStore.patch({ referenceLufs: -23 });
    workspaceStore.patch({ visibleModules: ["levelMeter"] });
    presetsStore.patch({ list: [], activeId: null });
    themesStore.patch({ themes: {}, order: [] });
    sourceMixesStore.patch({ list: [{ id: "mix" }] });
    expect(localStorage.getItem("plvs:sourceMixes")).not.toBeNull();
    resetAll();
    expect(localStorage.getItem("plvs:sourceMixes")).toBeNull();
    expect(localStorage.getItem("plvs:settings")).toBeNull();
    expect(localStorage.getItem("plvs:workspace")).toBeNull();
    expect(localStorage.getItem("plvs:presets")).toBeNull();
    expect(localStorage.getItem("plvs:themes")).toBeNull();
  });
});
