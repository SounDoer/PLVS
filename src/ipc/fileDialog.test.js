import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  MEDIA_EXTENSIONS,
  pickMediaFile,
  saveFileAnalysisReportFile,
  pickConfigurationProfileFile,
  saveConfigurationProfileFile,
  pickSharedPackFile,
  saveLibraryPacks,
} from "./fileDialog.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

describe("MEDIA_EXTENSIONS", () => {
  it("includes QuickTime and common video containers", () => {
    for (const ext of ["mov", "wav", "mp4", "mkv", "webm", "avi", "ts", "m4a", "aac"]) {
      expect(MEDIA_EXTENSIONS).toContain(ext);
    }
  });
});

describe("pickMediaFile", () => {
  it("opens the dialog plugin with the media filter and returns the selected path", async () => {
    vi.mocked(open).mockResolvedValue("C:\\mix.wav");

    await expect(pickMediaFile()).resolves.toBe("C:\\mix.wav");

    expect(open).toHaveBeenCalledWith({
      multiple: true,
      directory: false,
      filters: [{ name: "Media", extensions: MEDIA_EXTENSIONS }],
    });
  });

  it("preserves the selected paths and returns null for cancellation", async () => {
    vi.mocked(open).mockResolvedValue(["C:\\mix.wav", "C:\\second.wav"]);
    await expect(pickMediaFile()).resolves.toEqual(["C:\\mix.wav", "C:\\second.wav"]);

    vi.mocked(open).mockResolvedValue(null);
    await expect(pickMediaFile()).resolves.toBeNull();
  });
});

describe("saveFileAnalysisReportFile", () => {
  it("filters the save dialog by report format", async () => {
    vi.mocked(save).mockResolvedValue("C:\\report.md");

    await expect(saveFileAnalysisReportFile("mix-plvs-report.md", "markdown")).resolves.toBe(
      "C:\\report.md"
    );
    expect(save).toHaveBeenLastCalledWith({
      defaultPath: "mix-plvs-report.md",
      filters: [{ name: "PLVS Report (Markdown)", extensions: ["md"] }],
    });

    await saveFileAnalysisReportFile("mix-plvs-report.json");
    expect(save).toHaveBeenLastCalledWith({
      defaultPath: "mix-plvs-report.json",
      filters: [{ name: "PLVS Report", extensions: ["json"] }],
    });
  });
});

describe("Settings file dialog parent routing", () => {
  it("sends the complete batch to one native folder picker and preserves cancellation", async () => {
    vi.mocked(invoke).mockResolvedValue(null);
    const packs = { presets: "preset data", themes: "theme data" };
    await expect(saveLibraryPacks(packs)).resolves.toBeNull();
    expect(invoke).toHaveBeenLastCalledWith("save_library_packs", { packs });
  });

  it("keeps native picking in main and sends the existing configuration filters", async () => {
    vi.mocked(invoke).mockResolvedValue("C:\\acceptance.plvsconfig");
    await expect(saveConfigurationProfileFile("acceptance.plvsconfig")).resolves.toBe(
      "C:\\acceptance.plvsconfig"
    );
    expect(invoke).toHaveBeenLastCalledWith("settings_file_dialog", {
      save: true,
      filterName: "PLVS Configuration",
      extensions: ["plvsconfig"],
      defaultPath: "acceptance.plvsconfig",
    });
    vi.mocked(invoke).mockResolvedValue(null);
    await expect(pickConfigurationProfileFile()).resolves.toBeNull();
    expect(invoke).toHaveBeenLastCalledWith("settings_file_dialog", {
      save: false,
      filterName: "PLVS Configuration",
      extensions: ["plvsconfig"],
      defaultPath: null,
    });
    await expect(pickSharedPackFile()).resolves.toBeNull();
    expect(invoke).toHaveBeenLastCalledWith("settings_file_dialog", {
      save: false,
      filterName: "PLVS Shared Item",
      extensions: ["plvsloudness", "plvspreset", "plvstheme"],
      defaultPath: null,
    });
  });
});
