/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UI_PREFERENCES } from "../uiPreferences.js";
import { useSourceTransportActions } from "./useSourceTransportActions.js";

const mocks = vi.hoisted(() => ({
  pickMediaFile: vi.fn(),
}));

vi.mock("../ipc/fileDialog.js", () => ({
  pickMediaFile: mocks.pickMediaFile,
}));

function renderActions(overrides = {}) {
  const props = {
    sourceMode: "live",
    running: false,
    liveLifecycle: "stopped",
    hasLiveHistory: false,
    selectedOffset: -1,
    setSelectedOffset: vi.fn(),
    selectSnapshot: vi.fn(),
    setHistoryOffsetSec: vi.fn(),
    setHistoryWindowSec: vi.fn(),
    startLive: vi.fn(),
    stopLive: vi.fn(),
    switchSource: vi.fn(),
    clearActiveSource: vi.fn().mockResolvedValue(false),
    beginRuntimeFileAnalysis: vi.fn(),
    reanalyzeFile: vi.fn(),
    selectFile: vi.fn(),
    removeFile: vi.fn().mockResolvedValue(false),
    clearFiles: vi.fn().mockResolvedValue(undefined),
    stopFileAnalysis: vi.fn().mockResolvedValue(undefined),
    activeFileSession: null,
    getFileAnalysisSettings: vi.fn(() => ({ dialogue: { enabled: false, engine: null } })),
    onClearSucceeded: undefined,
    ...overrides,
  };
  return {
    props,
    ...renderHook(() => useSourceTransportActions(props)),
  };
}

