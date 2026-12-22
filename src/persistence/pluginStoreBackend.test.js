/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const saved = [];
const storeSet = vi.fn(async (k, v) => saved.push([k, v]));
const storeSave = vi.fn(async () => {});
const storeDelete = vi.fn(async (k) => saved.push(["__delete__", k]));
const storeGet = vi.fn(/** @type {(key: string) => Promise<unknown>} */ (async () => null));
vi.mock("@tauri-apps/plugin-store", () => ({
  Store: {
    load: vi.fn(async () => ({
      set: storeSet,
      save: storeSave,
      delete: storeDelete,
      get: storeGet,
    })),
  },
}));

describe("pluginStoreBackend", () => {
  beforeEach(() => {
    vi.resetModules();
    saved.length = 0;
    storeSet.mockReset().mockImplementation(async (k, v) => saved.push([k, v]));
    storeSave.mockReset().mockImplementation(async () => {});
    storeDelete.mockReset().mockImplementation(async (k) => saved.push(["__delete__", k]));
    storeGet.mockReset().mockImplementation(async () => null);
    globalThis.window = /** @type {typeof globalThis.window} */ (globalThis.window || {});
    window.__PLVS_INITIAL_STATE__ = {
      "plvs:settings": { referenceLufs: -20 },
      "plvs:presets": { list: [], activeId: null },
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    delete window.__PLVS_INITIAL_STATE__;
    delete document.documentElement.dataset.surface;
    vi.clearAllMocks();
  });

  // Dock accessory webviews have no store permission (src-tauri/capabilities), so a write there
  // lands in that webview's cache only and its flush fails silently. Development makes it loud.
  it("refuses writes from a Dock accessory surface in development", async () => {
    document.documentElement.dataset.surface = "dock-editor";
    const { createPluginStoreBackend } = await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();

    expect(() => backend.set("plvs:settings", { referenceLufs: -8 })).toThrow(/dock-editor/);
    expect(() => backend.remove("plvs:presets")).toThrow(/dock-editor/);
    expect(backend.get("plvs:settings")).toEqual({ referenceLufs: -20 });
    expect(backend.get("plvs:presets")).toEqual({ list: [], activeId: null });
    await backend.flush();
    expect(saved).toEqual([]);
  });

  it("keeps writes from the main surface", async () => {
    const { createPluginStoreBackend } = await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();

    backend.set("plvs:settings", { referenceLufs: -8 });
    await backend.flush();
    expect(saved).toContainEqual(["plvs:settings", { referenceLufs: -8 }]);
  });

  it("get reads synchronously from the injected initial state", async () => {
    const { createPluginStoreBackend } = await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();
    expect(backend.get("plvs:settings")).toEqual({ referenceLufs: -20 });
    expect(backend.get("plvs:presets")).toEqual({ list: [], activeId: null });
    expect(backend.get("plvs:workspace")).toBeNull();
  });

  // "Reads never hit disk" is what makes a stale seed dangerous rather than merely wrong: the
  // cache is authoritative, so anything that moved the file on since boot is invisible to reads
  // and the next write persists the older copy over it. That is the shape of the data loss on
  // 2026-09-06 (see docs/pitfalls.md), so pin it rather than leave the design comment
  // as the only record.
  it("reads never hit disk, so a store change made outside the backend is invisible", async () => {
    const { createPluginStoreBackend } = await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();
    // Someone else moved the file on after the seed was taken.
    storeGet.mockImplementation(async (key) =>
      key === "plvs:settings" ? { referenceLufs: -8 } : null
    );
    // A write opens the store, so the backend now holds a handle it could have read through.
    backend.set("plvs:presets", { list: [], activeId: null });
    await backend.flush();

    expect(backend.get("plvs:settings")).toEqual({ referenceLufs: -20 });
    expect(storeGet).not.toHaveBeenCalled();
  });

  it("set updates the cache synchronously and schedules an async persist", async () => {
    vi.useFakeTimers();
    const { createPluginStoreBackend } = await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();
    backend.set("plvs:presets", { list: [{ id: "p1", name: "Preset" }], activeId: "p1" });
    expect(backend.get("plvs:presets")).toEqual({
      list: [{ id: "p1", name: "Preset" }],
      activeId: "p1",
    }); // sync
    await vi.advanceTimersByTimeAsync(250); // let the trailing flush run
    expect(saved).toContainEqual([
      "plvs:presets",
      { list: [{ id: "p1", name: "Preset" }], activeId: "p1" },
    ]);
  });

  it("coalesces a burst of set() calls into a single save", async () => {
    vi.useFakeTimers();
    const { createPluginStoreBackend } = await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();
    for (let i = 0; i < 20; i++) {
      backend.set("plvs:settings", { referenceLufs: -20 + i });
    }
    await vi.advanceTimersByTimeAsync(250);
    expect(storeSave).toHaveBeenCalledTimes(1);
    const settingsWrites = saved.filter(([k]) => k === "plvs:settings");
    expect(settingsWrites).toEqual([["plvs:settings", { referenceLufs: -1 }]]);
  });

  it("remove clears the cache and schedules a delete", async () => {
    vi.useFakeTimers();
    const { createPluginStoreBackend } = await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();
    backend.remove("plvs:settings");
    expect(backend.get("plvs:settings")).toBeNull();
    await vi.advanceTimersByTimeAsync(250);
    expect(saved).toContainEqual(["__delete__", "plvs:settings"]);
  });

  it("can suspend queued persistence before profile import/reset", async () => {
    vi.useFakeTimers();
    const { createPluginStoreBackend, suspendPluginStorePersistence } =
      await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();
    backend.set("plvs:settings", { referenceLufs: -18 });
    suspendPluginStorePersistence();

    await vi.advanceTimersByTimeAsync(250);
    expect(saved).not.toContainEqual(["plvs:settings", { referenceLufs: -18 }]);

    backend.set("plvs:settings", { referenceLufs: -12 });
    await vi.advanceTimersByTimeAsync(250);
    expect(saved).not.toContainEqual(["plvs:settings", { referenceLufs: -12 }]);
  });

  it("flushes pending persistence before authoritative profile export", async () => {
    const { createPluginStoreBackend, flushPluginStorePersistence } =
      await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();
    backend.set("plvs:presets", { list: [{ id: "p1", name: "Preset" }], activeId: "p1" });

    await flushPluginStorePersistence();

    expect(saved).toContainEqual([
      "plvs:presets",
      { list: [{ id: "p1", name: "Preset" }], activeId: "p1" },
    ]);
  });

  it("backend.flush() forces the pending batch to run immediately", async () => {
    const { createPluginStoreBackend } = await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();
    backend.set("plvs:settings", { referenceLufs: -18 });
    await backend.flush();
    expect(saved).toContainEqual(["plvs:settings", { referenceLufs: -18 }]);
  });

  it("backend.flush() waits for both set operations and save()", async () => {
    /** @type {() => void} */
    let releaseSet;
    /** @type {() => void} */
    let releaseSave;
    storeSet.mockImplementationOnce(
      () => new Promise((resolve) => (releaseSet = () => resolve(undefined)))
    );
    storeSave.mockImplementationOnce(
      () => new Promise((resolve) => (releaseSave = () => resolve(undefined)))
    );
    const { createPluginStoreBackend } = await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();
    backend.set("plvs:settings", { referenceLufs: -17 });

    let settled = false;
    const flushing = backend.flush().then(() => (settled = true));
    await vi.waitFor(() => expect(releaseSet).toBeTypeOf("function"));
    expect(storeSave).not.toHaveBeenCalled();
    expect(settled).toBe(false);

    releaseSet();
    await vi.waitFor(() => expect(releaseSave).toBeTypeOf("function"));
    expect(settled).toBe(false);

    releaseSave();
    await flushing;
    expect(settled).toBe(true);
  });

  it("retries the failed batch even when there are no more edits", async () => {
    const failure = new Error("disk full");
    storeSave.mockRejectedValueOnce(failure);
    const { createPluginStoreBackend } = await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();
    backend.set("plvs:settings", { referenceLufs: -16 });
    backend.remove("plvs:presets");

    await expect(backend.flush()).rejects.toBe(failure);
    expect(storeSave).toHaveBeenCalledTimes(1);

    await expect(backend.flush()).resolves.toBeUndefined();
    expect(storeSave).toHaveBeenCalledTimes(2);
    expect(storeSet).toHaveBeenLastCalledWith("plvs:settings", { referenceLufs: -16 });
    expect(storeDelete).toHaveBeenCalledTimes(2);
  });

  it("keeps the newer operation when a key is changed during a failed flush", async () => {
    const failure = new Error("disk full");
    /** @type {() => void} */
    let failSave;
    storeSave.mockImplementationOnce(
      () => new Promise((_, reject) => (failSave = () => reject(failure)))
    );
    const { createPluginStoreBackend } = await import("./pluginStoreBackend.js");
    const backend = createPluginStoreBackend();
    backend.remove("plvs:settings");

    const firstFlush = backend.flush();
    await vi.waitFor(() => expect(failSave).toBeTypeOf("function"));
    backend.set("plvs:settings", { referenceLufs: -15 });
    failSave();
    await expect(firstFlush).rejects.toBe(failure);
    await backend.flush();

    expect(storeDelete).toHaveBeenCalledTimes(1);
    expect(storeSave).toHaveBeenCalledTimes(2);
    expect(storeSet).toHaveBeenLastCalledWith("plvs:settings", { referenceLufs: -15 });
  });
});
