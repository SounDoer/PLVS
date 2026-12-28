/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

const TEST_PROFILE = {
  id: "test-profile",
  name: "Test profile",
  referenceLufs: -23,
  rules: [
    { metricId: "integrated", op: ">", value: -22.5, severity: "fail" },
    { metricId: "integrated", op: "<", value: -23.5, severity: "fail" },
    { metricId: "truePeak", op: ">", value: -1, severity: "fail" },
  ],
};

const TEST_PRESET = {
  id: "p1",
  name: "Preset",
  tree: { type: "leaf", tabs: ["levelMeter-1"], activeTab: "levelMeter-1" },
  panelsById: { "levelMeter-1": { id: "levelMeter-1", moduleId: "levelMeter" } },
  panelOrder: ["levelMeter-1"],
  panelControlsById: {},
  loudnessProfileActive: "profile:test-profile",
};

const LEGACY_CONFIGURATION = {
  app: "PLVS",
  kind: "configuration-profile",
  version: 1,
  settings: {},
  workspace: {},
  presets: { list: [] },
  themes: { themes: {} },
};

/** @param {{ tauri?: boolean, commandMocks?: any }} [options] */
async function importProfileModule({ tauri = false, commandMocks = {} } = {}) {
  vi.resetModules();
  vi.doMock("../ipc/env.js", () => ({ isTauri: () => tauri }));
  vi.doMock("../ipc/commands.js", () => ({
    exportProfileCommand: commandMocks.exportProfileCommand ?? vi.fn(),
    importProfileCommand: commandMocks.importProfileCommand ?? vi.fn(),
    resetProfileCommand: commandMocks.resetProfileCommand ?? vi.fn(),
  }));
  vi.doMock("@tauri-apps/plugin-process", () => ({
    relaunch: commandMocks.relaunch ?? vi.fn(async () => {}),
  }));
  vi.doMock("../runtime/coordination.js", () => ({
    prepareGlobalOperation:
      commandMocks.prepareGlobalOperation ?? vi.fn(async () => ({ id: "profile", issued: [] })),
    commitGlobalOperation: commandMocks.commitGlobalOperation ?? vi.fn(async () => {}),
    abortGlobalOperation: commandMocks.abortGlobalOperation ?? vi.fn(async () => {}),
  }));
  return import("./profile.js");
}

/** @param {{ commandMocks?: any, persistenceMocks: any }} options */
async function importProfileModuleWithPersistenceMocks({ commandMocks = {}, persistenceMocks }) {
  vi.resetModules();
  vi.doMock("../ipc/env.js", () => ({ isTauri: () => true }));
  vi.doMock("../ipc/commands.js", () => ({
    exportProfileCommand: commandMocks.exportProfileCommand ?? vi.fn(),
    importProfileCommand: commandMocks.importProfileCommand ?? vi.fn(),
    resetProfileCommand: commandMocks.resetProfileCommand ?? vi.fn(),
  }));
  vi.doMock("@tauri-apps/plugin-process", () => ({
    relaunch: commandMocks.relaunch ?? vi.fn(async () => {}),
  }));
  vi.doMock("../runtime/coordination.js", () => ({
    prepareGlobalOperation: vi.fn(async () => ({ id: "profile", issued: [] })),
    commitGlobalOperation: vi.fn(async () => {}),
    abortGlobalOperation: vi.fn(async () => {}),
  }));
  vi.doMock("./pluginStoreBackend.js", () => persistenceMocks);
  vi.doMock("./index.js", async (importOriginal) => ({
    .../** @type {typeof import("./index.js")} */ (await importOriginal()),
    flushPersistence: persistenceMocks.flushPersistence,
  }));
  return import("./profile.js");
}

