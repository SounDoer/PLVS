/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useConfigurationProfileActions } from "./useConfigurationProfileActions.js";

const mocks = vi.hoisted(() => ({
  isTauri: vi.fn(() => false),
  exportProfile: vi.fn(),
  readProfileForReview: vi.fn(),
  importProfile: vi.fn(),
  resetProfile: vi.fn(),
  reloadAfterProfileChange: vi.fn(),
  configurationRestartPending: vi.fn(() => false),
  pickConfigurationProfileFile: vi.fn(),
  saveConfigurationProfileFile: vi.fn(),
  readProfileFile: vi.fn(),
  writeProfileFile: vi.fn(),
}));

vi.mock("../ipc/env.js", () => ({ isTauri: mocks.isTauri }));
vi.mock("../ipc/fileDialog.js", () => ({
  pickConfigurationProfileFile: mocks.pickConfigurationProfileFile,
  saveConfigurationProfileFile: mocks.saveConfigurationProfileFile,
}));
vi.mock("../ipc/commands.js", () => ({
  readProfileFile: mocks.readProfileFile,
  writeProfileFile: mocks.writeProfileFile,
}));
vi.mock("../persistence/profile.js", () => ({
  configurationRestartPending: mocks.configurationRestartPending,
  subscribeConfigurationRestart: () => () => {},
  exportProfile: mocks.exportProfile,
  readProfileForReview: mocks.readProfileForReview,
  importProfile: mocks.importProfile,
  reloadAfterProfileChange: mocks.reloadAfterProfileChange,
  resetProfile: mocks.resetProfile,
}));

