import { describe, expect, it } from "vitest";
import {
  DEFAULT_CLOSE_ACTION,
  DEFAULT_DIALOGUE_VAD_ENGINE,
  DEFAULT_GLASS_ENABLED,
  DEFAULT_HISTORY_RETENTION_SEC,
  DEFAULT_INTERFACE_SIZE,
  DEFAULT_SURFACE_OPACITY,
  DEFAULT_REFERENCE_LUFS,
  DEFAULT_THEME_EDITOR_POS,
  HISTORY_RETENTION_OPTIONS_SEC,
  INTERFACE_SIZE_OPTIONS,
  normalizeCloseAction,
  normalizeDialogueVadEngine,
  normalizeGlassEnabled,
  normalizeHistoryRetentionSec,
  normalizeInterfaceSize,
  normalizeSurfaceOpacity,
  normalizeReferenceLufs,
  normalizeThemeEditorPos,
  normalizeSettingsFocusView,
} from "./defaults.js";

describe("settings defaults", () => {
  it("exports the user-facing default settings values", () => {
    expect(DEFAULT_REFERENCE_LUFS).toBe(-23);
    expect(DEFAULT_CLOSE_ACTION).toBe("ask");
    expect(DEFAULT_THEME_EDITOR_POS).toEqual({ x: 80, y: 80 });
    expect(DEFAULT_INTERFACE_SIZE).toBe("default");
    expect(INTERFACE_SIZE_OPTIONS.map(({ id }) => id)).toEqual([
      "small",
      "default",
      "large",
      "extra-large",
    ]);
  });

  it("normalizes reference LUFS", () => {
    expect(normalizeReferenceLufs(-14)).toBe(-14);
    expect(normalizeReferenceLufs("5")).toBe(DEFAULT_REFERENCE_LUFS);
    expect(normalizeReferenceLufs("")).toBe(DEFAULT_REFERENCE_LUFS);
    expect(normalizeReferenceLufs("   ")).toBe(DEFAULT_REFERENCE_LUFS);
    expect(normalizeReferenceLufs(null)).toBe(DEFAULT_REFERENCE_LUFS);
  });

  it("normalizes close action", () => {
    expect(normalizeCloseAction("tray")).toBe("tray");
    expect(normalizeCloseAction("quit")).toBe("quit");
    expect(normalizeCloseAction("ask")).toBe("ask");
    expect(normalizeCloseAction("other")).toBe(DEFAULT_CLOSE_ACTION);
  });

  it("normalizes focus view and theme editor position", () => {
    expect(normalizeSettingsFocusView({ autoHideControls: true, compactPanels: 1 })).toEqual({
      autoHideControls: true,
      compactPanels: false,
      borderless: false,
    });
    expect(normalizeThemeEditorPos({ x: 12, y: 24 })).toEqual({ x: 12, y: 24 });
    expect(normalizeThemeEditorPos({ x: "12", y: 24 })).toEqual(DEFAULT_THEME_EDITOR_POS);
  });

  it("normalizes surface opacity", () => {
    expect(normalizeSurfaceOpacity(null)).toBe(DEFAULT_SURFACE_OPACITY);
    expect(normalizeSurfaceOpacity(undefined)).toBe(DEFAULT_SURFACE_OPACITY);
    expect(normalizeSurfaceOpacity(-10)).toBe(0);
    expect(normalizeSurfaceOpacity(150)).toBe(100);
    expect(normalizeSurfaceOpacity(55.7)).toBe(56);
    expect(normalizeSurfaceOpacity(0)).toBe(0);
    expect(normalizeSurfaceOpacity(50)).toBe(50);
    expect(normalizeSurfaceOpacity(100)).toBe(100);
    expect(normalizeSurfaceOpacity("abc")).toBe(DEFAULT_SURFACE_OPACITY);
  });

  it("normalizes history retention seconds", () => {
    expect(DEFAULT_HISTORY_RETENTION_SEC).toBe(600);
    expect(HISTORY_RETENTION_OPTIONS_SEC).toEqual([0, 600, 1800, 3600, 7200, 14400]);
    expect(normalizeHistoryRetentionSec(0)).toBe(0);
    expect(normalizeHistoryRetentionSec(1800)).toBe(1800);
    expect(normalizeHistoryRetentionSec(7200)).toBe(7200);
    expect(normalizeHistoryRetentionSec(14400)).toBe(14400);
    expect(normalizeHistoryRetentionSec(999)).toBe(DEFAULT_HISTORY_RETENTION_SEC);
    expect(normalizeHistoryRetentionSec(null)).toBe(DEFAULT_HISTORY_RETENTION_SEC);
    expect(normalizeHistoryRetentionSec(undefined)).toBe(DEFAULT_HISTORY_RETENTION_SEC);
    expect(normalizeHistoryRetentionSec("7200")).toBe(DEFAULT_HISTORY_RETENTION_SEC);
  });

  it("normalizes interface size", () => {
    expect(normalizeInterfaceSize("small")).toBe("small");
    expect(normalizeInterfaceSize("default")).toBe("default");
    expect(normalizeInterfaceSize("large")).toBe("large");
    expect(normalizeInterfaceSize("extra-large")).toBe("extra-large");
    expect(normalizeInterfaceSize("huge")).toBe(DEFAULT_INTERFACE_SIZE);
    expect(normalizeInterfaceSize(undefined)).toBe(DEFAULT_INTERFACE_SIZE);
  });

  it("normalizes dialogue VAD engine", () => {
    expect(DEFAULT_DIALOGUE_VAD_ENGINE).toBe("firered");
    expect(normalizeDialogueVadEngine("silero")).toBe("silero");
    expect(normalizeDialogueVadEngine("firered")).toBe("firered");
    expect(normalizeDialogueVadEngine("ten")).toBe("firered");
    expect(normalizeDialogueVadEngine("nonsense")).toBe(DEFAULT_DIALOGUE_VAD_ENGINE);
    expect(normalizeDialogueVadEngine(undefined)).toBe(DEFAULT_DIALOGUE_VAD_ENGINE);
  });

  it("normalizes glass enabled", () => {
    expect(DEFAULT_GLASS_ENABLED).toBe(false);
    expect(normalizeGlassEnabled(true)).toBe(true);
    expect(normalizeGlassEnabled(false)).toBe(false);
    expect(normalizeGlassEnabled(null)).toBe(false);
    expect(normalizeGlassEnabled(undefined)).toBe(false);
    expect(normalizeGlassEnabled("true")).toBe(false);
    expect(normalizeGlassEnabled(1)).toBe(false);
  });
});