describe("useSourceTransportActions", () => {
  beforeEach(() => {
    mocks.pickMediaFile.mockReset();
  });

  it("returns from history snapshot to live before toggling capture", () => {
    const clearSnapshot = vi.fn();
    const { result, props } = renderActions({ selectedOffset: 12, clearSnapshot });

    act(() => {
      result.current.onStartClick();
    });

    expect(clearSnapshot).toHaveBeenCalledOnce();
    expect(props.setSelectedOffset).not.toHaveBeenCalled();
    expect(props.startLive).not.toHaveBeenCalled();
    expect(props.stopLive).not.toHaveBeenCalled();
  });

  it.each([
    ["stopped", "startLive"],
    ["error", "startLive"],
    ["running", "stopLive"],
  ])("toggles a settled Live lifecycle from %s", (liveLifecycle, expected) => {
    const { result, props } = renderActions({
      liveLifecycle,
      running: liveLifecycle === "running",
    });

    act(() => result.current.toggleLiveCapture());

    expect(props[expected]).toHaveBeenCalledOnce();
    expect(props.switchSource).not.toHaveBeenCalled();
  });

  it.each(["starting", "stopping"])("does not toggle during %s", (liveLifecycle) => {
    const { result, props } = renderActions({ liveLifecycle });
    act(() => result.current.toggleLiveCapture());
    expect(props.startLive).not.toHaveBeenCalled();
    expect(props.stopLive).not.toHaveBeenCalled();
  });

  it("does not toggle Live capture from FILE or clear an active Snapshot", () => {
    const clearSnapshot = vi.fn();
    const { result, props } = renderActions({
      sourceMode: "file",
      liveLifecycle: "running",
      selectedOffset: 4,
      clearSnapshot,
    });
    act(() => result.current.toggleLiveCapture());
    expect(props.startLive).not.toHaveBeenCalled();
    expect(props.stopLive).not.toHaveBeenCalled();
    expect(clearSnapshot).not.toHaveBeenCalled();
  });

  it("selects the current Live snapshot only when retained history exists", () => {
    const withHistory = renderActions({ hasLiveHistory: true });
    act(() => withHistory.result.current.toggleLiveSnapshot());
    expect(withHistory.props.selectSnapshot).toHaveBeenCalledWith(0);

    const empty = renderActions({ hasLiveHistory: false });
    act(() => empty.result.current.toggleLiveSnapshot());
    expect(empty.props.selectSnapshot).not.toHaveBeenCalled();
  });

  it("explains Off on the shortcut but still lets an open Snapshot exit", () => {
    const raiseNotice = vi.fn();
    const clearSnapshot = vi.fn();
    const options = { historyOff: true, hasLiveHistory: true, raiseNotice, clearSnapshot };
    const live = renderActions(options);
    act(() => live.result.current.toggleLiveSnapshot());
    expect(raiseNotice).toHaveBeenCalledWith("info", "History Is Off");
    expect(live.props.selectSnapshot).not.toHaveBeenCalled();
    const frozen = renderActions({ ...options, selectedOffset: 0 });
    act(() => frozen.result.current.toggleLiveSnapshot());
    expect(clearSnapshot).toHaveBeenCalledOnce();
    expect(raiseNotice).toHaveBeenCalledOnce();
  });

  it("returns an active Snapshot to Live without changing capture", () => {
    const clearSnapshot = vi.fn();
    const { result, props } = renderActions({
      liveLifecycle: "running",
      running: true,
      hasLiveHistory: true,
      selectedOffset: 0,
      clearSnapshot,
    });
    act(() => result.current.toggleLiveSnapshot());
    expect(clearSnapshot).toHaveBeenCalledOnce();
    expect(props.startLive).not.toHaveBeenCalled();
    expect(props.stopLive).not.toHaveBeenCalled();
  });

  it("does not toggle Snapshot in FILE", () => {
    const clearSnapshot = vi.fn();
    const { result, props } = renderActions({
      sourceMode: "file",
      selectedOffset: 0,
      hasLiveHistory: true,
      clearSnapshot,
    });
    act(() => result.current.toggleLiveSnapshot());
    expect(props.selectSnapshot).not.toHaveBeenCalled();
    expect(clearSnapshot).not.toHaveBeenCalled();
  });

  it.each([
    ["startLive", { running: true }],
    ["stopLive", { running: false }],
    ["stopLive", { running: true, selectedOffset: 0 }],
    ["startLive", { sourceMode: "file" }],
    ["startLive", { liveLifecycle: "restarting" }],
  ])("never turns stale %s into another action with %j", async (action, options) => {
    const clearSnapshot = vi.fn();
    const { result, props } = renderActions({ ...options, clearSnapshot });
    await act(() => result.current.onSourceTransportAction(action));
    expect(props.startLive).not.toHaveBeenCalled();
    expect(props.stopLive).not.toHaveBeenCalled();
    expect(clearSnapshot).not.toHaveBeenCalled();
  });

  it.each(["returnToLive", "returnToFileResult"])(
    "routes %s through the shared snapshot business action",
    async (actionKind) => {
      const clearSnapshot = vi.fn();
      const { result, props } = renderActions({ clearSnapshot });

      await act(async () => {
        await result.current.onSourceTransportAction(actionKind);
      });

      expect(clearSnapshot).toHaveBeenCalledOnce();
      expect(props.setSelectedOffset).not.toHaveBeenCalled();
    }
  );

  it("chooses a file and starts analysis with current settings", async () => {
    mocks.pickMediaFile.mockResolvedValue("C:/audio/test.wav");
    const settings = { dialogue: { enabled: true, engine: "webrtc" } };
    const { result, props } = renderActions({
      getFileAnalysisSettings: vi.fn(() => settings),
    });

    await act(async () => {
      await result.current.onSourceTransportAction("chooseFile");
    });

    expect(props.beginRuntimeFileAnalysis).toHaveBeenCalledWith("C:/audio/test.wav", settings);
  });

  it("reports a native file picker failure and lets the next attempt proceed", async () => {
    mocks.pickMediaFile.mockRejectedValueOnce(new Error("picker unavailable"));
    mocks.pickMediaFile.mockResolvedValueOnce("/tmp/audio.wav");
    const raiseNotice = vi.fn();
    const { result, props } = renderActions({ sourceMode: "file", raiseNotice });

    await act(() => result.current.onSourceTransportAction("chooseFile"));
    expect(raiseNotice).toHaveBeenCalledWith(
      "error",
      "Could not open the media file picker",
      undefined,
      { requiresAttention: true, helpTopic: "file-open-analysis" }
    );
    expect(props.beginRuntimeFileAnalysis).not.toHaveBeenCalled();

    await act(() => result.current.onSourceTransportAction("chooseFile"));
    expect(props.beginRuntimeFileAnalysis).toHaveBeenCalledWith(
      "/tmp/audio.wav",
      expect.any(Object)
    );
  });

  it("resets the history viewport when removing the displayed file", async () => {
    const { result, props } = renderActions({
      removeFile: vi.fn().mockResolvedValue(true),
    });

    await act(async () => {
      await result.current.onRemoveFile("file-1");
    });

    expect(props.setHistoryOffsetSec).toHaveBeenCalledWith(0);
    expect(props.setHistoryWindowSec).toHaveBeenCalledWith(
      UI_PREFERENCES.modules.loudness.history.defaultWindowSec
    );
  });

  it("signals display reset only after a successful Clear", async () => {
    const onClearSucceeded = vi.fn();
    const successful = renderActions({
      clearActiveSource: vi.fn().mockResolvedValue(true),
      onClearSucceeded,
    });
    await act(async () => {
      await successful.result.current.clearAll();
    });
    expect(onClearSucceeded).toHaveBeenCalledOnce();

    const failed = renderActions({
      clearActiveSource: vi.fn().mockResolvedValue(false),
      onClearSucceeded,
    });
    await act(async () => {
      await failed.result.current.clearAll();
    });
    expect(onClearSucceeded).toHaveBeenCalledOnce();
  });
});
