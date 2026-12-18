/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import App from "./App.jsx";
import * as panelMenus from "./components/PanelSettingsMenu.jsx";
import * as headers from "./components/AppHeader.jsx";
import * as leaves from "./workspace/LeafView.jsx";
import * as panelRuntime from "./workspace/usePanelRuntimeData.js";
import {
  historyPerformanceHarnessOptionsFromSearch,
  startHistoryPerformanceHarnessController,
  updateHistoryPerformanceHarnessController,
} from "./dev/useHistoryPerformanceHarness.js";
import { presetsStore, settingsStore, themesStore } from "./persistence/index.js";
import { invoke } from "@tauri-apps/api/core";
import { makeCustomThemeFromBase } from "./theme/customTheme.js";
import { BUILTIN_THEMES } from "./theme/builtinThemes.js";
import { isTauri } from "./ipc/env.js";
import {
  enterDock,
  exitDock,
  getDockState,
  listAudioDevices,
  startAudioCapture,
  prepareDockAccessories,
  previewAudioDevice,
  readPendingCrashReport,
  setDockAccessories,
  setDockReserveSpace,
  setDockAboveFullScreen,
  setDockSuspended,
} from "./ipc/commands.js";
import { pickMediaFile } from "./ipc/fileDialog.js";
import { emitTo } from "@tauri-apps/api/event";

import { standIn } from "./testing/standIn.js";
const tauriEventHandlers = vi.hoisted(() => new Map());
const tauriEventSubscribers = vi.hoisted(() => new Map());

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

// Default browser mode (isTauri -> false) keeps the mount deterministic; individual
// tests flip it to exercise the Tauri capture path against the mocked IPC surface.
vi.mock("./ipc/env.js", () => ({ isTauri: vi.fn(() => false) }));

// IPC surface: everything resolves benignly. Add exports here if the mount throws
// "No export named X" — keep resolutions inert, do not weaken assertions instead.
vi.mock("./ipc/commands.js", () => ({
  readMeterRange: vi.fn().mockResolvedValue([]),
  readSpectrumColumns: vi.fn().mockResolvedValue([]),
  readWaveformColumns: vi.fn().mockResolvedValue([]),
  setHistoryRetention: vi.fn().mockResolvedValue(undefined),
  readSpectrumPage: vi.fn().mockResolvedValue({ pages: [] }),
  applyWindowBounds: vi.fn().mockResolvedValue(undefined),
  resolveWindowBounds: vi.fn(async (bounds) => bounds),
  moveMainWindow: vi.fn().mockResolvedValue(undefined),
  rememberMainWindowPosition: vi.fn().mockResolvedValue(undefined),
  setMainWindowState: vi.fn().mockResolvedValue(undefined),
  openAdditionalWorkbench: vi.fn().mockResolvedValue(undefined),
  listRuntimeInstances: vi.fn().mockResolvedValue([]),
  movePointer: vi.fn().mockResolvedValue(undefined),
  currentWindowBounds: vi.fn().mockResolvedValue({
    x: 10,
    y: 20,
    width: 800,
    height: 600,
    isMaximized: false,
  }),
  listAudioDevices: vi.fn().mockResolvedValue([]),
  listCaptureApplications: vi.fn().mockResolvedValue([]),
  previewAudioDevice: vi
    .fn()
    .mockResolvedValue({ sampleRateHz: 48000, channels: 2, label: "Mock" }),
  startAudioCapture: vi.fn().mockResolvedValue(undefined),
  stopAudioCapture: vi.fn().mockResolvedValue(undefined),
  setChannelRoles: vi.fn().mockResolvedValue(undefined),
  setDialogueGating: vi.fn().mockResolvedValue(undefined),
  setDialogueVadEngine: vi.fn().mockResolvedValue(undefined),
  ackFrames: vi.fn().mockResolvedValue(undefined),
  setAnalysisRequests: vi.fn().mockResolvedValue(undefined),
  startFileAnalysis: vi.fn().mockResolvedValue(undefined),
  stopFileAnalysis: vi.fn().mockResolvedValue(undefined),
  enterDock: vi.fn().mockResolvedValue(undefined),
  exitDock: vi.fn().mockResolvedValue(undefined),
  getDockState: vi.fn().mockResolvedValue(undefined),
  setDockReserveSpace: vi.fn().mockResolvedValue(undefined),
  setDockAboveFullScreen: vi.fn().mockResolvedValue(undefined),
  setDockHeight: vi.fn(async ({ height }) => height),
  setDockSuspended: vi.fn().mockResolvedValue(undefined),
  setDockAccessories: vi.fn().mockResolvedValue(undefined),
  prepareDockAccessories: vi.fn().mockResolvedValue(undefined),
  destroyDockAccessories: vi.fn().mockResolvedValue(true),
  getVisualCaptureCapabilities: vi.fn().mockResolvedValue({
    platform: "windows",
    screenshot: { available: true, targets: ["main", "workspace", "panel"] },
    recording: { available: false, targets: [], audioSources: [], cursorModes: [] },
  }),
  captureVisualScreenshot: vi.fn().mockResolvedValue(undefined),
  startVisualRecording: vi.fn().mockResolvedValue(undefined),
  inspectVisualRecording: vi.fn().mockResolvedValue(undefined),
  updateVisualRecordingGeometry: vi.fn().mockResolvedValue(undefined),
  updateVisualRecordingAudioState: vi.fn().mockResolvedValue(undefined),
  stopVisualRecording: vi.fn().mockResolvedValue(undefined),
  agentControlFrontendReadyCommand: vi.fn().mockResolvedValue(undefined),
  agentControlFrontendNotReadyCommand: vi.fn().mockResolvedValue(undefined),
  agentControlRespondCommand: vi.fn().mockResolvedValue(undefined),
  readPendingCrashReport: vi.fn().mockResolvedValue(null),
  discardCrashReport: vi.fn().mockResolvedValue(true),
  logFrontendError: vi.fn().mockResolvedValue(undefined),
  setCrashPromptEnabled: vi.fn().mockResolvedValue(undefined),
  readFeedbackDiagnostics: vi.fn().mockResolvedValue({
    schemaVersion: 1,
    app: { version: "0.0.0", os: "test", arch: "test" },
    logs: [],
  }),
}));

vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: vi.fn().mockResolvedValue([]),
  currentMonitor: vi.fn().mockResolvedValue(null),
  primaryMonitor: vi.fn().mockResolvedValue(null),
  getCurrentWindow: () => ({
    setAlwaysOnTop: vi.fn().mockResolvedValue(undefined),
    onCloseRequested: vi.fn().mockResolvedValue(() => {}),
    isVisible: vi.fn().mockResolvedValue(true),
    hide: vi.fn().mockResolvedValue(undefined),
    show: vi.fn().mockResolvedValue(undefined),
    setDecorations: vi.fn().mockResolvedValue(undefined),
    setShadow: vi.fn().mockResolvedValue(undefined),
    startDragging: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("@tauri-apps/api/tray", () => ({
  TrayIcon: {
    new: vi.fn().mockResolvedValue({
      close: vi.fn(),
      setMenu: vi.fn().mockResolvedValue(undefined),
      setIcon: vi.fn().mockResolvedValue(undefined),
    }),
  },
}));

vi.mock("@tauri-apps/api/menu", () => {
  const factory = () => ({
    new: vi.fn(async () => ({
      setText: vi.fn(),
      setEnabled: vi.fn(),
      setChecked: vi.fn(),
      insert: vi.fn(),
      remove: vi.fn(),
      close: vi.fn(),
    })),
  });
  return {
    Menu: factory(),
    Submenu: factory(),
    MenuItem: factory(),
    CheckMenuItem: factory(),
    PredefinedMenuItem: factory(),
  };
});

vi.mock("@tauri-apps/api/image", () => ({
  Image: { fromPath: vi.fn().mockResolvedValue({}) },
}));

vi.mock("@tauri-apps/api/path", () => ({
  resolveResource: vi.fn().mockResolvedValue("tray.png"),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/event", () => ({
  emitTo: vi.fn().mockResolvedValue(undefined),
  listen: vi.fn((eventName, handler) => {
    const subscribers = tauriEventSubscribers.get(eventName) ?? new Set();
    subscribers.add(handler);
    tauriEventSubscribers.set(eventName, subscribers);
    tauriEventHandlers.set(eventName, (event) =>
      subscribers.forEach((listener) => listener(event))
    );
    return Promise.resolve(() => {
      subscribers.delete(handler);
      if (!subscribers.size) {
        tauriEventSubscribers.delete(eventName);
        tauriEventHandlers.delete(eventName);
      }
    });
  }),
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

vi.mock("@tauri-apps/plugin-process", () => ({
  exit: vi.fn().mockResolvedValue(undefined),
  relaunch: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/plugin-store", () => ({
  Store: {
    load: vi.fn().mockResolvedValue({
      get: vi.fn().mockResolvedValue(undefined),
      set: vi.fn().mockResolvedValue(undefined),
      save: vi.fn().mockResolvedValue(undefined),
    }),
  },
}));

vi.mock("./ipc/fileDialog.js", () => ({
  pickConfigurationProfileFile: vi.fn().mockResolvedValue(null),
  pickMediaFile: vi.fn().mockResolvedValue(null),
  saveConfigurationProfileFile: vi.fn().mockResolvedValue(null),
  saveFileAnalysisReportFile: vi.fn().mockResolvedValue(null),
}));

beforeEach(() => {
  cleanup();
  localStorage.clear();
  tauriEventHandlers.clear();
  tauriEventSubscribers.clear();
  delete window.__PLVS_INITIAL_STATE__;
  // AppBar reserve-space scenarios are Windows-only. Pin the mocked Tauri
  // surface to that platform so these smoke tests do not inherit the CI host.
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Win32");
  vi.mocked(isTauri).mockReturnValue(false);
  vi.mocked(listAudioDevices).mockResolvedValue([]);
  vi.mocked(previewAudioDevice).mockResolvedValue({
    sampleRateHz: 48000,
    channels: 2,
    label: "Mock",
  });
  vi.mocked(readPendingCrashReport).mockReset().mockResolvedValue(null);
  vi.mocked(emitTo).mockClear();
  vi.mocked(enterDock).mockClear().mockResolvedValue(undefined);
  vi.mocked(exitDock).mockClear().mockResolvedValue(undefined);
  vi.mocked(getDockState).mockClear().mockResolvedValue(undefined);
  vi.mocked(setDockAccessories).mockClear().mockResolvedValue(undefined);
  vi.mocked(prepareDockAccessories).mockClear().mockResolvedValue(undefined);
  vi.mocked(setDockReserveSpace).mockClear().mockResolvedValue(undefined);
  vi.mocked(setDockAboveFullScreen).mockClear().mockResolvedValue(undefined);
  vi.mocked(setDockSuspended).mockClear().mockResolvedValue(undefined);
  vi.mocked(invoke).mockClear().mockResolvedValue(undefined);
  vi.mocked(pickMediaFile).mockResolvedValue(null);
  window.matchMedia = vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  window.ResizeObserver =
    window.ResizeObserver ||
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    standIn({
      save: vi.fn(),
      restore: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      setTransform: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      putImageData: vi.fn(),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    })
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// "Loudness" also names a panel and a profile's name also fills the editor's name field, so
// footer assertions have to be scoped to the footer rather than to the whole document.
const footer = () => within(document.querySelector("footer"));

describe("history performance harness query", () => {
  it("parses the options used by the App effect", () => {
    expect(historyPerformanceHarnessOptionsFromSearch("?historyPerf=240m")).toEqual({
      enabled: true,
      fullVisual: false,
    });
    expect(
      historyPerformanceHarnessOptionsFromSearch("?historyPerf=240m&historyPerfFullVisual=1")
    ).toEqual({ enabled: true, fullVisual: true });
    expect(historyPerformanceHarnessOptionsFromSearch("?historyPerf=60m")).toEqual({
      enabled: false,
      fullVisual: false,
    });
  });

  it("updates request keys without restarting and resets intake before every real restart", () => {
    const events = [];
    const controller = {
      cancel: vi.fn(),
      updateRequestKeys: vi.fn((keys) => events.push(["update", keys])),
    };
    const start = vi.fn((options) => {
      events.push(["start", options.spectrumKeys]);
      return controller;
    });
    const intake = {
      reset: vi.fn(() => events.push(["reset"])),
    };
    const options = {
      intake,
      start,
      fullVisual: false,
      publishAudio: vi.fn(),
      requestKeys: {
        spectrumKeys: ["spectrum:first"],
        vectorscopeKeys: ["vectorscope:first"],
      },
    };

    const first = startHistoryPerformanceHarnessController(options);
    updateHistoryPerformanceHarnessController(first, {
      spectrumKeys: ["spectrum:next"],
      vectorscopeKeys: ["vectorscope:next"],
    });

    expect(start).toHaveBeenCalledTimes(1);
    expect(controller.updateRequestKeys).toHaveBeenCalledTimes(1);
    expect(events.slice(0, 2)).toEqual([["reset"], ["start", ["spectrum:first"]]]);

    first.cancel();
    startHistoryPerformanceHarnessController(options);
    expect(events.at(-2)).toEqual(["reset"]);
    expect(events.at(-1)).toEqual(["start", ["spectrum:first"]]);
  });
});

describe("App smoke", () => {
  it("mounts the full app shell", async () => {
    render(<App />);
    // Transport spine: if the derived Ready status and START button render, the
    // whole provider/workspace/panel tree mounted without throwing.
    expect(await screen.findByText("Ready")).toBeTruthy();
    expect(screen.getByRole("button", { name: /start/i })).toBeTruthy();
  });

  it("mounts the agent-control bridge only when Rust says the toggle is on", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      agentControl: {
        available: true,
        enabled: true,
        appName: "PLVS Dev",
        appVersion: "0.14.5",
        identifier: "com.soundoer.plvs.dev",
        platform: "windows",
      },
    };
    render(<App />);

    await waitFor(() => expect(tauriEventHandlers.has("agent-control://request")).toBe(true));
  });

  it("does not mount the agent-control bridge when the platform supports it but the user's toggle is off", async () => {
    window.__PLVS_INITIAL_STATE__ = {
      agentControl: {
        available: true,
        enabled: false,
        appName: "PLVS Dev",
        appVersion: "0.14.5",
        identifier: "com.soundoer.plvs.dev",
        platform: "windows",
      },
    };
    render(<App />);
    await screen.findByText("Ready");

    expect(tauriEventHandlers.has("agent-control://request")).toBe(false);
  });

  it("START click settles back to Ready without crashing (browser branch)", async () => {
    render(<App />);
    const start = await screen.findByRole("button", { name: /^start$/i });
    fireEvent.click(start);
    // Click sets running=true; useAudioEngine's browser branch synchronously flips
    // it back off inside the engine effect. The transport must settle on START/Ready
    // — a wedged or crashed engine effect leaves STOP/a clock label behind.
    // (A deeper wiring assertion needs the Tauri branch, which would require mocking
    // the whole shell-API surface — deliberately out of scope for this safety net.)
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^start$/i })).toBeTruthy();
      expect(screen.getByText("Ready")).toBeTruthy();
    });
  });

  it("delivers meter-only Live frames without rerendering the header, split leaves or their menus", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(listAudioDevices).mockResolvedValue([
      { id: "test", label: "Test", isSystemOutputMonitor: true, channels: 2 },
    ]);
    const start = vi.mocked(startAudioCapture).mockClear();
    const runtime = vi.spyOn(panelRuntime, "usePanelRuntimeData");
    // Keep a legitimate whole-second clock update out of the meter-only interval.
    vi.spyOn(performance, "now").mockReturnValue(performance.now());
    const header = vi.spyOn(headers, "AppHeader");
    const leaf = vi.spyOn(leaves, "LeafView");
    const menu = vi.spyOn(panelMenus, "PanelSettingsMenu");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /^start$/i }));
    await waitFor(() => expect(start).toHaveBeenCalled());
    const { onFrame } = start.mock.lastCall[0];
    const send = (seq) =>
      act(async () => {
        onFrame({
          seq,
          peakDb: [-20 - seq / 100, -26],
          rmsDb: [-23, -29],
          lufsMomentary: -22 - seq / 100,
        });
      });
    // Let capture startup and channel discovery settle before measuring steady state.
    for (let seq = 1; seq <= 3; seq++) await send(seq);
    expect(leaf).toHaveBeenCalled();
    expect(menu).toHaveBeenCalled();
    expect(header).toHaveBeenCalled();
    header.mockClear();
    leaf.mockClear();
    menu.mockClear();
    runtime.mockClear();
    for (let seq = 4; seq <= 13; seq++) {
      await send(seq);
      expect(runtime.mock.results.at(-1)?.value.frameData.displayAudio.peakDb[0]).toBe(
        -20 - seq / 100
      );
    }
    expect(header).not.toHaveBeenCalled();
    expect(leaf).not.toHaveBeenCalled();
    expect(menu).not.toHaveBeenCalled();
  });

  it("renders the footer status hierarchy", async () => {
    render(<App />);
    await screen.findByRole("button", { name: /^start$/i });

    expect(footer().getByText("Source")).toBeTruthy();
    expect(footer().getByText("Not connected")).toBeTruthy();
    // First run saves the scene as the PLVS Default preset and selects PLVS Default as the starter
    // Loudness Profile, so the footer identifies both built-in starting points.
    await waitFor(() => expect(footer().getByText("Preset")).toBeTruthy());
    expect(footer().getByText("Loudness")).toBeTruthy();
    expect(footer().getAllByText("PLVS Default")).toHaveLength(2);
  });

  it("uses a custom light theme's color scheme for native window surfaces", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    const light = makeCustomThemeFromBase(
      BUILTIN_THEMES["plvs-light"],
      "Custom Light",
      () => "custom-light"
    );
    themesStore.patch({ themes: { [light.id]: light }, order: [light.id] });
    settingsStore.patch({
      appearance: "fixed",
      themeId: light.id,
      glassEnabled: true,
    });

    render(<App />);
    await screen.findByRole("button", { name: /^start$/i });

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("set_glass_effect", {
        enabled: true,
        dark: false,
      })
    );
  });

  it("names the active Loudness Profile in the footer", async () => {
    settingsStore.patch({
      loudnessProfiles: { active: "profile:test-profile", profiles: [TEST_PROFILE] },
    });
    render(<App />);
    await screen.findByRole("button", { name: /^start$/i });

    expect(footer().getByText("Loudness")).toBeTruthy();
    expect(footer().getByText("Test profile")).toBeTruthy();
  });

  it("does not label the footer item Profile", async () => {
    // Configuration Profile owns that word, and this item sits directly beside Preset, where two
    // spellings of one idea read as the same control.
    settingsStore.patch({
      loudnessProfiles: { active: "profile:test-profile", profiles: [TEST_PROFILE] },
    });
    render(<App />);
    await screen.findByRole("button", { name: /^start$/i });

    expect(footer().queryByText("Profile")).toBeNull();
  });

  it("names an open draft in the footer, Untitled while it is unnamed", async () => {
    settingsStore.patch({
      loudnessProfiles: { active: "profile:test-profile", profiles: [TEST_PROFILE] },
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Loudness Profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Loudness Profile" }));

    // The draft outranks the selection, so the footer stops naming Test profile and follows the
    // document being edited — blank, which normalizes to Untitled.
    await waitFor(() => expect(footer().getByText("Untitled")).toBeTruthy());
    expect(footer().queryByText("Test profile")).toBeNull();
  });

  it("uses the source type and formatted default output label in the footer", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(previewAudioDevice).mockResolvedValue({
      sampleRateHz: 48000,
      channels: 2,
      label: "Speakers (Realtek USB Audio)",
    });
    render(<App />);

    expect(await screen.findByText("Output · Realtek USB Audio")).toBeTruthy();
    expect(screen.queryByText("Speakers (Realtek USB Audio)")).toBeNull();
  });

  it("opens a file from the File transport action and shows the summary surface", async () => {
    vi.mocked(pickMediaFile).mockResolvedValue("C:\\mix.wav");
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Source: Live" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "FILE" }));
    fireEvent.click(screen.getByRole("button", { name: "OPEN" }));

    expect(pickMediaFile).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("mix.wav")).toBeTruthy();
  });

  it("marks the active preset modified while the window bounds differ from it", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    const saved = { x: 10, y: 20, width: 800, height: 600, isMaximized: false };
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "current_window_bounds" ? saved : undefined
    );
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Presets" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New preset name" }), {
      target: { value: "Mix" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add preset" }));

    expect((await screen.findAllByText("Mix")).length).toBeGreaterThan(0);
    await waitFor(() => expect(tauriEventHandlers.has("window-bounds-changed")).toBe(true));

    act(() => tauriEventHandlers.get("window-bounds-changed")({ payload: { ...saved, x: 40 } }));
    expect((await screen.findAllByText("Mix *")).length).toBeGreaterThan(0);

    act(() => tauriEventHandlers.get("window-bounds-changed")({ payload: saved }));
    await waitFor(() => expect(screen.queryAllByText("Mix *")).toHaveLength(0));
  });

  it("reveals auto-hidden Focus View controls with Escape", async () => {
    render(<App />);

    const viewsButton = await screen.findByRole("button", { name: "Views" });
    fireEvent.click(viewsButton);
    fireEvent.click(screen.getByRole("switch", { name: "Auto-hide Controls" }));
    fireEvent.pointerDown(document.body);

    expect(screen.queryByRole("button", { name: "Views" })).toBeNull();

    fireEvent.keyDown(document.body, { key: "Escape" });

    expect(screen.getByRole("button", { name: "Views" })).toBeTruthy();
  });

  it("hides the Dock entry on Linux", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Linux x86_64");
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Views" }));
    expect(screen.queryByRole("combobox", { name: "Dock position" })).toBeNull();
  });

  it("does not toggle transport from Space", async () => {
    render(<App />);
    await screen.findByRole("button", { name: /^start$/i });

    fireEvent.keyDown(document.body, { key: " ", code: "Space" });

    expect(screen.getByRole("button", { name: /^start$/i })).toBeTruthy();
    expect(screen.getByText("Ready")).toBeTruthy();
  });

  it("suppresses the native context menu after the shell mounts", async () => {
    render(<App />);
    await screen.findByRole("button", { name: /^start$/i });

    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });

  it("renders the dock strip (not the workspace header) when boot state is docked", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "top" } };
    render(<App />);

    // Docked form swaps the whole shell for the strip; the normal-form header
    // (Views control) is not mounted.
    expect(await screen.findByTestId("dock-strip")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Views" })).toBeNull();
  });

  it("restores the normal window to ask about a saved crash report after a docked boot", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    settingsStore.patch({ askToSendCrashReports: true });
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "top" } };
    vi.mocked(readPendingCrashReport).mockResolvedValue({
      schemaVersion: 1,
      id: "20260916T120000Z-01234567",
      createdAt: "2026-09-16T12:00:00Z",
      sessionId: "session-a",
      kind: "rust_panic",
      app: { version: "0.15.4", os: "windows", arch: "x86_64" },
      error: { message: "Synthetic docked-boot panic" },
      logs: [],
    });

    render(<App />);

    await waitFor(() => expect(exitDock).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("heading", { name: "PLVS Quit Unexpectedly" })).toBeTruthy();
    expect(screen.queryByTestId("dock-strip")).toBeNull();
  });

  it("enters Dock on macOS when applying a Dock preset", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: false, edge: "top" } };
    presetsStore.patch({
      list: [
        {
          id: "mac-dock-preset",
          name: "Mac Mix",
          tree: { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
          panelControlsById: {},
          dock: { enabled: true, edge: "top" },
        },
      ],
      activeId: null,
      dirty: false,
    });
    render(<App />);

    const viewsButton = await screen.findByRole("button", { name: "Views" });
    expect(screen.queryByTestId("dock-strip")).toBeNull();
    fireEvent.click(viewsButton);
    expect(screen.getByRole("combobox", { name: "Dock position" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Presets" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply preset Mac Mix" }));

    await waitFor(() =>
      expect(presetsStore.read()).toMatchObject({ activeId: "mac-dock-preset", dirty: false })
    );
    expect(enterDock).toHaveBeenCalled();
    expect(screen.getByTestId("dock-strip")).toBeTruthy();
  });

  it("applies monitor from a dock preset", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "top", monitor: "\\\\.\\DISPLAY1", reserveSpace: true },
    };
    presetsStore.patch({
      list: [
        {
          id: "dock-reserved",
          name: "Reserved",
          tree: { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
          panelControlsById: {},
          dock: {
            enabled: true,
            edge: "top",
            monitor: "\\\\.\\DISPLAY2",
            reserveSpace: true,
            modules: ["level"],
          },
        },
      ],
      activeId: null,
      dirty: false,
    });
    render(<App />);
    await waitFor(() => expect(tauriEventHandlers.has("dock-accessory://action")).toBe(true));

    await act(async () => {
      tauriEventHandlers.get("dock-accessory://action")({
        payload: {
          surface: "dock-editor",
          type: "apply-preset",
          revision: 1,
          payload: { presetId: "dock-reserved" },
        },
      });
    });

    await waitFor(() =>
      expect(enterDock).toHaveBeenCalledWith(
        "top",
        true,
        "\\\\.\\DISPLAY2",
        undefined,
        "preset",
        true
      )
    );
    expect(setDockReserveSpace).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(presetsStore.read()).toMatchObject({ activeId: "dock-reserved", dirty: false })
    );
  });

  it("applies only Above Full Screen when nothing else in the Dock form differs", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "top", monitor: "\\\\.\\DISPLAY1", reserveSpace: true },
    };
    presetsStore.patch({
      list: [
        {
          id: "dock-stepping-aside",
          name: "Stepping aside",
          tree: { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
          panelControlsById: {},
          dock: {
            enabled: true,
            edge: "top",
            monitor: "\\\\.\\DISPLAY1",
            reserveSpace: true,
            aboveFullScreen: false,
            modules: ["level"],
          },
        },
      ],
      activeId: null,
      dirty: false,
    });
    render(<App />);
    await waitFor(() => expect(tauriEventHandlers.has("dock-accessory://action")).toBe(true));

    await act(async () => {
      tauriEventHandlers.get("dock-accessory://action")({
        payload: {
          surface: "dock-editor",
          type: "apply-preset",
          revision: 1,
          payload: { presetId: "dock-stepping-aside" },
        },
      });
    });

    await waitFor(() =>
      expect(setDockAboveFullScreen).toHaveBeenCalledWith({ enabled: false, origin: "preset" })
    );
    expect(enterDock).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(presetsStore.read()).toMatchObject({ activeId: "dock-stepping-aside", dirty: false })
    );
  });

  it("selects and reorders Loudness Profiles from the Dock editor through the main window", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    window.__PLVS_INITIAL_STATE__ = { dockState: { enabled: true, edge: "top" } };
    const second = { ...TEST_PROFILE, id: "second-profile", name: "Second profile" };
    settingsStore.patch({
      loudnessProfiles: { active: "off", profiles: [TEST_PROFILE, second] },
    });
    render(<App />);
    await waitFor(() => expect(tauriEventHandlers.has("dock-accessory://action")).toBe(true));
    const dispatch = (type, payload, revision) =>
      tauriEventHandlers.get("dock-accessory://action")({
        payload: { surface: "dock-editor", type, revision, payload },
      });

    await act(async () => {
      dispatch("select-loudness-profile", { selection: "profile:test-profile" }, 1);
    });
    await waitFor(() =>
      expect(settingsStore.read().loudnessProfiles.active).toBe("profile:test-profile")
    );

    await act(async () => {
      dispatch("reorder-loudness-profiles", { profileIds: ["second-profile", "test-profile"] }, 2);
    });
    await waitFor(() =>
      expect(settingsStore.read().loudnessProfiles.profiles.map((profile) => profile.id)).toEqual([
        "second-profile",
        "test-profile",
      ])
    );
    expect(settingsStore.read().loudnessProfiles.active).toBe("profile:test-profile");
  });

  it("restores a normal preset's bounds and window attributes in one Dock exit", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "top", monitor: "\\\\.\\DISPLAY2" },
    };
    settingsStore.patch({
      focusView: { autoHideControls: false, compactPanels: false, borderless: true },
      windowPinned: true,
    });
    const bounds = { x: 10, y: 20, width: 800, height: 600, isMaximized: false };
    presetsStore.patch({
      list: [
        {
          id: "normal",
          name: "Normal",
          tree: { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
          panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
          panelOrder: ["spectrum"],
          panelControlsById: {},
          dock: { enabled: false },
          windowBounds: bounds,
          windowPinned: false,
          focusView: { autoHideControls: false, compactPanels: false, borderless: false },
        },
      ],
      activeId: null,
      dirty: false,
    });
    render(<App />);
    await waitFor(() => expect(tauriEventHandlers.has("dock-accessory://action")).toBe(true));

    await act(async () => {
      tauriEventHandlers.get("dock-accessory://action")({
        payload: {
          surface: "dock-editor",
          type: "apply-preset",
          revision: 1,
          payload: { presetId: "normal" },
        },
      });
    });

    await waitFor(() =>
      expect(exitDock).toHaveBeenCalledWith({
        origin: "preset",
        decorations: true,
        alwaysOnTop: false,
        bounds,
      })
    );
    await waitFor(() =>
      expect(presetsStore.read()).toMatchObject({ activeId: "normal", dirty: false })
    );
  });

  it("serializes rapid reserve toggles from the dock header", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "bottom", reserveSpace: false },
    };
    /** @type {(value?: unknown) => void} */
    let releaseFirst;
    vi.mocked(setDockReserveSpace).mockImplementationOnce(
      () => new Promise((resolve) => (releaseFirst = resolve))
    );
    render(<App />);
    await waitFor(() => expect(tauriEventHandlers.has("dock-accessory://action")).toBe(true));
    const dispatchToggle = (revision) =>
      tauriEventHandlers.get("dock-accessory://action")({
        payload: {
          surface: "dock-header",
          type: "toggle-reserve-space",
          revision,
          payload: {},
        },
      });

    await act(async () => {
      dispatchToggle(1);
      dispatchToggle(2);
      await Promise.resolve();
    });

    expect(setDockReserveSpace).toHaveBeenCalledTimes(1);
    expect(setDockReserveSpace).toHaveBeenLastCalledWith({ enabled: true, edge: "bottom" });

    releaseFirst();
    await waitFor(() => expect(setDockReserveSpace).toHaveBeenCalledTimes(2));
    expect(setDockReserveSpace).toHaveBeenLastCalledWith({ enabled: false, edge: "bottom" });
  });

  it("shows Dock controls automatically when capture cannot start", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "bottom", reserveSpace: false },
    };
    render(<App />);
    const start = await screen.findByRole("button", { name: /^start$/i });
    vi.mocked(listAudioDevices).mockRejectedValueOnce(new Error("Capture source disconnected"));
    fireEvent.click(start);
    await waitFor(() => {
      const snapshot = /** @type {{payload?: any}} */ (
        vi
          .mocked(emitTo)
          .mock.calls.filter(
            ([surface, eventName]) =>
              surface === "dock-header" && eventName === "dock-accessory://state"
          )
          .at(-1)?.[2]
      );
      expect(snapshot?.payload?.visible).toBe(true);
      expect(snapshot?.payload?.statusItems?.[0]?.requiresAttention).toBe(true);
    });
  });

  it("keeps reserve-space errors in status without forcing the Dock header open", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "bottom", reserveSpace: false },
    };
    vi.mocked(setDockReserveSpace).mockRejectedValueOnce(
      new Error("ABM_NEW rejected registration")
    );
    render(<App />);
    await waitFor(() => expect(tauriEventHandlers.has("dock-accessory://action")).toBe(true));

    act(() => {
      tauriEventHandlers.get("dock-accessory://action")({
        payload: {
          surface: "dock-header",
          type: "toggle-reserve-space",
          revision: 1,
          payload: {},
        },
      });
    });

    /** @type {any} */
    let headerSnapshot;
    await waitFor(() => {
      headerSnapshot = vi
        .mocked(emitTo)
        .mock.calls.filter(
          ([surface, eventName]) =>
            surface === "dock-header" && eventName === "dock-accessory://state"
        )
        .at(-1)?.[2];
      expect(headerSnapshot?.payload?.statusItems?.[0]?.text).toBe("Screen Space Not Reserved");
      expect(headerSnapshot?.payload?.visible).toBe(false);
    });
    expect(setDockAccessories).not.toHaveBeenCalledWith(
      expect.objectContaining({ headerVisible: true })
    );
    fireEvent.click(
      screen.getByRole("button", { name: /show toolbar.*screen space not reserved/i })
    );
    await waitFor(() => {
      headerSnapshot = vi
        .mocked(emitTo)
        .mock.calls.filter(
          ([surface, eventName]) =>
            surface === "dock-header" && eventName === "dock-accessory://state"
        )
        .at(-1)?.[2];
      expect(headerSnapshot?.payload?.visible).toBe(true);
    });
    act(() => {
      tauriEventHandlers.get("dock-accessory://action")({
        payload: {
          surface: "dock-header",
          type: "header-ready",
          revision: headerSnapshot.revision,
          payload: { presentationId: headerSnapshot.payload.presentationId },
        },
      });
    });
    await waitFor(() =>
      expect(setDockAccessories).toHaveBeenCalledWith(
        expect.objectContaining({ headerVisible: true })
      )
    );
    await waitFor(() =>
      expect(
        vi
          .mocked(emitTo)
          .mock.calls.some(
            ([surface, eventName, snapshot]) =>
              surface === "dock-header" &&
              eventName === "dock-accessory://state" &&
              /** @type {Record<string, any>} */ (snapshot)?.payload?.notice?.text ===
                "Screen Space Not Reserved" &&
              /** @type {Record<string, any>} */ (snapshot).payload.notice.details ===
                "Dock remains an overlay. Try turning on Reserve Space again.\nError: ABM_NEW rejected registration"
          )
      ).toBe(true)
    );
  });

  it("restores the main window when Dock accessory controls cannot open", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "bottom", reserveSpace: false },
    };
    vi.mocked(setDockAccessories).mockRejectedValueOnce(
      new Error("dock editor position: access denied")
    );
    render(<App />);

    await waitFor(() => expect(exitDock).toHaveBeenCalledOnce());
    expect(await screen.findByText("Dock Controls Unavailable")).toBeTruthy();
    expect(screen.queryByTestId("dock-strip")).toBeNull();
  });

  it("restores the main window when the Dock accessory windows cannot be created", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "bottom", reserveSpace: false },
    };
    vi.mocked(prepareDockAccessories).mockRejectedValueOnce(
      new Error("dock-header window: WebView2 unavailable")
    );
    render(<App />);

    await waitFor(() => expect(exitDock).toHaveBeenCalledOnce());
    expect(await screen.findByText("Dock Controls Unavailable")).toBeTruthy();
  });

  it("renders the normal shell (no dock strip) without dock boot state", async () => {
    render(<App />);
    await screen.findByRole("button", { name: /^start$/i });

    expect(screen.queryByTestId("dock-strip")).toBeNull();
  });

  it("creates the Dock accessory windows only for a docked session", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    const { unmount } = render(<App />);
    await screen.findByRole("button", { name: /^start$/i });
    expect(prepareDockAccessories).not.toHaveBeenCalled();
    unmount();

    window.__PLVS_INITIAL_STATE__ = {
      dockState: { enabled: true, edge: "bottom", reserveSpace: false },
    };
    render(<App />);
    await waitFor(() => expect(prepareDockAccessories).toHaveBeenCalled());
    expect(prepareDockAccessories).toHaveBeenCalledWith({ editor: false });
  });

  it("lists Stereo Map immediately after Waveform in Add Panel, and adds it independently", async () => {
    render(<App />);
    await screen.findByRole("button", { name: /^start$/i });

    fireEvent.click(await screen.findByRole("button", { name: "Panels" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Panel" }));

    const menuLabels = screen
      .getAllByRole("button")
      .map((el) => el.textContent)
      .filter((text) => text === "Waveform" || text === "Stereo Map");
    expect(menuLabels).toEqual(["Waveform", "Stereo Map"]);

    fireEvent.click(screen.getByRole("button", { name: "Stereo Map" }));

    // Add Panel stays on its picker view after a selection, so a second add can follow without
    // reopening it; go Back to confirm the new instance landed as a distinct, removable panel row
    // — proof the Add Panel action created an independent panel instance rather than reusing one.
    // Stereo Map is already in the first-run workspace, so this second instance gets the "2" suffix.
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByLabelText("Delete Stereo Map 2")).toBeTruthy();
  });
});