function deferred() {
  /** @type {(value?: any) => void} */
  let resolve;
  const promise = new Promise((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

const legacy = {
  app: "PLVS",
  kind: "configuration-profile",
  version: 2,
  settings: {},
  workspace: {},
  presets: { list: [] },
  themes: { themes: {} },
};
const revisions = { collections: { sourceMix: 2 }, items: { sourceMix: { studio: 1 } } };
const current = { ...legacy, version: 3, sourceMixes: { list: [{ name: "Studio" }] } };

describe("useConfigurationProfileActions", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset?.();
    mocks.exportProfile.mockResolvedValue(current);
    mocks.readProfileForReview.mockResolvedValue({ profile: current, libraryRevisions: revisions });
    mocks.isTauri.mockReturnValue(false);
    mocks.configurationRestartPending.mockReturnValue(false);
  });

  it("exports a desktop profile to the selected file", async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.exportProfile.mockResolvedValue({
      app: "PLVS",
      kind: "configuration-profile",
      version: 1,
      settings: { referenceLufs: -18 },
    });
    mocks.saveConfigurationProfileFile.mockResolvedValue("C:\\profile.plvsconfig");
    mocks.writeProfileFile.mockResolvedValue(undefined);
    const { result } = renderHook(() => useConfigurationProfileActions());

    await act(async () => {
      await result.current.exportConfiguration();
    });

    expect(mocks.saveConfigurationProfileFile).toHaveBeenCalledWith(
      "plvs-configuration.plvsconfig"
    );
    expect(mocks.writeProfileFile).toHaveBeenCalledWith(
      "C:\\profile.plvsconfig",
      expect.stringContaining('"referenceLufs": -18')
    );
    expect(result.current.configurationStatus).toBe("Configuration exported");
    expect(result.current.configurationBusy).toBe(false);
  });

  it("does not present configuration actions as busy while the save dialog is open", async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.exportProfile.mockResolvedValue({
      app: "PLVS",
      kind: "configuration-profile",
      version: 1,
    });
    const saveDialog = deferred();
    mocks.saveConfigurationProfileFile.mockReturnValue(saveDialog.promise);
    const { result } = renderHook(() => useConfigurationProfileActions());

    let operation;
    await act(async () => {
      operation = result.current.exportConfiguration();
      await Promise.resolve();
    });

    expect(result.current.configurationBusy).toBe(false);

    await act(async () => {
      saveDialog.resolve(null);
      await operation;
    });
  });

  it("reports import as desktop-only outside Tauri", async () => {
    const { result } = renderHook(() => useConfigurationProfileActions());

    await act(async () => {
      await result.current.importConfiguration();
    });

    expect(result.current.configurationStatus).toBe("Import is available in the desktop app");
    expect(result.current.configurationBusy).toBe(false);
  });

  it("imports a selected desktop profile and reloads", async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.pickConfigurationProfileFile.mockResolvedValue("C:\\profile.plvsconfig");
    mocks.readProfileFile.mockResolvedValue(JSON.stringify(legacy));
    mocks.importProfile.mockResolvedValue(undefined);
    const { result } = renderHook(() => useConfigurationProfileActions());

    await act(async () => {
      await result.current.importConfiguration();
    });

    expect(result.current.configurationReview.current.Mixes).toBe(1);
    expect(result.current.configurationReview.backup.Mixes).toBeNull();
    expect(mocks.importProfile).not.toHaveBeenCalled();
    const id = result.current.configurationReview.id;
    await act(async () => {
      await Promise.all([
        result.current.decideConfigurationImport(id, true),
        result.current.decideConfigurationImport(id, true),
      ]);
    });
    await waitFor(() => {
      expect(mocks.importProfile).toHaveBeenCalledOnce();
      expect(mocks.importProfile).toHaveBeenCalledWith(
        expect.objectContaining({ version: 2 }),
        revisions
      );
      expect(mocks.reloadAfterProfileChange).toHaveBeenCalledTimes(1);
      expect(result.current.configurationBusy).toBe(false);
    });
  });

  it("imports the reviewed v3 file once even if the selected path later changes", async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.pickConfigurationProfileFile.mockResolvedValue("backup.plvsconfig");
    mocks.readProfileFile.mockResolvedValue(
      JSON.stringify({ ...current, sourceMixes: { list: [] } })
    );
    const { result } = renderHook(() => useConfigurationProfileActions());
    await act(async () => result.current.importConfiguration());
    const review = result.current.configurationReview;
    expect(review.backup.Mixes).toBe(0);
    mocks.readProfileFile.mockResolvedValue(JSON.stringify(legacy));
    await act(async () => result.current.decideConfigurationImport(review.id, true));
    expect(mocks.readProfileFile).toHaveBeenCalledOnce();
    expect(mocks.importProfile).toHaveBeenCalledWith(
      expect.objectContaining({ version: 3, sourceMixes: { list: [] } }),
      revisions
    );
    expect(mocks.reloadAfterProfileChange).toHaveBeenCalledOnce();
  });

  it("does not apply cancelled, stale, incomplete or superseded reviews", async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.pickConfigurationProfileFile.mockResolvedValue("backup.plvsconfig");
    mocks.readProfileFile
      .mockResolvedValueOnce(JSON.stringify({ ...legacy, version: 3 }))
      .mockResolvedValue(JSON.stringify({ ...current, sourceMixes: { list: [] } }));
    const { result, rerender } = renderHook(
      (open) => useConfigurationProfileActions(undefined, open),
      { initialProps: true }
    );
    const choose = () => act(async () => result.current.importConfiguration());
    const decide = (id, yes) => act(async () => result.current.decideConfigurationImport(id, yes));
    await choose();
    expect(result.current.configurationReview).toBeNull();
    await choose();
    const first = result.current.configurationReview;
    expect(first.backup.Mixes).toBe(0);
    await decide(first.id, false);
    expect(result.current.configurationReview).toBeNull();
    await choose();
    await decide(first.id, true);
    mocks.exportProfile.mockResolvedValueOnce({
      ...current,
      sourceMixes: { list: [{ name: "New" }] },
    });
    await decide(result.current.configurationReview.id, true);
    expect(result.current.configurationStatus).toContain("Library changed");
    await choose();
    const last = result.current.configurationReview;
    rerender(false);
    await decide(last.id, true);
    expect(mocks.importProfile).not.toHaveBeenCalled();
    expect(mocks.reloadAfterProfileChange).not.toHaveBeenCalled();
  });

  it("becomes busy only after the import dialog returns a file", async () => {
    mocks.isTauri.mockReturnValue(true);
    const picker = deferred();
    const reader = deferred();
    mocks.pickConfigurationProfileFile.mockReturnValue(picker.promise);
    mocks.readProfileFile.mockReturnValue(reader.promise);
    const { result } = renderHook(() => useConfigurationProfileActions());

    let operation;
    act(() => {
      operation = result.current.importConfiguration();
    });
    expect(result.current.configurationBusy).toBe(false);

    await act(async () => {
      picker.resolve("C:\\profile.plvsconfig");
      await Promise.resolve();
    });
    expect(result.current.configurationBusy).toBe(true);

    await act(async () => {
      reader.resolve(JSON.stringify(legacy));
      await operation;
    });
    await act(async () =>
      result.current.decideConfigurationImport(result.current.configurationReview.id, false)
    );
    expect(result.current.configurationBusy).toBe(false);
  });

  it("requires a fresh review when the native transaction detects a late peer save", async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.pickConfigurationProfileFile.mockResolvedValue("backup.plvsconfig");
    mocks.readProfileFile.mockResolvedValue(JSON.stringify(legacy));
    mocks.importProfile.mockRejectedValueOnce("configurationLibraryChanged");
    const { result } = renderHook(() => useConfigurationProfileActions());
    await act(async () => result.current.importConfiguration());
    const id = result.current.configurationReview.id;
    await act(async () => result.current.decideConfigurationImport(id, true));
    expect(result.current.configurationStatus).toContain("Library changed");
    expect(result.current.configurationReview).toBeNull();
    expect(result.current.configurationBusy).toBe(false);
    await act(async () => result.current.decideConfigurationImport(id, true));
    expect(mocks.importProfile).toHaveBeenCalledOnce();
    expect(mocks.reloadAfterProfileChange).not.toHaveBeenCalled();
  });

  it("reports a save failure without trying to restart", async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.pickConfigurationProfileFile.mockResolvedValue("C:/profile.plvsconfig");
    mocks.readProfileFile.mockResolvedValue(JSON.stringify(legacy));
    mocks.importProfile.mockRejectedValue(new Error("disk full"));
    const { result } = renderHook(() => useConfigurationProfileActions());

    await act(async () => result.current.importConfiguration());
    await act(async () =>
      result.current.decideConfigurationImport(result.current.configurationReview.id, true)
    );

    expect(result.current.configurationStatus).toBe("Import failed");
    expect(result.current.configurationBusy).toBe(false);
    expect(mocks.reloadAfterProfileChange).not.toHaveBeenCalled();
  });

  it("leaves Settings and preserves the saved state when restart fails", async () => {
    mocks.isTauri.mockReturnValue(true);
    mocks.pickConfigurationProfileFile.mockResolvedValue("C:/profile.plvsconfig");
    mocks.readProfileFile.mockResolvedValue(JSON.stringify(legacy));
    mocks.importProfile.mockImplementationOnce(async () => {
      mocks.configurationRestartPending.mockReturnValue(true);
    });
    mocks.reloadAfterProfileChange.mockRejectedValueOnce(new Error("peer failed"));
    const onRestartRequired = vi.fn();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { result } = renderHook(() => useConfigurationProfileActions(onRestartRequired));

      await act(async () => result.current.importConfiguration());
      await act(async () =>
        result.current.decideConfigurationImport(result.current.configurationReview.id, true)
      );

      expect(result.current.configurationStatus).toBe("");
      expect(result.current.configurationBusy).toBe(true);
      expect(onRestartRequired).toHaveBeenCalledOnce();
      expect(mocks.importProfile).toHaveBeenCalledTimes(1);
      expect(mocks.reloadAfterProfileChange).toHaveBeenCalledTimes(1);
    } finally {
      warning.mockRestore();
    }
  });
});
