import { describe, expect, it } from "vitest";
import {
  VISUAL_AUDIO_SOURCES,
  VISUAL_RECORDING_METHODS,
  VISUAL_RECORDING_PERMISSIONS,
  VISUAL_RECORDING_STATES,
  VISUAL_RECORDING_TARGET_KINDS,
  DOCK_RECORDING_EXTENT_PX,
  dockRecordingRegion,
  VISUAL_SCREENSHOT_METHODS,
  VISUAL_SCREENSHOT_TARGET_KINDS,
  buildVisualDescription,
  normalizeVisualTarget,
  recordingUnavailability,
} from "./visualControl.js";

describe("visual control contract", () => {
  it("records the Dock strip with room for its toolbar and editor toward the screen centre", () => {
    const strip = {
      rect: { x: 0, y: 0, width: 1920, height: 150 },
      viewport: { width: 1920, height: 150 },
    };
    expect(dockRecordingRegion(strip, "bottom").rect).toEqual({
      x: 0,
      y: -DOCK_RECORDING_EXTENT_PX,
      width: 1920,
      height: 150 + DOCK_RECORDING_EXTENT_PX,
    });
    expect(dockRecordingRegion(strip, "top").rect).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 150 + DOCK_RECORDING_EXTENT_PX,
    });
  });

  it("freezes the public target, audio, and recording-state vocabularies", () => {
    expect(VISUAL_SCREENSHOT_TARGET_KINDS).toEqual([
      "main",
      "named",
      "workspace",
      "panel",
      "dockHeader",
      "dockEditor",
      "dockUpdate",
      "dockImport",
      "dockSettings",
      "tray",
      "hardwareDisplay",
    ]);
    expect(VISUAL_RECORDING_TARGET_KINDS).toEqual(["main", "workspace", "dock"]);
    expect(VISUAL_AUDIO_SOURCES).toEqual(["none", "measuredSource"]);
    expect(VISUAL_RECORDING_PERMISSIONS).toEqual(["granted", "required", "unsupported"]);
    expect(VISUAL_RECORDING_STATES).toEqual([
      "starting",
      "recording",
      "stopping",
      "completed",
      "failed",
    ]);
    for (const vocabulary of [
      VISUAL_SCREENSHOT_TARGET_KINDS,
      VISUAL_RECORDING_TARGET_KINDS,
      VISUAL_AUDIO_SOURCES,
      VISUAL_RECORDING_PERMISSIONS,
      VISUAL_RECORDING_STATES,
    ]) {
      expect(Object.isFrozen(vocabulary)).toBe(true);
    }
  });

  it("derives Visual method membership from manifest feature gates", () => {
    expect(VISUAL_SCREENSHOT_METHODS).toEqual(["visual.describe", "visual.screenshot"]);
    expect(VISUAL_RECORDING_METHODS).toEqual([
      "visual.recording.start",
      "visual.recording.inspect",
      "visual.recording.wait",
      "visual.recording.stop",
    ]);
  });

  it("accepts only closed semantic target objects", () => {
    expect(normalizeVisualTarget({ kind: "panel", panelId: "spectrum-2" })).toEqual({
      ok: true,
      target: { kind: "panel", panelId: "spectrum-2" },
    });
    expect(normalizeVisualTarget({ kind: "workspace" })).toEqual({
      ok: true,
      target: { kind: "workspace" },
    });
    for (const target of [
      "#workspace",
      { kind: "workspace", selector: "#workspace" },
      { kind: "main", hwnd: 42 },
      { kind: "main", url: "https://example.com" },
      { kind: "main", path: "capture.png" },
      { kind: "panel" },
      { kind: "main", panelId: "spectrum" },
    ]) {
      expect(normalizeVisualTarget(target).ok).toBe(false);
    }
  });

  it("projects deterministic platform and runtime capabilities", () => {
    const description = buildVisualDescription({
      revision: 18,
      platform: {
        platform: "windows",
        screenshot: {
          available: true,
          targets: ["dockEditor", "panel", "main", "workspace", "dockHeader", "unknown"],
        },
        recording: {
          available: true,
          permission: "granted",
          targets: ["workspace", "main", "panel"],
          audioSources: ["measuredSource", "none", "microphone"],
          cursorModes: ["visible", "none", "system"],
        },
      },
      runtime: {
        windowForm: "normal",
        sourceMode: "live",
        availableScreenshotTargets: ["panel", "main", "workspace"],
        availableAudioSources: ["measuredSource", "none"],
      },
    });

    expect(description).toEqual({
      revision: 18,
      platform: "windows",
      screenshot: {
        available: true,
        targets: ["main", "workspace", "panel", "dockHeader", "dockEditor", "named"],
        format: "png",
        maxConcurrent: 1,
      },
      recording: {
        available: true,
        unavailable: null,
        permission: "granted",
        targets: ["main", "workspace"],
        container: "mp4",
        videoCodec: "h264",
        audioSources: ["none", "measuredSource"],
        defaultAudioSource: "measuredSource",
        cursorModes: ["none", "visible"],
        defaultCursorMode: "none",
        indicatorModes: ["visible", "hidden"],
        defaultIndicatorMode: "visible",
        defaultFps: 30,
        supportedFps: [15, 30, 60],
        defaultMaxDurationSeconds: 60,
        maximumDurationSeconds: 1800,
        maximumArtifactBytes: 2147483648,
        maxConcurrent: 1,
      },
      runtime: {
        windowForm: "normal",
        sourceMode: "live",
        availableScreenshotTargets: ["main", "workspace", "panel", "named"],
        availableAudioSources: ["none", "measuredSource"],
      },
    });
    expect(JSON.parse(JSON.stringify(description))).toEqual(description);
  });

  it("does not infer platform availability from the platform name", () => {
    expect(
      buildVisualDescription({
        revision: 0,
        platform: { platform: "windows", screenshot: {}, recording: {} },
        runtime: {},
      })
    ).toMatchObject({
      screenshot: { available: false, targets: [] },
      recording: {
        available: false,
        unavailable: {
          reason: "visualUnavailable",
          message: "Visual recording is unavailable on this platform.",
          details: null,
        },
        permission: "unsupported",
        targets: [],
        audioSources: [],
        cursorModes: [],
        defaultCursorMode: "none",
        indicatorModes: ["visible", "hidden"],
        defaultIndicatorMode: "visible",
      },
      runtime: { availableScreenshotTargets: [], availableAudioSources: [] },
    });
  });

  it("passes through a native encoder reason and remedy, and nothing else", () => {
    const encoderMissing = {
      platform: "linux",
      screenshot: { available: true, targets: ["main"] },
      recording: {
        available: false,
        permission: "granted",
        targets: [],
        audioSources: [],
        cursorModes: [],
        unavailable: {
          reason: "recordingEncoderUnavailable",
          message: "Install it with `sudo apt install ffmpeg`, then restart PLVS.",
          details: {
            encoderPath: "/usr/bin/ffmpeg",
            missingEncoders: ["libx264"],
            remedy: "sudo apt install ffmpeg",
          },
        },
      },
    };
    const description = buildVisualDescription({
      revision: 3,
      platform: encoderMissing,
      runtime: { availableScreenshotTargets: ["main"] },
    });
    expect(description.screenshot.available).toBe(true);
    expect(description.recording.available).toBe(false);
    expect(description.recording.unavailable).toEqual(encoderMissing.recording.unavailable);
    expect(recordingUnavailability(encoderMissing)).toEqual(encoderMissing.recording.unavailable);

    const unknownReason = {
      ...encoderMissing,
      recording: { ...encoderMissing.recording, unavailable: { reason: "other", message: "x" } },
    };
    expect(recordingUnavailability(unknownReason).reason).toBe("visualUnavailable");
    expect(
      recordingUnavailability({ recording: { available: true, unavailable: { reason: "x" } } })
    ).toBeNull();
  });

  it("falls back to silent recording when measured source is unavailable", () => {
    const description = buildVisualDescription({
      revision: 0,
      platform: {
        platform: "macos",
        screenshot: { available: true, targets: ["main"] },
        recording: {
          available: true,
          permission: "granted",
          targets: ["main"],
          audioSources: ["none"],
          cursorModes: ["none", "visible"],
        },
      },
      runtime: {
        sourceMode: "live",
        availableScreenshotTargets: ["main"],
        availableAudioSources: ["none"],
      },
    });
    expect(description.recording.defaultAudioSource).toBe("none");
  });
});