describe("profile API", () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    // Resetting the module cache alone leaves doMock registrations active.
    vi.doUnmock("./index.js");
    vi.doUnmock("./pluginStoreBackend.js");
    vi.doUnmock("../ipc/env.js");
    vi.doUnmock("../ipc/commands.js");
    vi.doUnmock("@tauri-apps/plugin-process");
    vi.doUnmock("../runtime/coordination.js");
    vi.resetModules();
  });

  it("preserves Mixes on legacy imports, replaces them on v3 import and clears them on reset", async () => {
    const { importProfile, exportProfile, resetProfile } = await importProfileModule();
    const mix = {
      id: "mix-10000000-0000-4000-8000-000000000000",
      name: "Desk",
      members: [{ id: "app-" + "1".repeat(32), label: "Player" }],
    };
    const saved = {
      ...LEGACY_CONFIGURATION,
      version: 3,
      sourceMixes: { list: [mix] },
      captureDeviceId: mix.id,
    };
    await importProfile(saved);
    expect(await exportProfile()).toMatchObject({
      sourceMixes: saved.sourceMixes,
      captureDeviceId: mix.id,
    });
    await importProfile(LEGACY_CONFIGURATION);
    expect((await exportProfile()).sourceMixes).toEqual(saved.sourceMixes);
    await importProfile({ ...saved, captureDeviceId: "default", sourceMixes: { list: [] } });
    expect((await exportProfile()).sourceMixes.list).toEqual([]);
    await importProfile(saved);
    await resetProfile();
    expect((await exportProfile()).sourceMixes.list).toEqual([]);
  });
  it("exports a browser/dev profile from domain stores", async () => {
    const { settingsStore, workspaceStore, presetsStore, themesStore } = await import("./index.js");
    settingsStore.patch({ referenceLufs: -23 });
    workspaceStore.patch({ panelOrder: [] });
    presetsStore.patch({ list: [], activeId: null });
    themesStore.patch({ themes: {}, order: [] });
    localStorage.setItem("plvs.captureDeviceId", "out:4");

    const { exportProfile } = await importProfileModule({ tauri: false });
    const profile = await exportProfile();

    expect(profile).toMatchObject({
      app: "PLVS",
      kind: "configuration-profile",
      version: 3,
      sourceMixes: { list: [] },
      settings: { referenceLufs: -23 },
      workspace: { panelOrder: [] },
      presets: { list: [], activeId: null },
      themes: { themes: {}, order: [] },
      captureDeviceId: "out:4",
    });
  });

  it("imports a browser/dev profile by replacing stores", async () => {
    const { importProfile } = await importProfileModule({ tauri: false });
    localStorage.setItem("plvs:workspace", JSON.stringify({ stale: true }));
    await importProfile({
      app: "PLVS",
      kind: "configuration-profile",
      version: 1,
      settings: {
        referenceLufs: -18,
        loudnessProfiles: { active: "profile:test-profile", profiles: [TEST_PROFILE] },
      },
      workspace: { panelOrder: ["x"] },
      presets: {
        list: [{ ...TEST_PRESET, loudnessProfileActive: "profile:missing" }],
        activeId: "p1",
      },
      themes: { themes: {}, order: [] },
      captureDeviceId: "in:2",
    });
    const { settingsStore, workspaceStore, presetsStore } = await import("./index.js");
    expect(settingsStore.read()).toMatchObject({ referenceLufs: -18 });
    expect(workspaceStore.read()).toEqual({ panelOrder: ["x"], version: 1 });
    expect(presetsStore.read()).toEqual({
      list: [{ ...TEST_PRESET, loudnessProfileActive: "off" }],
      activeId: "p1",
      version: 1,
    });
    expect(localStorage.getItem("plvs.captureDeviceId")).toBe("in:2");
  });

  it("round-trips flat loudness profiles through browser export and import", async () => {
    const { exportProfile, importProfile } = await importProfileModule({ tauri: false });
    const { settingsStore, presetsStore } = await import("./index.js");
    const loudnessProfiles = {
      active: "profile:test-profile",
      profiles: [TEST_PROFILE],
    };
    settingsStore.patch({ loudnessProfiles });
    presetsStore.patch({ list: [TEST_PRESET], activeId: "p1" });

    const exported = await exportProfile();
    settingsStore.reset();
    presetsStore.reset();
    await importProfile(exported);

    expect(settingsStore.read().loudnessProfiles).toEqual(loudnessProfiles);
    expect(presetsStore.read()).toEqual({ list: [TEST_PRESET], activeId: "p1", version: 1 });
  });

  it("resets every browser persistence domain", async () => {
    const { settingsStore, workspaceStore, presetsStore, themesStore } = await import("./index.js");
    settingsStore.patch({
      loudnessProfiles: {
        active: "profile:test-profile",
        profiles: [TEST_PROFILE],
      },
    });
    workspaceStore.patch({ panelOrder: ["levelMeter-1"] });
    presetsStore.patch({ list: [TEST_PRESET], activeId: "p1" });
    themesStore.patch({
      themes: { custom: { id: "custom", name: "Custom" } },
      order: ["custom"],
    });
    const { resetProfile } = await importProfileModule({ tauri: false });

    localStorage.setItem("plvs.captureDeviceId", "stale");
    await resetProfile();
    expect(localStorage.getItem("plvs.captureDeviceId")).toBeNull();

    expect(settingsStore.read()).toEqual({});
    expect(workspaceStore.read()).toEqual({});
    expect(presetsStore.read()).toEqual({});
    expect(themesStore.read()).toEqual({});
  });

  it("uses Rust commands under Tauri", async () => {
    const revisions = { collections: { preset: 1 }, items: { preset: { a: 1 } } };
    const commandMocks = {
      exportProfileCommand: vi.fn(async () => ({
        settings: { referenceLufs: -20 },
        libraryRevisions: revisions,
      })),
      importProfileCommand: vi.fn(async () => {}),
      resetProfileCommand: vi.fn(async () => {}),
    };
    const { exportProfile, importProfile, resetProfile, reloadAfterProfileChange } =
      await importProfileModule({ tauri: true, commandMocks });

    expect(await exportProfile()).toMatchObject({ settings: { referenceLufs: -20 } });
    await importProfile(LEGACY_CONFIGURATION);
    await reloadAfterProfileChange();
    await resetProfile();

    expect(commandMocks.exportProfileCommand).toHaveBeenCalled();
    expect(commandMocks.importProfileCommand).toHaveBeenCalledWith(
      expect.objectContaining({ app: "PLVS", kind: "configuration-profile" }),
      revisions
    );
    expect(commandMocks.resetProfileCommand).toHaveBeenCalled();
  });

  it("aborts when preparation flushes a peer save after the Library review", async () => {
    const operation = { id: "import", issued: [] };
    let current = { collections: { preset: 0 }, items: { preset: {} } };
    const abortGlobalOperation = vi.fn();
    const commandMocks = {
      exportProfileCommand: vi.fn(async () => ({
        ...LEGACY_CONFIGURATION,
        libraryRevisions: current,
      })),
      prepareGlobalOperation: vi.fn(async () => {
        current = { collections: { preset: 1 }, items: { preset: { peer: 1 } } };
        return operation;
      }),
      abortGlobalOperation,
      importProfileCommand: vi.fn(async (_, expected) => {
        if (expected.collections.preset !== current.collections.preset)
          return Promise.reject("configurationLibraryChanged");
      }),
    };
    const { readProfileForReview, exportProfile, importProfile, configurationRestartPending } =
      await importProfileModule({ tauri: true, commandMocks });
    const { libraryRevisions: reviewed } = await readProfileForReview();
    expect(await exportProfile()).not.toHaveProperty("libraryRevisions");
    await expect(importProfile(LEGACY_CONFIGURATION, reviewed)).rejects.toBe(
      "configurationLibraryChanged"
    );
    expect(abortGlobalOperation).toHaveBeenCalledWith(operation);
    expect(configurationRestartPending()).toBe(false);
    const retry = await readProfileForReview();
    await importProfile(LEGACY_CONFIGURATION, retry.libraryRevisions);
    expect(configurationRestartPending()).toBe(true);
  });

  it("flushes frontend plugin-store writes before Tauri export reads the store file", async () => {
    const commandMocks = {
      exportProfileCommand: vi.fn(async () => ({ presets: { list: [], activeId: null } })),
    };
    const persistenceMocks = {
      createPluginStoreBackend: vi.fn(() => ({
        get: vi.fn(() => null),
        set: vi.fn(),
        remove: vi.fn(),
        subscribe: vi.fn(() => () => {}),
      })),
      flushPersistence: vi.fn(async () => {}),
      suspendPluginStorePersistence: vi.fn(),
    };
    const { exportProfile } = await importProfileModuleWithPersistenceMocks({
      commandMocks,
      persistenceMocks,
    });

    let release = () => {};
    const pending = new Promise((resolve) => {
      release = () => resolve(undefined);
    });
    persistenceMocks.flushPersistence.mockReturnValueOnce(pending);
    const exporting = exportProfile();
    await Promise.resolve();
    const early = commandMocks.exportProfileCommand.mock.calls.length;
    release();
    await exporting;
    expect(early).toBe(0);

    expect(persistenceMocks.flushPersistence).toHaveBeenCalledBefore(
      commandMocks.exportProfileCommand
    );
  });

  it("restarts the desktop app after profile changes so Rust re-injects fresh state", async () => {
    const relaunch = vi.fn(async () => {});
    const { reloadAfterProfileChange } = await importProfileModule({
      tauri: true,
      commandMocks: { relaunch },
    });

    await reloadAfterProfileChange();

    expect(relaunch).toHaveBeenCalledTimes(1);
  });

  it("re-prepares after peer shutdown fails without applying the configuration twice", async () => {
    const first = { id: "profile", issued: [{ instanceId: "peer" }] };
    const retry = { id: "retry", issued: [{ instanceId: "peer" }] };
    const mocks = {
      prepareGlobalOperation: vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(retry),
      commitGlobalOperation: vi
        .fn()
        .mockRejectedValueOnce(new Error("peer failed"))
        .mockResolvedValueOnce(undefined),
      abortGlobalOperation: vi.fn(async () => {}),
      importProfileCommand: vi.fn(async () => {}),
      relaunch: vi.fn(async () => {}),
    };
    const { configurationRestartPending, importProfile, reloadAfterProfileChange, resetProfile } =
      await importProfileModule({ tauri: true, commandMocks: mocks });
    await importProfile(LEGACY_CONFIGURATION);

    await expect(reloadAfterProfileChange()).rejects.toThrow("peer failed");
    expect(configurationRestartPending()).toBe(true);
    expect(mocks.abortGlobalOperation).toHaveBeenCalledWith(first);
    await expect(resetProfile()).rejects.toThrow("Finish the current configuration change");

    await reloadAfterProfileChange();

    expect(mocks.commitGlobalOperation).toHaveBeenLastCalledWith(retry);
    expect(mocks.importProfileCommand).toHaveBeenCalledTimes(1);
    expect(mocks.relaunch).toHaveBeenCalledTimes(1);
    expect(configurationRestartPending()).toBe(false);
  });

  it("retries only relaunch after peers already closed", async () => {
    const mocks = {
      commitGlobalOperation: vi.fn(async () => {}),
      resetProfileCommand: vi.fn(async () => {}),
      relaunch: vi
        .fn()
        .mockRejectedValueOnce(new Error("launch failed"))
        .mockResolvedValueOnce(undefined),
    };
    const {
      configurationRestartStatus,
      subscribeConfigurationRestart,
      resetProfile,
      reloadAfterProfileChange,
    } = await importProfileModule({ tauri: true, commandMocks: mocks });
    const phases = [];
    const unsubscribe = subscribeConfigurationRestart(() =>
      phases.push(configurationRestartStatus())
    );
    await resetProfile();

    await expect(reloadAfterProfileChange()).rejects.toThrow("launch failed");
    expect(configurationRestartStatus()).toBe("required");
    await reloadAfterProfileChange();

    expect(mocks.commitGlobalOperation).toHaveBeenCalledTimes(1);
    expect(mocks.resetProfileCommand).toHaveBeenCalledTimes(1);
    expect(mocks.relaunch).toHaveBeenCalledTimes(2);
    expect(configurationRestartStatus()).toBeNull();
    expect(phases).toEqual(["required", "restarting", "required", "restarting", null]);
    unsubscribe();
  });

  it("falls back to webview reload outside Tauri", async () => {
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      value: { reload },
      writable: true,
      configurable: true,
    });
    const { reloadAfterProfileChange } = await importProfileModule({ tauri: false });

    await reloadAfterProfileChange();

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("rejects an incomplete configuration before stopping workbenches or writing", async () => {
    const prepareGlobalOperation = vi.fn();
    const importProfileCommand = vi.fn();
    const { importProfile } = await importProfileModule({
      tauri: true,
      commandMocks: { prepareGlobalOperation, importProfileCommand },
    });
    await expect(
      importProfile({ app: "PLVS", kind: "configuration-profile", version: 2 })
    ).rejects.toThrow("configuration is incomplete");
    expect(prepareGlobalOperation).not.toHaveBeenCalled();
    expect(importProfileCommand).not.toHaveBeenCalled();
  });
});
