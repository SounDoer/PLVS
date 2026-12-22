import { DEFAULT_PANEL_PRESENTATION } from "../lib/panelPresentation.js";
/** @vitest-environment jsdom */
import { buildSpectrumChannelOptions } from "../math/spectrumChannelOptions.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cwd } from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { StrictMode, useEffect, useState } from "react";
import { WorkspaceProvider, useWorkspaceStore } from "../workspace/WorkspaceContext.jsx";
import { presetsStore, settingsStore, themesStore } from "../persistence/index.js";
import { normalizePresets } from "../hooks/usePresets.js";
import { getAdapter } from "../transfer/libraryAdapters.js";
import { listCustomThemes } from "../theme/customThemesRepo.js";
import { BUILTIN_THEMES_V2 } from "../theme/builtinThemesV2.js";
import { useThemeSettings } from "../hooks/useThemeSettings.js";
import { useCustomThemeSettings } from "../hooks/useCustomThemeSettings.js";
import { BlockingEditorsProvider } from "../hooks/BlockingEditorsContext.jsx";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";
import { SceneOperationBlockedError } from "../lib/sceneOperations.js";
import { LoudnessProfileProvider, useLoudnessProfile } from "../hooks/LoudnessProfileContext.jsx";
import { useAgentControlBridge } from "./useAgentControlBridge.js";
import { presetWorkspaceView } from "../lib/presetWorkspaceView.js";
import { buildFileAnalysisReport } from "../lib/fileAnalysisReport.js";
import { commandEntriesForFamily, runningAppCommandEntries } from "./commandManifest.js";
import { canonicalManifestParams } from "./commandManifestTestFixtures.js";

import { standIn } from "../testing/standIn.js";
const CLI_V1_FIXTURES = JSON.parse(
  readFileSync(join(cwd(), "shared", "cli-v1-envelope-fixtures.json"), "utf8")
);
const goldenResult = (id) => CLI_V1_FIXTURES.find((fixture) => fixture.id === id).envelope.result;

const adapter = vi.hoisted(() => ({
  handler: null,
  order: [],
  responses: [],
  unlisten: vi.fn(),
  listen: vi.fn(async (handler) => {
    adapter.order.push("listen");
    adapter.handler = handler;
    return adapter.unlisten;
  }),
  ready: vi.fn(async () => adapter.order.push("ready")),
  notReady: vi.fn(async () => adapter.order.push("not-ready")),
  respond: vi.fn(async (response) => adapter.responses.push(response)),
}));

vi.mock("../ipc/agentControlEvents.js", () => ({
  listenForAgentControlRequests: adapter.listen,
  announceAgentControlFrontendReady: adapter.ready,
  announceAgentControlFrontendNotReady: adapter.notReady,
  respondToAgentControlRequest: adapter.respond,
}));

const runtime = {
  available: true,
  appName: "PLVS Dev",
  appVersion: "0.14.5",
  identifier: "com.soundoer.plvs.dev",
  platform: "windows",
};

const publicSettings = {
  openAtLogin: false,
  closeBehavior: "ask",
  keyboardShortcuts: {
    toggleLiveCapture: { accelerator: "CmdOrCtrl+1", global: false },
    toggleLiveSnapshot: { accelerator: "CmdOrCtrl+2", global: false },
    clear: { accelerator: "CmdOrCtrl+3", global: false },
  },
  interfaceSize: "default",
  appearance: { mode: "system", themeId: null, resolvedThemeId: "plvs-dark" },
  historyRetentionSec: 3600,
  dialogueVadEngine: "firered",
  channelLabels: { channelCount: 2, mode: "auto", roles: ["L", "R"] },
};

const settingsContext = {
  autostartReady: true,
  shortcutsReady: true,
  shortcutCapturing: false,
  shortcutRegistrationErrors: {},
  themeOptions: [
    { id: "plvs-dark", name: "Dark", kind: "builtin" },
    { id: "plvs-light", name: "Light", kind: "builtin" },
  ],
  activeEditors: [],
  dialogueDetectionActive: false,
  sourceMode: "live",
};

const transport = {
  source: "live",
  snapshot: { active: false, offsetSec: null },
  live: {
    state: "stopped",
    requestedDeviceId: "default",
    resolvedDeviceId: null,
    startedAt: null,
    atLiveEdge: true,
    error: null,
  },
  files: { activeId: null, analyzingId: null, sessions: [] },
};

const dock = {
  supported: true,
  enabled: false,
  edge: "bottom",
  monitor: null,
  reserveSpace: true,
  height: 72,
  suspended: false,
  panelsById: { waveform: { id: "waveform", moduleId: "waveform" } },
  panelOrder: ["waveform"],
  panelSizesById: {},
  controlsByPanelId: {},
};

const DEVICE_OUTPUT_ID = "lb-0123456789abcdef0123456789abcdef";
const DEVICE_INPUT_ID = "cap-fedcba9876543210fedcba9876543210";
const deviceRows = [
  {
    id: DEVICE_OUTPUT_ID,
    label: "Speakers",
    kind: "systemOutput",
    direction: "output",
    loopback: true,
    sampleRateHz: 48_000,
    channelCount: 2,
  },
  {
    id: DEVICE_INPUT_ID,
    label: "Microphone",
    kind: "input",
    direction: "input",
    loopback: false,
    sampleRateHz: 48_000,
    channelCount: 2,
  },
];
const deviceSnapshot = {
  generation: 1,
  observedAt: "2026-09-07T10:12:40.000Z",
  automatic: {
    id: "default",
    label: "Automatic",
    available: true,
    resolved: { label: "Speakers", sampleRateHz: 48_000, channelCount: 2 },
  },
  devices: deviceRows,
  truncated: false,
  allDevices: deviceRows,
  signature: "device-fixture",
  requestedId: "default",
  migrationState: null,
  inventoryReady: true,
};
const deviceLiveStopped = { state: "stopped", transition: null, usingRequestedSelection: false };
const defaultView = {
  pinned: false,
  focusView: { autoHideControls: false, compactPanels: false, borderless: false },
  surfaceOpacity: 100,
  dockSurfaceOpacity: 100,
  glassEnabled: false,
};

const MUTATION_METHODS = new Set([
  "workspace.applyLayout",
  "panel.update",
  "panel.reset",
  "axis.shared.update",
  "axis.shared.reset",
  "axis.panel.update",
  "axis.panel.reset",
  "preset.save",
  "preset.update",
  "preset.apply",
  "preset.rename",
  "preset.delete",
  "preset.reorder",
  "config.import",
  "settings.update",
  "view.update",
  "view.reset",
  "device.select",
  "transport.source.live",
  "transport.source.file",
  "transport.live.start",
  "transport.live.stop",
  "transport.live.clear",
  "transport.snapshot.select",
  "transport.snapshot.clear",
  "transport.file.analyze",
  "transport.file.reanalyze",
  "transport.file.stop",
  "transport.file.select",
  "transport.file.remove",
  "transport.file.clear",
  "dock.enter",
  "dock.exit",
  "dock.layout.apply",
  "dock.panel.update",
  "dock.panel.reset",
  "preset.import",
  "theme.import",
  "theme.select",
  "theme.followSystem",
  "theme.create",
  "theme.update",
  "theme.rename",
  "theme.duplicate",
  "theme.delete",
  "theme.reorder",
  "loudnessProfile.import",
  "loudnessProfile.select",
  "loudnessProfile.create",
  "loudnessProfile.update",
  "loudnessProfile.rename",
  "loudnessProfile.delete",
  "loudnessProfile.reorder",
]);

/// A theme fixture has to survive Theme V2 validation: `normalizeThemeDocument` drops a bare
/// `{ id, name }` silently, so a pack built from one arrives with an empty `items` array.
function makeTheme(id, name) {
  return { ...structuredClone(BUILTIN_THEMES_V2["plvs-dark"]), id, name };
}

function seedThemeLibrary(themes) {
  getAdapter("themes").append(themes);
}

function readThemeLibrary() {
  return getAdapter("themes")
    .list()
    .map(({ id, name }) => ({ id, name }));
}

function request(method, params = {}, id = "req-1") {
  return {
    jsonrpc: "2.0",
    id,
    method,
    params:
      MUTATION_METHODS.has(method) && params.expectedRevision === undefined
        ? { ...params, expectedRevision: 0 }
        : params,
  };
}

/**
 * @param {{
 *   enabled?: boolean,
 *   flush?: (...args: any[]) => any,
 *   hasLoudnessReference?: boolean,
 *   analysisContext?: any,
 *   measurementContext?: any,
 *   loudnessProfiles?: any,
 *   loudnessProfilesFromStore?: boolean,
 *   loudnessProfile?: any,
 *   customThemes?: any,
 *   themeState?: any,
 *   themeControl?: any,
 *   capturePresetSnapshot?: (...args: any[]) => any,
 *   assertPresetOperationAllowed?: (...args: any[]) => any,
 *   agentSettings?: any,
 *   agentSettingsContext?: any,
 *   applyAgentSettings?: (...args: any[]) => any,
 *   agentView?: any,
 *   agentViewContext?: any,
 *   agentVisual?: any,
 *   trayControl?: any,
 *   agentUi?: any,
 *   agentEditorDraft?: any,
 *   agentDevelopmentFixtures?: any,
 *   agentDevelopmentPerformance?: any,
 *   applyAgentView?: (...args: any[]) => any,
 *   agentTransport?: any,
 *   chartTimestampMs?: number,
 *   controlledAgentTransport?: boolean,
 *   agentDock?: any,
 *   agentDockContext?: any,
 *   executeAgentDock?: (...args: any[]) => any,
 *   resolveAgentDock?: (...args: any[]) => any,
 *   controlledAgentSettings?: boolean,
 *   executeAgentTransport?: (...args: any[]) => any,
 *   agentDevice?: any,
 *   agentDeviceLive?: any,
 *   previewAgentDevice?: (...args: any[]) => any,
 *   commitAgentDevice?: (...args: any[]) => any,
 *   retryAgentDevicePersistence?: (...args: any[]) => any,
 *   refreshAgentApplications?: (...args: any[]) => any,
 *   beginAgentDeviceRestart?: (...args: any[]) => any,
 *   deviceRuntimeUnavailable?: boolean,
 *   deviceMixEditorOpen?: boolean,
 *   onDeviceState?: (...args: any[]) => any,
 *   presets?: any,
 *   presetLibraryFromStore?: boolean,
 *   applyPresetToWorkspace?: boolean,
 *   presetApplyFailure?: Error,
 *   afterSetPanelControls?: (store: any) => void,
 *   presetApplyBarrier?: any,
 *   exportConfiguration?: (...args: any[]) => any,
 *   importConfiguration?: (...args: any[]) => any,
 *   normalizeConfiguration?: (...args: any[]) => any,
 *   relaunchAfterConfigurationChange?: (...args: any[]) => any,
 *   onStore?: (...args: any[]) => any,
 * }} props
 */
function Harness({
  enabled = true,
  flush = vi.fn(async () => {}),
  hasLoudnessReference = false,
  analysisContext = {},
  measurementContext = {},
  loudnessProfiles = [],
  loudnessProfilesFromStore = false,
  loudnessProfile = null,
  customThemes = null,
  themeState = null,
  themeControl = null,
  capturePresetSnapshot = async () => ({ tree: { type: "leaf" }, windowPinned: false }),
  assertPresetOperationAllowed = () => {},
  agentSettings = publicSettings,
  agentSettingsContext = settingsContext,
  applyAgentSettings,
  agentView = defaultView,
  agentViewContext = {},
  agentVisual = null,
  trayControl = null,
  agentUi = {
    uiGeneration: 0,
    inspectUi: () => ({
      uiGeneration: 0,
      workbench: { instanceId: null, workspaceId: null, displayName: "PLVS" },
      window: { form: "normal", visible: true },
      activeBlockingEditors: [],
      topSurfaceId: null,
      surfaces: [],
    }),
    showSettings: async () => ({}),
    showPanelSettings: async () => ({}),
    showThemeEditor: async () => ({}),
    showLoudnessProfileEditor: async () => ({}),
    showFeedback: async () => ({}),
    closeSurface: async () => ({}),
    cancelSurface: async () => ({}),
  },
  agentEditorDraft = null,
  agentDevelopmentFixtures = null,
  agentDevelopmentPerformance = null,
  applyAgentView,
  agentTransport = transport,
  chartTimestampMs = null,
  controlledAgentTransport = false,
  agentDock = dock,
  agentDockContext = {},
  executeAgentDock,
  resolveAgentDock,
  controlledAgentSettings = false,
  executeAgentTransport,
  agentDevice = deviceSnapshot,
  agentDeviceLive = deviceLiveStopped,
  previewAgentDevice,
  commitAgentDevice,
  retryAgentDevicePersistence,
  refreshAgentApplications,
  beginAgentDeviceRestart,
  deviceRuntimeUnavailable = false,
  deviceMixEditorOpen = false,
  onDeviceState = () => {},
  presets = { activeId: null, dirty: false },
  presetLibraryFromStore = false,
  applyPresetToWorkspace = false,
  presetApplyBarrier = null,
  presetApplyFailure = null,
  afterSetPanelControls,
  exportConfiguration,
  importConfiguration,
  normalizeConfiguration,
  relaunchAfterConfigurationChange,
  onStore = () => {},
}) {
  const store = useWorkspaceStore();
  // A live library prop, so that a test needing the revision to see its own import gets one: with
  // a static prop the library signature effect can never fire. This stands in for App.jsx's chain
  // rather than reproducing it -- App.jsx reads `settings.customThemes` off `useSettings`, and the
  // hop out of `useThemeSettings` is exactly where `theme.import` once lost the update. That link
  // is covered by `hooks/useSettings.rtl.test.jsx`; do not read this harness as proof of it.
  const [subscribedThemes, setSubscribedThemes] = useState(() => listCustomThemes());
  useEffect(() => themesStore.subscribe(() => setSubscribedThemes(listCustomThemes())), []);
  // The same wiring for Presets, which `usePresets` gets from a `presetsStore` subscription. Off
  // by default: most tests here drive the Preset list through the controlled object below.
  const [subscribedPresets, setSubscribedPresets] = useState(() => presetsStore.read());
  useEffect(() => presetsStore.subscribe(() => setSubscribedPresets(presetsStore.read())), []);
  // And for Loudness Profiles, which `LoudnessProfileContext` keeps in sync with `plvs:settings`.
  // Off by default for the same reason as Presets: most tests pass the library as a static prop.
  const [subscribedProfiles, setSubscribedProfiles] = useState(() => getAdapter("loudness").list());
  useEffect(
    () => settingsStore.subscribe(() => setSubscribedProfiles(getAdapter("loudness").list())),
    []
  );
  const [presetState, setPresetState] = useState(presets);
  const [settingsState, setSettingsState] = useState(agentSettings);
  const [viewState, setViewState] = useState(agentView);
  const effectiveSettings = controlledAgentSettings ? agentSettings : settingsState;
  const [transportState, setTransportState] = useState(agentTransport);
  const [requestedTimestampMs, setRequestedTimestampMs] = useState(chartTimestampMs);
  const [deviceState, setDeviceState] = useState(() => structuredClone(agentDevice));
  const [deviceLiveState, setDeviceLiveState] = useState(agentDeviceLive);
  const [dockState, setDockState] = useState(agentDock);
  useEffect(() => setDeviceState(structuredClone(agentDevice)), [agentDevice]);
  useEffect(() => setDeviceLiveState(agentDeviceLive), [agentDeviceLive]);
  onDeviceState({
    state: deviceState,
    live: deviceLiveState,
    setState: setDeviceState,
    setLive: setDeviceLiveState,
  });
  const controlledPresets = {
    ...presetState,
    // Normalized as `usePresets` normalizes it: what the bridge is handed in the app is the
    // rendered Presets state, never the stored record.
    ...(presetLibraryFromStore ? normalizePresets(subscribedPresets) : {}),
    rename: (id, name) =>
      setPresetState((current) => ({
        ...current,
        list: current.list.map((preset) => (preset.id === id ? { ...preset, name } : preset)),
      })),
    remove: (id) =>
      setPresetState((current) => ({
        ...current,
        list: current.list.filter((preset) => preset.id !== id),
        activeId: current.activeId === id ? null : current.activeId,
        dirty: current.activeId === id ? false : current.dirty,
      })),
    reorder: (ids) =>
      setPresetState((current) => {
        const byId = new Map(current.list.map((preset) => [preset.id, preset]));
        return { ...current, list: ids.map((id) => byId.get(id)) };
      }),
    captureSnapshot: capturePresetSnapshot,
    assertSceneOperationAllowed: assertPresetOperationAllowed,
    saveSnapshot: (name, snapshot) => {
      const preset = { id: "preset-new", name, ...snapshot };
      setPresetState((current) => ({
        list: [...current.list, preset],
        activeId: preset.id,
        dirty: false,
      }));
      return preset;
    },
    updateSnapshot: (id, snapshot) => {
      let updated = null;
      setPresetState((current) => ({
        list: current.list.map((preset) => {
          if (preset.id !== id) return preset;
          updated = { id, name: preset.name, ...snapshot };
          return updated;
        }),
        activeId: id,
        dirty: false,
      }));
      return updated;
    },
    activateSnapshot: (id) => {
      setPresetState((current) => ({ ...current, activeId: id, dirty: false }));
      return true;
    },
    applySnapshot: async (id, { presetOverride = null } = {}) => {
      if (applyPresetToWorkspace) {
        const preset =
          presetOverride?.id === id
            ? presetOverride
            : presetState.list.find((entry) => entry.id === id);
        // What the real applySnapshot does: the Workspace it installs is the *migrated* view of
        // the Preset, never the stored record itself.
        if (preset) store.replaceWorkspace(presetWorkspaceView(preset));
      }
      if (presetApplyBarrier) await presetApplyBarrier;
      if (presetApplyFailure) throw presetApplyFailure;
      setPresetState((current) => ({ ...current, activeId: id, dirty: false }));
      return true;
    },
    preflightApplySnapshot: () => true,
    resolvePresetWindowBounds: async (preset) => preset.windowBounds,
  };
  onStore(store);
  const executeTransport =
    executeAgentTransport ??
    (async (method, params) => {
      if (method === "transport.source.file") {
        setTransportState((current) => ({ ...current, source: "file" }));
      } else if (method === "transport.source.live") {
        setTransportState((current) => ({ ...current, source: "live" }));
      } else if (method === "transport.live.start") {
        setTransportState((current) => ({
          ...current,
          source: "live",
          live: { ...current.live, state: "running", resolvedDeviceId: "device-1" },
        }));
      } else if (method === "transport.snapshot.select") {
        setRequestedTimestampMs(null);
        setTransportState((current) => ({
          ...current,
          snapshot: { active: true, offsetSec: params.offsetSec },
          live: { ...current.live, atLiveEdge: false },
        }));
      } else if (method === "transport.snapshot.clear") {
        setTransportState((current) => ({
          ...current,
          snapshot: { active: false, offsetSec: null },
          live: { ...current.live, atLiveEdge: true },
        }));
      } else if (method === "transport.file.analyze" || method === "transport.file.reanalyze") {
        const sessionId = method === "transport.file.analyze" ? "file-new" : params.sessionId;
        const runId = 2;
        setTransportState((current) => {
          const existing = current.files.sessions.find(({ id }) => id === sessionId);
          const session = {
            ...(existing ?? {
              id: sessionId,
              path: params.path,
              fileName: "test.wav",
            }),
            state: "analyzing",
            runId,
            runOutcome: null,
            error: null,
          };
          return {
            ...current,
            source: "file",
            files: {
              activeId: sessionId,
              analyzingId: sessionId,
              sessions: [...current.files.sessions.filter(({ id }) => id !== sessionId), session],
            },
          };
        });
        return { sessionId, runId };
      }
      return {};
    });
  const executeDock =
    executeAgentDock ??
    (async (_method, projected) => {
      const effective = resolveAgentDock?.(projected) ?? projected;
      setDockState(effective);
      return effective;
    });
  useAgentControlBridge({
    enabled,
    runtime,
    workspace: store.state,
    replaceWorkspace: store.replaceWorkspace,
    setPanelControlsForPanel: (id, controls) => {
      store.setPanelControlsForPanel(id, controls);
      afterSetPanelControls?.(store);
    },
    waitForWorkspacePersistenceEnqueue: store.waitForWorkspacePersistenceEnqueue,
    presets: controlledPresets,
    settings: effectiveSettings,
    settingsContext: agentSettingsContext,
    applySettings: applyAgentSettings ?? (async (next) => setSettingsState(next)),
    viewContext: {
      view: viewState,
      platform: "windows",
      docked: false,
      ...agentViewContext,
      applyView:
        applyAgentView ??
        (async (next) => {
          setViewState(next);
          setPresetState((current) => ({ ...current, dirty: true }));
        }),
    },
    visual: agentVisual,
    trayControl,
    uiNavigation: agentUi,
    editorDraft: agentEditorDraft,
    developmentFixtures: agentDevelopmentFixtures,
    developmentPerformance: agentDevelopmentPerformance,
    transport: controlledAgentTransport ? agentTransport : transportState,
    transportContext: {
      requestedTimestampMs,
      docked: dockState.enabled,
      historyAvailable: true,
      historyMaxOffsetSec: 90,
    },
    executeTransport,
    device: {
      snapshot: deviceState,
      live: deviceLiveState,
      runtimeUnavailable: deviceRuntimeUnavailable,
      mixEditorOpen: deviceMixEditorOpen,
      previewSelection: previewAgentDevice
        ? (deviceId) => previewAgentDevice(deviceId, { setDeviceState, setDeviceLiveState })
        : async (deviceId) => {
            if (deviceId === "default") {
              return { label: "Speakers", sampleRateHz: 48_000, channels: 2 };
            }
            const match = deviceState.allDevices.find(({ id }) => id === deviceId);
            if (!match) throw new Error("device missing");
            return {
              label: match.label,
              sampleRateHz: match.sampleRateHz,
              channels: match.channelCount,
            };
          },
      commitSelection: commitAgentDevice
        ? (deviceId) => commitAgentDevice(deviceId, { setDeviceState, setDeviceLiveState })
        : async (deviceId) => setDeviceState((current) => ({ ...current, requestedId: deviceId })),
      retrySelectionPersistence: retryAgentDevicePersistence,
      refreshApplications: refreshAgentApplications
        ? () => refreshAgentApplications({ setDeviceState })
        : undefined,
      beginRestart: beginAgentDeviceRestart
        ? () => beginAgentDeviceRestart({ setDeviceState, setDeviceLiveState })
        : () => {
            setDeviceLiveState((current) => ({
              ...current,
              state: "running",
              transition: null,
              usingRequestedSelection: true,
            }));
            return Promise.resolve();
          },
    },
    dock: dockState,
    dockContext: {
      platform: "windows",
      monitors: [],
      sourceMode: "live",
      activeEditors: [],
      ...agentDockContext,
    },
    executeDock,
    hasLoudnessReference,
    analysisContext,
    measurementContext,
    loudnessProfiles: loudnessProfilesFromStore ? subscribedProfiles : loudnessProfiles,
    loudnessProfile,
    customThemes: customThemes ?? subscribedThemes,
    theme: themeState ? { state: themeState, control: themeControl } : null,
    flush,
    ...(exportConfiguration ? { exportConfiguration } : {}),
    ...(importConfiguration ? { importConfiguration } : {}),
    ...(normalizeConfiguration ? { normalizeConfiguration } : {}),
    ...(relaunchAfterConfigurationChange ? { relaunchAfterConfigurationChange } : {}),
  });
  return null;
}

/** @param {{ onProfile?: (...args: any[]) => any, [key: string]: any }} props */
function ProfileHarness({ onProfile = () => {}, ...props }) {
  const loudnessProfile = useLoudnessProfile();
  onProfile(loudnessProfile);
  return <Harness {...props} loudnessProfile={loudnessProfile} presetLibraryFromStore />;
}

function mountWithProfiles(options = {}) {
  let store = null;
  let profile = null;
  const rendered = render(
    <WorkspaceProvider>
      <LoudnessProfileProvider>
        <ProfileHarness
          {...options}
          onStore={(next) => (store = next)}
          onProfile={(next) => (profile = next)}
        />
      </LoudnessProfileProvider>
    </WorkspaceProvider>
  );
  return {
    ...rendered,
    get store() {
      return store;
    },
    get profile() {
      return profile;
    },
  };
}

/** @param {{ onTheme?: (...args: any[]) => any, [key: string]: any }} props */
function ThemeHarness({ onTheme = () => {}, ...props }) {
  const themeSettings = useThemeSettings();
  const theme = useCustomThemeSettings({
    themeSettings,
    setSettingsOpen: vi.fn(),
    makeId: () => "custom-editor",
  });
  onTheme(theme);
  return (
    <Harness
      {...props}
      themeState={theme.themeControl.readState()}
      themeControl={theme.themeControl}
    />
  );
}

function mountWithThemes(options = {}) {
  let theme = null;
  const rendered = render(
    <WorkspaceProvider>
      <BlockingEditorsProvider>
        <ThemeHarness {...options} onTheme={(next) => (theme = next)} />
      </BlockingEditorsProvider>
    </WorkspaceProvider>
  );
  return {
    ...rendered,
    get theme() {
      return theme;
    },
  };
}

function mount(options = {}) {
  let store = null;
  const rendered = render(
    <WorkspaceProvider>
      <Harness {...options} onStore={(next) => (store = next)} />
    </WorkspaceProvider>
  );
  return {
    ...rendered,
    get store() {
      return store;
    },
  };
}

// `waitFor` only rechecks a condition that is not a DOM mutation on its 50ms interval, which cost
// about 78ms per request here and made this file the longest in the suite. Stepping one macrotask
// at a time follows the bridge instead. Each step is its own `act`, because holding one `act`
// open across the wait defers the renders that many commands need before they can respond.
async function adapterSettles(check, what) {
  const deadline = performance.now() + 1000;
  while (!check()) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function waitUntilReady() {
  await adapterSettles(() => adapter.ready.mock.calls.length >= 1, "frontend ready");
  expect(adapter.ready).toHaveBeenCalledTimes(1);
}

async function send(raw) {
  act(() => adapter.handler(raw));
  await adapterSettles(
    () => adapter.responses.some((response) => response.requestId === raw.id),
    `response ${raw.id}`
  );
  return adapter.responses.find((response) => response.requestId === raw.id);
}

function createDeferred() {
  /** @type {(value?: any) => void} */
  let resolve;
  const promise = new Promise((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function visualControl(overrides = {}) {
  return {
    platformCapabilities: {
      platform: "windows",
      screenshot: {
        available: true,
        targets: ["main", "workspace", "panel", "dockHeader", "dockEditor"],
      },
      recording: { available: false, targets: [], audioSources: [], cursorModes: [] },
    },
    getRuntime: () => ({
      windowForm: "normal",
      sourceMode: "live",
      availableScreenshotTargets: ["main", "workspace", "panel"],
      availableAudioSources: ["none", "measuredSource"],
    }),
    settle: vi.fn(
      async (
        target,
        { expectedRevision, getRevision, expectedUiGeneration, getUiGeneration = () => 0 }
      ) => {
        const revision = getRevision();
        if (expectedRevision !== undefined && revision !== expectedRevision) {
          throw {
            reason: "revisionConflict",
            details: { expectedRevision, currentRevision: revision },
          };
        }
        const uiGeneration = getUiGeneration();
        if (expectedUiGeneration !== undefined && uiGeneration !== expectedUiGeneration) {
          throw {
            reason: "uiGenerationConflict",
            details: { expectedUiGeneration, currentUiGeneration: uiGeneration },
          };
        }
        return {
          target,
          windowLabel: "main",
          rect: { x: 10, y: 20, width: 300, height: 200 },
          viewport: { width: 800, height: 600 },
          devicePixelRatio: 1.25,
          revision,
          uiGeneration,
        };
      }
    ),
    captureScreenshot: vi.fn(async () => ({
      artifactId: "art-1",
      kind: "screenshot",
      mediaType: "image/png",
      stagedPath: "C:\\private\\agent-artifacts\\art-1.png",
      width: 375,
      height: 250,
      bytes: 1234,
      sha256: "a".repeat(64),
      createdAt: "2026-09-07T12:00:00Z",
    })),
    startRecording: vi.fn(async ({ audio } = {}) => ({
      recordingId: `rec-${"a".repeat(32)}`,
      state: "recording",
      video: { width: 376, height: 250, fps: 30, codec: "h264" },
      audio: { source: audio ?? "none" },
      limits: { maxDurationSeconds: 60, maxArtifactBytes: 2147483648 },
    })),
    inspectRecording: vi.fn(async (recordingId) => ({
      recordingId,
      state: "recording",
      durationMs: 100,
      capturedFrames: 3,
      droppedFrames: 0,
      bytes: 1000,
    })),
    stopRecording: vi.fn(async (recordingId) => ({ recordingId, state: "stopping" })),
    updateRecordingGeometry: vi.fn(async () => {}),
    updateRecordingAudioState: vi.fn(async () => {}),
    subscribe: vi.fn(() => vi.fn()),
    setRecordingState: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  window.matchMedia = standIn(
    vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  );
  adapter.handler = null;
  adapter.order.length = 0;
  adapter.responses.length = 0;
  adapter.unlisten.mockClear();
  adapter.listen.mockClear();
  adapter.ready.mockClear();
  adapter.notReady.mockClear();
  adapter.respond.mockClear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("useAgentControlBridge", () => {
  it("installs the listener before ready and withdraws readiness on unmount", async () => {
    const view = mount();
    await waitUntilReady();
    expect(adapter.order.slice(0, 2)).toEqual(["listen", "ready"]);

    view.unmount();
    expect(adapter.unlisten).toHaveBeenCalledTimes(1);
    expect(adapter.notReady).toHaveBeenCalledTimes(1);
  });

  it("describes and inspects only the exact mounted editor draft without exposing its internal id", async () => {
    const inspect = vi.fn(() => ({
      document: { id: "internal", name: "Draft", referenceLufs: -23, rules: [] },
      draftGeneration: 4,
      dirty: true,
      stale: false,
      canUndo: false,
      canRedo: false,
    }));
    mount({
      agentEditorDraft: { inspect },
      agentUi: {
        inspectUi: () => ({
          uiGeneration: 8,
          surfaces: [
            {
              surfaceId: `ui-${"a".repeat(16)}`,
              kind: "loudnessProfileEditor",
              target: { intent: "create", draftId: "draft-public" },
            },
          ],
        }),
      },
    });
    await waitUntilReady();

    const described = await send(
      request("editorDraft.describe", { kind: "loudness-profile" }, "draft-describe")
    );
    expect(described.result).toMatchObject({
      revision: 0,
      kind: "loudnessProfile",
      history: { undo: false, redo: false },
      operations: expect.arrayContaining(["setName", "addRule", "reorderRules"]),
    });

    const inspected = await send(
      request(
        "editorDraft.inspect",
        { kind: "loudness-profile", surfaceId: `ui-${"a".repeat(16)}` },
        "draft-inspect"
      )
    );
    expect(inspect).toHaveBeenCalledWith("loudnessProfile", `ui-${"a".repeat(16)}`);
    expect(inspected.result).toMatchObject({
      revision: 0,
      uiGeneration: 8,
      draftGeneration: 4,
      kind: "loudnessProfile",
      surfaceId: `ui-${"a".repeat(16)}`,
      dirty: true,
      stale: false,
      document: { name: "Draft", referenceLufs: -23, rules: [] },
      target: { intent: "create", draftId: "draft-public" },
    });
    expect(inspected.result.document).not.toHaveProperty("id");
  });

  it("checks all three tokens before one atomic Theme patch and leaves revision unchanged", async () => {
    const surfaceId = `ui-${"a".repeat(16)}`;
    let uiGeneration = 5;
    let snapshot = {
      document: {
        ...structuredClone(BUILTIN_THEMES_V2["plvs-dark"]),
        id: "custom-draft",
        name: "Before",
      },
      draftGeneration: 2,
      dirty: false,
      stale: false,
      canUndo: false,
      canRedo: false,
    };
    const commit = vi.fn((kind, exactSurfaceId, document) => {
      expect([kind, exactSurfaceId]).toEqual(["theme", surfaceId]);
      snapshot = {
        ...snapshot,
        document,
        draftGeneration: 3,
        dirty: true,
        canUndo: true,
      };
      uiGeneration = 6;
      return true;
    });
    mount({
      agentEditorDraft: {
        inspect: () => structuredClone(snapshot),
        commit,
      },
      agentUi: {
        inspectUi: () => ({
          uiGeneration,
          topSurfaceId: surfaceId,
          surfaces: [
            {
              surfaceId,
              kind: "themeEditor",
              dirty: snapshot.dirty,
              target: { draftId: "draft-public" },
            },
          ],
        }),
      },
    });
    await waitUntilReady();

    const stale = await send(
      request(
        "editorDraft.patch",
        {
          kind: "theme",
          surfaceId,
          patch: { operations: [{ op: "setName", name: "After" }] },
          expectedRevision: 0,
          expectedUiGeneration: 5,
          expectedDraftGeneration: 1,
        },
        "draft-stale"
      )
    );
    expect(stale.error.data.reason).toBe("draftGenerationConflict");
    expect(commit).not.toHaveBeenCalled();

    const changed = await send(
      request(
        "editorDraft.patch",
        {
          kind: "theme",
          surfaceId,
          patch: { operations: [{ op: "setName", name: "After" }] },
          expectedRevision: 0,
          expectedUiGeneration: 5,
          expectedDraftGeneration: 2,
        },
        "draft-patch"
      )
    );
    expect(commit).toHaveBeenCalledTimes(1);
    expect(changed.result).toMatchObject({
      changed: true,
      action: "editorDraft.patch",
      revision: 0,
      uiGeneration: 6,
      draftGeneration: 3,
      dirty: true,
      document: { name: "After" },
    });
  });

  it.each(["theme", "loudness-profile"])(
    "saves %s through the real owner, flushes, and closes the exact draft",
    async (kind) => {
      const surfaceId = `ui-${"a".repeat(16)}`;
      let view;
      const owner = () => (kind === "theme" ? view.theme.editor : view.profile);
      const isOpen = () =>
        kind === "theme" ? view.theme.editor.isEditing : view.profile.draft != null;
      const flush = vi.fn(async () => {});
      const options = {
        flush,
        agentEditorDraft: {
          inspect: () => owner().inspectDraft(),
          save: () => owner().saveForControl(),
        },
        agentUi: {
          inspectUi: () => ({
            uiGeneration: isOpen() ? 3 : 4,
            topSurfaceId: isOpen() ? surfaceId : null,
            surfaces: isOpen() ? [{ surfaceId }] : [],
            activeBlockingEditors: isOpen() ? [kind === "theme" ? "theme" : "loudnessProfile"] : [],
          }),
        },
      };
      view = kind === "theme" ? mountWithThemes(options) : mountWithProfiles(options);
      await waitUntilReady();
      act(() => {
        if ("theme" in view) view.theme.createCustomTheme();
        else view.profile.beginCreate();
      });
      act(() => {
        if (kind === "theme") owner().setName("Saved Draft");
        else owner().setDraftName("Saved Draft");
      });
      const baseline = await send(request("app.inspect", {}, "save-baseline"));
      const params = {
        kind,
        surfaceId,
        expectedRevision: baseline.result.revision,
        expectedUiGeneration: 3,
        expectedDraftGeneration: owner().inspectDraft().draftGeneration,
      };
      const result = await send(request("editorDraft.save", params, "save-draft"));
      expect(result.error).toBeUndefined();
      expect(result.result).toMatchObject({
        action: "editorDraft.save",
        status: "completed",
        changed: true,
        revision: baseline.result.revision + 1,
        uiGeneration: 4,
        document: { name: "Saved Draft" },
      });
      expect(flush).toHaveBeenCalledTimes(1);
      expect(isOpen()).toBe(false);
      const replay = await send(request("editorDraft.save", params, "save-replay"));
      expect(replay.error.data.reason).toBe("revisionConflict");
      expect(flush).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    [{ expectedRevision: 9 }, {}, "revisionConflict"],
    [{ expectedUiGeneration: 9 }, {}, "uiGenerationConflict"],
    [{ expectedDraftGeneration: 9 }, {}, "draftGenerationConflict"],
    [{}, { stale: true }, "draftStale"],
  ])("refuses Save before mutation for %j and draft %j (%s)", async (overrides, draft, reason) => {
    const surfaceId = `ui-${"a".repeat(16)}`;
    const save = vi.fn();
    const flush = vi.fn();
    mount({
      flush,
      agentEditorDraft: { inspect: () => ({ draftGeneration: 2, ...draft }), save },
      agentUi: {
        inspectUi: () => ({ uiGeneration: 3, topSurfaceId: surfaceId, surfaces: [{ surfaceId }] }),
      },
    });
    await waitUntilReady();
    const result = await send(
      request(
        "editorDraft.save",
        {
          kind: "theme",
          surfaceId,
          expectedRevision: 0,
          expectedUiGeneration: 3,
          expectedDraftGeneration: 2,
          ...overrides,
        },
        "refused-save"
      )
    );
    expect(result.error.data.reason).toBe(reason);
    expect(save).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("reports the saved resource and committed revision when persistence fails", async () => {
    const surfaceId = `ui-${"a".repeat(16)}`;
    let view;
    const flush = vi.fn(async () => {
      throw new Error("disk unavailable");
    });
    view = mountWithThemes({
      flush,
      agentEditorDraft: {
        inspect: () => view.theme.editor.inspectDraft(),
        save: () => view.theme.editor.saveForControl(),
      },
      agentUi: {
        inspectUi: () => ({
          uiGeneration: 3,
          topSurfaceId: surfaceId,
          surfaces: view.theme.editor.isEditing ? [{ surfaceId }] : [],
        }),
      },
    });
    await waitUntilReady();
    act(() => view.theme.createCustomTheme());
    const response = await send(
      request(
        "editorDraft.save",
        {
          kind: "theme",
          surfaceId,
          expectedRevision: 0,
          expectedUiGeneration: 3,
          expectedDraftGeneration: 0,
        },
        "save-disk-error"
      )
    );
    expect(response.error.data).toMatchObject({
      reason: "persistenceFailed",
      details: {
        stateCommitted: true,
        savedId: "custom-editor",
        revision: 1,
      },
    });
    expect(view.theme.editor.isEditing).toBe(false);
    expect(themesStore.read().themes["custom-editor"]).toBeDefined();
  });

  it("refuses Save underneath a nested decision without invoking its owner", async () => {
    const surfaceId = `ui-${"a".repeat(16)}`;
    const save = vi.fn();
    const flush = vi.fn();
    mount({
      flush,
      agentEditorDraft: { inspect: () => ({ draftGeneration: 0 }), save },
      agentUi: {
        inspectUi: () => ({
          uiGeneration: 3,
          topSurfaceId: `ui-${"b".repeat(16)}`,
          surfaces: [{ surfaceId }],
        }),
      },
    });
    await waitUntilReady();
    const response = await send(
      request(
        "editorDraft.save",
        {
          kind: "theme",
          surfaceId,
          expectedRevision: 0,
          expectedUiGeneration: 3,
          expectedDraftGeneration: 0,
        },
        "save-nested"
      )
    );
    expect(response.error.data.reason).toBe("uiConflict");
    expect(save).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("closes an unchanged saved draft without a persistence write or revision increment", async () => {
    const surfaceId = `ui-${"a".repeat(16)}`;
    let view;
    const flush = vi.fn();
    view = mountWithThemes({
      flush,
      agentEditorDraft: {
        inspect: () => view.theme.editor.inspectDraft(),
        save: () => view.theme.editor.saveForControl(),
      },
      agentUi: {
        inspectUi: () => ({
          uiGeneration: 3,
          topSurfaceId: surfaceId,
          surfaces: view.theme.editor.isEditing ? [{ surfaceId }] : [],
        }),
      },
    });
    await waitUntilReady();
    act(() => view.theme.createCustomTheme());
    act(() => view.theme.editor.save());
    act(() => view.theme.editCustomTheme("custom-editor"));
    const baseline = await send(request("app.inspect", {}, "clean-save-baseline"));
    const response = await send(
      request(
        "editorDraft.save",
        {
          kind: "theme",
          surfaceId,
          expectedRevision: baseline.result.revision,
          expectedUiGeneration: 3,
          expectedDraftGeneration: 0,
        },
        "clean-save"
      )
    );
    expect(response.result).toMatchObject({
      status: "completed",
      changed: false,
      revision: baseline.result.revision,
    });
    expect(flush).not.toHaveBeenCalled();
    expect(view.theme.editor.isEditing).toBe(false);
  });

  it("rescues persistence and identifies the saved resource when editor closure is not observed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const surfaceId = `ui-${"a".repeat(16)}`;
      let view;
      const flush = vi.fn(async () => {});
      view = mountWithThemes({
        flush,
        agentEditorDraft: {
          inspect: () => view.theme.editor.inspectDraft(),
          save: () => view.theme.editor.saveForControl(),
        },
        agentUi: {
          inspectUi: () => ({
            uiGeneration: 3,
            topSurfaceId: surfaceId,
            surfaces: [{ surfaceId }],
          }),
        },
      });
      await waitUntilReady();
      act(() => view.theme.createCustomTheme());
      await act(async () => {
        adapter.handler(
          request(
            "editorDraft.save",
            {
              kind: "theme",
              surfaceId,
              expectedRevision: 0,
              expectedUiGeneration: 3,
              expectedDraftGeneration: 0,
            },
            "save-not-observed"
          )
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      const response = adapter.responses.find(({ requestId }) => requestId === "save-not-observed");
      expect(response.error.data).toMatchObject({
        reason: "commitNotObserved",
        details: {
          stateCommitted: true,
          persisted: true,
          savedId: "custom-editor",
          revision: 1,
        },
      });
      expect(flush).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes every advertised manifest method through a concrete bridge path", async () => {
    const visual = visualControl({
      platformCapabilities: {
        platform: "windows",
        screenshot: {
          available: true,
          targets: ["main", "workspace", "panel", "dockHeader", "dockEditor"],
        },
        recording: {
          available: true,
          targets: ["main", "workspace"],
          audioSources: ["none", "measuredSource"],
          cursorModes: ["none", "visible"],
        },
      },
      inspectRecording: vi.fn(async (recordingId) => ({
        recordingId,
        state: "completed",
        artifact: { artifactId: "art-recording" },
      })),
    });
    mount({
      agentVisual: visual,
      trayControl: { owner: true, customPanel: true, read: async () => null },
      exportConfiguration: () => ({}),
      importConfiguration: async () => {},
      normalizeConfiguration: (configuration) => configuration,
      relaunchAfterConfigurationChange: async () => {},
      measurementContext: {
        getLiveMeasurement: () => ({ generation: 1, record: { generation: 1, sequence: 1 } }),
        liveState: "stopped",
      },
    });
    await waitUntilReady();

    const capabilities = await send(request("app.capabilities", {}, "catalog-capabilities"));
    expect(capabilities.result.methods).toEqual(
      runningAppCommandEntries.map(({ wireMethod }) => wireMethod)
    );

    for (const [index, entry] of runningAppCommandEntries.entries()) {
      let response;
      try {
        response = await send(
          request(entry.wireMethod, canonicalManifestParams(entry), `catalog-${index}`)
        );
      } catch (error) {
        throw new Error(`No bridge response for ${entry.id}`, { cause: error });
      }
      expect(response, entry.id).toBeDefined();
      expect(response.error?.data?.reason, entry.id).not.toBe("methodNotFound");
      expect(response.error?.data?.reason, entry.id).not.toBe("unsupportedMethod");
    }

    const advertised = new Set(capabilities.result.methods);
    advertised.add("orphan.command");
    expect(advertised).not.toEqual(
      new Set(runningAppCommandEntries.map(({ wireMethod }) => wireMethod))
    );
  }, 30_000);

  describe("Visual Capture", () => {
    it("describes runtime availability and returns screenshot metadata without mutating state", async () => {
      const visual = visualControl();
      const measurementContext = {
        getLiveMeasurement: () => ({ generation: 7, record: { sequence: 412 } }),
      };
      const view = mount({ agentVisual: visual, measurementContext });
      await waitUntilReady();
      const beforeWorkspace = view.store.state;

      const capabilities = await send(request("app.capabilities", {}, "visual-capabilities"));
      expect(capabilities.result.features.visual).toEqual({ screenshot: true, recording: false });
      expect(capabilities.result.methods).toEqual(
        expect.arrayContaining(["visual.describe", "visual.screenshot"])
      );
      const described = await send(request("visual.describe", {}, "visual-describe"));
      expect(described.result).toMatchObject({
        revision: 0,
        platform: "windows",
        screenshot: { available: true, format: "png" },
        recording: { available: false },
        runtime: {
          windowForm: "normal",
          availableScreenshotTargets: ["main", "workspace", "panel", "named"],
        },
      });

      const screenshot = await send(
        request(
          "visual.screenshot",
          {
            target: { kind: "workspace" },
            expectedRevision: 0,
            expectedUiGeneration: 0,
          },
          "visual-shot"
        )
      );
      expect(visual.settle).toHaveBeenCalledWith(
        { kind: "workspace" },
        expect.objectContaining({
          expectedRevision: 0,
          expectedUiGeneration: 0,
          getUiGeneration: expect.any(Function),
          signal: expect.any(AbortSignal),
        })
      );
      expect(visual.captureScreenshot).toHaveBeenCalledWith({
        windowLabel: "main",
        rect: { x: 10, y: 20, width: 300, height: 200 },
        viewport: { width: 800, height: 600 },
        devicePixelRatio: 1.25,
      });
      expect(screenshot.result).toMatchObject({
        revision: 0,
        uiGeneration: 0,
        measurement: { generation: 7, sequence: 412 },
        artifact: { artifactId: "art-1", kind: "screenshot", mediaType: "image/png" },
        target: { kind: "workspace" },
      });
      expect(view.store.state).toBe(beforeWorkspace);
      const after = await send(request("app.capabilities", {}, "visual-after"));
      expect(after.result.revision).toBe(0);
    });

    it("rejects a currently unavailable semantic target before settlement", async () => {
      const visual = visualControl({
        getRuntime: () => ({
          windowForm: "dock",
          sourceMode: "live",
          availableScreenshotTargets: ["main"],
          availableAudioSources: ["none"],
        }),
      });
      mount({ agentVisual: visual });
      await waitUntilReady();

      const response = await send(
        request("visual.screenshot", { target: { kind: "workspace" } }, "visual-unavailable")
      );

      expect(response.error).toMatchObject({ data: { reason: "targetUnavailable" } });
      expect(visual.settle).not.toHaveBeenCalled();
      expect(visual.captureScreenshot).not.toHaveBeenCalled();
    });

    it.each([
      ["panelNotFound", "settle"],
      ["panelNotVisible", "settle"],
      ["revisionConflict", "settle"],
      ["uiGenerationConflict", "settle"],
      ["renderNotSettled", "settle"],
      ["captureFailed", "capture"],
      ["artifactWriteFailed", "capture"],
    ])("maps %s to a stable public failure without an artifact", async (reason, stage) => {
      const visual = visualControl();
      if (stage === "settle") {
        visual.settle.mockRejectedValueOnce({ reason });
      } else {
        visual.captureScreenshot.mockRejectedValueOnce({ reason });
      }
      mount({ agentVisual: visual });
      await waitUntilReady();
      const response = await send(
        request("visual.screenshot", { target: { kind: "main" } }, `visual-${reason}`)
      );
      expect(response.error).toMatchObject({ data: { reason } });
      if (stage === "settle") expect(visual.captureScreenshot).not.toHaveBeenCalled();
    });

    it("keeps screenshot work outside the mutation queue and rejects a concurrent capture", async () => {
      const firstSettlement = createDeferred();
      const visual = visualControl({ settle: vi.fn(() => firstSettlement.promise) });
      mount({ agentVisual: visual });
      await waitUntilReady();

      act(() =>
        adapter.handler(request("visual.screenshot", { target: { kind: "main" } }, "visual-first"))
      );
      await waitFor(() => expect(visual.settle).toHaveBeenCalledTimes(1));
      const busy = await send(
        request("visual.screenshot", { target: { kind: "workspace" } }, "visual-busy")
      );
      expect(busy.error).toMatchObject({ data: { reason: "captureBusy" } });

      const inspection = await send(request("app.inspect", {}, "during-visual"));
      expect(inspection.result.revision).toBe(0);

      firstSettlement.resolve({
        windowLabel: "main",
        rect: { x: 0, y: 0, width: 800, height: 600 },
        viewport: { width: 800, height: 600 },
        devicePixelRatio: 1,
        revision: 0,
      });
      await waitFor(() =>
        expect(adapter.responses.some(({ requestId }) => requestId === "visual-first")).toBe(true)
      );
    });

    it("cancels an owned screenshot settlement when the bridge unmounts", async () => {
      /** @type {any} */
      let observedSignal;
      const visual = visualControl({
        settle: vi.fn((_target, { signal }) => {
          observedSignal = signal;
          return new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject({ reason: "captureFailed" }), {
              once: true,
            });
          });
        }),
      });
      const view = mount({ agentVisual: visual });
      await waitUntilReady();
      act(() =>
        adapter.handler(
          request("visual.screenshot", { target: { kind: "main" } }, "visual-unmount")
        )
      );
      await waitFor(() => expect(observedSignal).toBeInstanceOf(AbortSignal));
      view.unmount();
      expect(observedSignal.aborted).toBe(true);
      expect(visual.captureScreenshot).not.toHaveBeenCalled();
    });

    it("defaults Live recording to measured source and forwards resize privately", async () => {
      const recordingId = `rec-${"a".repeat(32)}`;
      let publishGeometry;
      const visual = visualControl({
        platformCapabilities: {
          platform: "windows",
          screenshot: { available: true, targets: ["main", "workspace"] },
          recording: {
            available: true,
            targets: ["main", "workspace"],
            audioSources: ["none", "measuredSource"],
            cursorModes: ["none", "visible"],
          },
        },
        subscribe: vi.fn((_target, onGeometry) => {
          publishGeometry = onGeometry;
          return vi.fn();
        }),
      });
      mount({ agentVisual: visual });
      await waitUntilReady();

      const capabilities = await send(request("app.capabilities", {}, "recording-capabilities"));
      expect(capabilities.result.features.visual.recording).toBe(true);
      expect(capabilities.result.methods).toEqual(
        expect.arrayContaining([
          "visual.recording.start",
          "visual.recording.inspect",
          "visual.recording.wait",
          "visual.recording.stop",
        ])
      );
      const response = await send(
        request(
          "visual.recording.start",
          { target: { kind: "workspace" }, fps: 30, maxDurationSeconds: 5 },
          "recording-start"
        )
      );
      expect(visual.startRecording).toHaveBeenCalledWith({
        windowLabel: "main",
        rect: { x: 10, y: 20, width: 300, height: 200 },
        viewport: { width: 800, height: 600 },
        devicePixelRatio: 1.25,
        fps: 30,
        maxDurationSeconds: 5,
        audio: "measuredSource",
        cursor: "none",
        sourceMode: "live",
        audioState: "liveStopped",
        screenRegion: false,
      });
      expect(response.result.recording).toMatchObject({
        recordingId,
        state: "recording",
        target: { kind: "workspace" },
        startedRevision: 0,
        audio: { source: "measuredSource" },
      });
      act(() =>
        publishGeometry({
          rect: { x: 1, y: 2, width: 400, height: 300 },
          viewport: { width: 900, height: 700 },
        })
      );
      await waitFor(() =>
        expect(visual.updateRecordingGeometry).toHaveBeenCalledWith({
          recordingId,
          rect: { x: 1, y: 2, width: 400, height: 300 },
          viewport: { width: 900, height: 700 },
        })
      );
      expect(visual.setRecordingState).toHaveBeenCalledWith("recording");
    });

    it("keeps a hidden indicator suppressed through polling, inspect and stop, then defaults back to visible", async () => {
      const visual = visualControl({
        platformCapabilities: {
          platform: "windows",
          screenshot: { available: true, targets: ["main"] },
          recording: {
            available: true,
            targets: ["main"],
            audioSources: ["none", "measuredSource"],
            cursorModes: ["none", "visible"],
          },
        },
      });
      const mounted = mount({ agentVisual: visual });
      await waitUntilReady();
      const started = await send(
        request(
          "visual.recording.start",
          {
            target: { kind: "main" },
            indicator: "hidden",
          },
          "hidden-start"
        )
      );
      expect(started.result.recording).toMatchObject({ state: "recording", indicator: "hidden" });
      const recordingId = started.result.recording.recordingId;
      await waitFor(() => expect(visual.inspectRecording).toHaveBeenCalled());
      const inspected = await send(
        request("visual.recording.inspect", { recordingId }, "hidden-inspect")
      );
      expect(inspected.result.recording).toMatchObject({ state: "recording", indicator: "hidden" });
      visual.inspectRecording.mockResolvedValue({
        recordingId,
        state: "completed",
        durationMs: 100,
        capturedFrames: 3,
        droppedFrames: 0,
        bytes: 1000,
      });
      const stopped = await send(request("visual.recording.stop", { recordingId }, "hidden-stop"));
      expect(stopped.result.recording).toMatchObject({ state: "completed", indicator: "hidden" });
      expect(visual.setRecordingState.mock.calls.every(([state]) => state === null)).toBe(true);
      const nextId = `rec-${"d".repeat(32)}`;
      const nativeStart = await visual.startRecording.mock.results[0].value;
      visual.startRecording.mockResolvedValueOnce({ ...nativeStart, recordingId: nextId });
      const next = await send(
        request(
          "visual.recording.start",
          {
            target: { kind: "main" },
          },
          "visible-next"
        )
      );
      expect(next.result.recording.indicator).toBe("visible");
      expect(visual.setRecordingState).toHaveBeenLastCalledWith("recording");
      visual.stopRecording.mockClear();
      mounted.unmount();
      expect(visual.stopRecording).toHaveBeenCalledExactlyOnceWith(nextId);
    });

    it("defaults File recording to none and rejects explicit measured-source audio", async () => {
      const visual = visualControl({
        platformCapabilities: {
          platform: "windows",
          screenshot: { available: true, targets: ["main"] },
          recording: {
            available: true,
            targets: ["main"],
            audioSources: ["none", "measuredSource"],
            cursorModes: ["none", "visible"],
          },
        },
        getRuntime: () => ({
          windowForm: "normal",
          sourceMode: "file",
          availableScreenshotTargets: ["main"],
          availableAudioSources: ["none"],
        }),
      });
      mount({ agentVisual: visual });
      await waitUntilReady();

      const started = await send(
        request(
          "visual.recording.start",
          { target: { kind: "main" }, cursor: "visible" },
          "file-default-audio"
        )
      );
      expect(started.result.recording.audio).toEqual({ source: "none" });
      expect(visual.startRecording).toHaveBeenCalledWith(
        expect.objectContaining({
          audio: "none",
          cursor: "visible",
          sourceMode: "file",
          audioState: "sourceModeFile",
        })
      );

      visual.startRecording.mockClear();
      const rejected = await send(
        request(
          "visual.recording.start",
          { target: { kind: "main" }, audio: "measuredSource" },
          "file-measured-audio"
        )
      );
      expect(rejected.error).toMatchObject({ data: { reason: "audioUnavailable" } });
      expect(visual.startRecording).not.toHaveBeenCalled();
    });

    it("falls back to silent Live recording when the platform has no measured audio", async () => {
      const visual = visualControl({
        platformCapabilities: {
          platform: "macos",
          screenshot: { available: true, targets: ["main"] },
          recording: {
            available: true,
            targets: ["main"],
            audioSources: ["none"],
            cursorModes: ["none", "visible"],
          },
        },
        getRuntime: () => ({
          windowForm: "normal",
          sourceMode: "live",
          availableScreenshotTargets: ["main"],
          availableAudioSources: ["none"],
        }),
      });
      mount({ agentVisual: visual });
      await waitUntilReady();

      const response = await send(
        request("visual.recording.start", { target: { kind: "main" } }, "mac-silent-default")
      );
      expect(response.result.recording.audio).toEqual({ source: "none" });
      expect(visual.startRecording).toHaveBeenCalledWith(
        expect.objectContaining({ audio: "none", sourceMode: "live" })
      );
    });

    it("keeps recording wait outside the mutation queue and returns terminal correlation metadata", async () => {
      const recordingId = `rec-${"b".repeat(32)}`;
      const inspected = createDeferred();
      const visual = visualControl({
        platformCapabilities: {
          platform: "windows",
          screenshot: { available: true, targets: ["main"] },
          recording: {
            available: true,
            targets: ["main"],
            audioSources: ["none"],
            cursorModes: ["none", "visible"],
          },
        },
        inspectRecording: vi.fn(() => inspected.promise),
      });
      mount({ agentVisual: visual });
      await waitUntilReady();
      act(() =>
        adapter.handler(
          request("visual.recording.wait", { recordingId, timeoutMs: 1000 }, "recording-wait")
        )
      );
      await waitFor(() => expect(visual.inspectRecording).toHaveBeenCalled());
      const inspection = await send(request("app.inspect", {}, "during-recording-wait"));
      expect(inspection.result.revision).toBe(0);
      inspected.resolve({ recordingId, state: "completed", artifact: { artifactId: "art-2" } });
      await waitFor(() =>
        expect(adapter.responses.some(({ requestId }) => requestId === "recording-wait")).toBe(true)
      );
      const response = adapter.responses.find(({ requestId }) => requestId === "recording-wait");
      expect(response.result).toMatchObject({
        outcome: "terminal",
        revision: 0,
        recording: { recordingId, state: "completed", endedRevision: 0 },
      });
      expect(visual.setRecordingState).not.toHaveBeenCalled();
    });

    it("requests idempotent stop and returns the finalized recording", async () => {
      const recordingId = `rec-${"c".repeat(32)}`;
      const visual = visualControl({
        platformCapabilities: {
          platform: "windows",
          screenshot: { available: true, targets: ["main"] },
          recording: {
            available: true,
            targets: ["main"],
            audioSources: ["none"],
            cursorModes: ["none", "visible"],
          },
        },
        inspectRecording: vi.fn(async () => ({
          recordingId,
          state: "completed",
          artifact: { artifactId: "art-3" },
        })),
      });
      mount({ agentVisual: visual });
      await waitUntilReady();
      const response = await send(
        request("visual.recording.stop", { recordingId }, "recording-stop")
      );
      expect(visual.stopRecording).toHaveBeenCalledWith(recordingId);
      expect(response.result.recording).toMatchObject({
        recordingId,
        state: "completed",
        endedRevision: 0,
      });
    });
  });

  describe("Device Control", () => {
    it("handles every advertised Device query with bounded public state", async () => {
      mount();
      await waitUntilReady();
      const capabilities = await send(request("app.capabilities"));
      for (const { wireMethod: method } of commandEntriesForFamily("device")) {
        expect(capabilities.result.methods).toContain(method);
      }

      const listed = await send(request("device.list", {}, "device-list"));
      expect(listed.result).toMatchObject({
        revision: 0,
        generation: 1,
        automatic: { id: "default", available: true },
        devices: [
          { id: DEVICE_OUTPUT_ID, kind: "systemOutput" },
          { id: DEVICE_INPUT_ID, kind: "input" },
        ],
        truncated: false,
      });
      expect(listed.result).not.toHaveProperty("allDevices");
      expect(listed.result).not.toHaveProperty("signature");

      const inspected = await send(request("device.inspect", {}, "device-inspect"));
      expect(inspected.result).toMatchObject({
        revision: 0,
        generation: 1,
        selection: { requestedId: "default", mode: "automatic", available: true },
        live: { running: false, transition: null, usingRequestedSelection: false },
      });
    });

    it("refreshes and lists running applications, then selects one through the same owner", async () => {
      const app = {
        id: "app-00112233445566778899aabbccddeeff",
        label: "QuickTime Player",
        processId: 4808,
        processIds: [4808],
        windowTitle: "private-document.wav",
      };
      const refresh = vi.fn(async ({ setDeviceState }) => {
        setDeviceState((current) => ({ ...current, captureApplications: [app] }));
        return [app];
      });
      const preview = vi.fn(async () => ({ label: app.label, sampleRateHz: 48_000, channels: 2 }));
      const commit = vi.fn(async (deviceId, { setDeviceState }) => {
        setDeviceState((current) => ({ ...current, requestedId: deviceId }));
      });
      mount({
        refreshAgentApplications: refresh,
        previewAgentDevice: preview,
        commitAgentDevice: commit,
      });
      await waitUntilReady();

      const listed = await send(request("device.list", {}, "device-list-apps"));
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(listed.result.applications).toEqual([
        {
          id: app.id,
          label: app.label,
          kind: "application",
          sampleRateHz: null,
          channelCount: null,
        },
      ]);
      expect(JSON.stringify(listed.result)).not.toContain("private-document");
      expect(JSON.stringify(listed.result)).not.toContain("4808");

      const selected = await send(
        request("device.select", { deviceId: app.id, expectedGeneration: 1 })
      );
      expect(commit).toHaveBeenCalledWith(app.id, expect.anything());
      expect(selected.result.state.selection).toMatchObject({
        requestedId: app.id,
        available: true,
        resolved: { id: app.id, kind: "application" },
      });
    });

    it("selects an exact stopped device after two preflight checks and advances revision once", async () => {
      const preview = vi.fn(async () => ({
        label: "Microphone",
        sampleRateHz: 48_000,
        channels: 2,
      }));
      const commit = vi.fn(async (deviceId, { setDeviceState }) => {
        setDeviceState((current) => ({ ...current, requestedId: deviceId }));
      });
      mount({ previewAgentDevice: preview, commitAgentDevice: commit });
      await waitUntilReady();
      const selected = await send(
        request("device.select", {
          deviceId: DEVICE_INPUT_ID,
          expectedGeneration: 1,
        })
      );
      expect(preview).toHaveBeenCalledTimes(2);
      expect(commit).toHaveBeenCalledOnce();
      expect(selected.result).toMatchObject({
        dryRun: false,
        revision: 1,
        generation: 1,
        changed: true,
        effects: [],
        warnings: [],
        plan: { from: "default", to: DEVICE_INPUT_ID, restartLive: false },
        state: {
          selection: { requestedId: DEVICE_INPUT_ID, mode: "exact", available: true },
          live: { running: false },
        },
      });
      const transportAfter = await send(request("transport.inspect", {}, "transport-after-device"));
      expect(transportAfter.result.live.state).toBe("stopped");
      expect(transportAfter.result.files.sessions).toEqual([]);
    });

    it("refuses a manual Source switch while the Mix editor is open before preview or restart", async () => {
      const preview = vi.fn();
      const commit = vi.fn();
      const beginRestart = vi.fn();
      mount({
        agentDeviceLive: { state: "running", transition: null, usingRequestedSelection: true },
        deviceMixEditorOpen: true,
        previewAgentDevice: preview,
        commitAgentDevice: commit,
        beginAgentDeviceRestart: beginRestart,
      });
      await waitUntilReady();
      const response = await send(
        request("device.select", {
          deviceId: DEVICE_INPUT_ID,
          expectedGeneration: 1,
          allowMeasurementRestart: true,
        })
      );
      expect(response.error.data).toMatchObject({
        reason: "transitionInProgress",
        details: { state: "mixEditor" },
      });
      expect(preview).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
      expect(beginRestart).not.toHaveBeenCalled();
    });

    it("dry-runs a running switch without confirmation or mutation", async () => {
      const preview = vi.fn(async () => ({}));
      const commit = vi.fn();
      const beginRestart = vi.fn();
      mount({
        agentDeviceLive: {
          state: "running",
          transition: null,
          usingRequestedSelection: true,
        },
        previewAgentDevice: preview,
        commitAgentDevice: commit,
        beginAgentDeviceRestart: beginRestart,
      });
      await waitUntilReady();
      const response = await send(
        request("device.select", {
          deviceId: DEVICE_INPUT_ID,
          expectedGeneration: 1,
          dryRun: true,
        })
      );
      expect(response.result).toMatchObject({
        dryRun: true,
        revision: 0,
        changed: true,
        effects: ["measurementRestart"],
        confirmationsRequired: ["allowMeasurementRestart"],
        state: { live: { running: true, usingRequestedSelection: true } },
      });
      expect(preview).toHaveBeenCalledOnce();
      expect(commit).not.toHaveBeenCalled();
      expect(beginRestart).not.toHaveBeenCalled();
    });

    it("treats a running exact no-op as side-effect free", async () => {
      const selected = { ...structuredClone(deviceSnapshot), requestedId: DEVICE_INPUT_ID };
      const preview = vi.fn();
      const commit = vi.fn();
      const beginRestart = vi.fn();
      mount({
        agentDevice: selected,
        agentDeviceLive: {
          state: "running",
          transition: null,
          usingRequestedSelection: true,
        },
        previewAgentDevice: preview,
        commitAgentDevice: commit,
        beginAgentDeviceRestart: beginRestart,
      });
      await waitUntilReady();
      const response = await send(
        request("device.select", { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1 })
      );
      expect(response.result).toMatchObject({
        revision: 0,
        changed: false,
        effects: [],
        warnings: [],
      });
      expect(preview).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
      expect(beginRestart).not.toHaveBeenCalled();
    });

    it("allows an explicit same-device selection to retry saving without changing revision", async () => {
      const retry = vi
        .fn()
        .mockRejectedValueOnce(
          Object.assign(new Error("disk full"), {
            stateCommitted: true,
          })
        )
        .mockResolvedValue(undefined);
      mount({
        agentDevice: { ...structuredClone(deviceSnapshot), requestedId: DEVICE_INPUT_ID },
        retryAgentDevicePersistence: retry,
      });
      await waitUntilReady();
      let sequence = 0;
      const select = (params = {}) =>
        send(
          request(
            "device.select",
            { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1, ...params },
            `device-retry-${++sequence}`
          )
        );
      await select({ dryRun: true });
      expect(retry).not.toHaveBeenCalled();
      expect((await select()).error?.data).toMatchObject({ reason: "persistenceFailed" });
      expect((await select()).result).toMatchObject({ changed: false, revision: 0 });
      expect(retry.mock.calls).toEqual([[DEVICE_INPUT_ID], [DEVICE_INPUT_ID]]);
    });

    it("waits for real running restart readiness before success", async () => {
      const ready = createDeferred();
      const beginRestart = vi.fn(() => ready.promise);
      mount({
        agentDeviceLive: {
          state: "running",
          transition: null,
          usingRequestedSelection: true,
        },
        beginAgentDeviceRestart: beginRestart,
      });
      await waitUntilReady();
      const raw = request(
        "device.select",
        {
          deviceId: DEVICE_INPUT_ID,
          expectedGeneration: 1,
          allowMeasurementRestart: true,
        },
        "device-ready"
      );
      act(() => adapter.handler(raw));
      await waitFor(() => expect(beginRestart).toHaveBeenCalledOnce());
      expect(adapter.responses.some(({ requestId }) => requestId === raw.id)).toBe(false);
      ready.resolve();
      await waitFor(() =>
        expect(adapter.responses.some(({ requestId }) => requestId === raw.id)).toBe(true)
      );
      const response = adapter.responses.find(({ requestId }) => requestId === raw.id);
      expect(response.result).toMatchObject({
        revision: 1,
        changed: true,
        effects: ["measurementRestart"],
      });
    });

    it("rejects stale revision, stale generation, missing IDs, and transition before mutation", async () => {
      const preview = vi.fn();
      const commit = vi.fn();
      mount({ previewAgentDevice: preview, commitAgentDevice: commit });
      await waitUntilReady();
      const cases = [
        [
          { deviceId: DEVICE_INPUT_ID, expectedRevision: 9, expectedGeneration: 1 },
          "revisionConflict",
        ],
        [{ deviceId: DEVICE_INPUT_ID, expectedGeneration: 9 }, "deviceInventoryChanged"],
        [{ deviceId: "cap-missing", expectedGeneration: 1 }, "deviceNotFound"],
      ];
      for (const [params, code] of cases) {
        const response = await send(request("device.select", params, `device-${code}`));
        expect(response.error.data.reason).toBe(code);
      }
      expect(preview).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
    });

    it("requires confirmation before preflight or mutation while Live is running", async () => {
      const preview = vi.fn();
      const commit = vi.fn();
      mount({
        agentDeviceLive: {
          state: "running",
          transition: null,
          usingRequestedSelection: true,
        },
        previewAgentDevice: preview,
        commitAgentDevice: commit,
      });
      await waitUntilReady();
      const response = await send(
        request("device.select", { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1 })
      );
      expect(response.error.data.reason).toBe("confirmationRequired");
      expect(preview).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
    });

    it("refuses unavailable Automatic while running and an existing restart transition", async () => {
      const unavailable = {
        ...structuredClone(deviceSnapshot),
        requestedId: DEVICE_INPUT_ID,
        automatic: { id: "default", label: "Automatic", available: false, resolved: null },
      };
      const commit = vi.fn();
      mount({
        agentDevice: unavailable,
        agentDeviceLive: {
          state: "running",
          transition: null,
          usingRequestedSelection: true,
        },
        commitAgentDevice: commit,
      });
      await waitUntilReady();
      const unavailableResponse = await send(
        request(
          "device.select",
          {
            deviceId: "default",
            expectedGeneration: 1,
            allowMeasurementRestart: true,
          },
          "automatic-running"
        )
      );
      expect(unavailableResponse.error.data.reason).toBe("deviceUnavailable");
      expect(commit).not.toHaveBeenCalled();

      cleanup();
      adapter.handler = null;
      adapter.responses.length = 0;
      adapter.ready.mockClear();
      mount({
        agentDeviceLive: {
          state: "running",
          transition: "restarting",
          usingRequestedSelection: false,
        },
        commitAgentDevice: commit,
      });
      await waitUntilReady();
      const transition = await send(
        request("device.select", { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1 })
      );
      expect(transition.error.data.reason).toBe("transitionInProgress");
      expect(commit).not.toHaveBeenCalled();
    });

    it("persists for a selected File session without modifying it", async () => {
      const fileTransport = {
        ...structuredClone(transport),
        source: "file",
        files: {
          activeId: "file-1",
          analyzingId: null,
          sessions: [
            { id: "file-1", path: "C:/audio.wav", fileName: "audio.wav", state: "complete" },
          ],
        },
      };
      mount({ agentTransport: fileTransport });
      await waitUntilReady();
      const response = await send(
        request("device.select", { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1 })
      );
      expect(response.result).toMatchObject({ changed: true, effects: [] });
      const after = await send(request("transport.inspect", {}, "file-after-device"));
      expect(after.result).toMatchObject({
        source: "file",
        files: { activeId: "file-1", analyzingId: null },
      });
    });

    it("rechecks generation after preview and fails a hotplug race before restart or commit", async () => {
      const commit = vi.fn();
      const beginRestart = vi.fn();
      const secondPreview = createDeferred();
      const preview = vi.fn().mockResolvedValueOnce({}).mockReturnValueOnce(secondPreview.promise);
      let owner;
      mount({
        previewAgentDevice: preview,
        commitAgentDevice: commit,
        beginAgentDeviceRestart: beginRestart,
        onDeviceState: (next) => (owner = next),
      });
      await waitUntilReady();
      const raw = request(
        "device.select",
        { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1 },
        "hotplug-race"
      );
      act(() => adapter.handler(raw));
      await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
      act(() =>
        owner.setState((current) => ({
          ...current,
          generation: 2,
          devices: current.devices.filter(({ id }) => id !== DEVICE_INPUT_ID),
          allDevices: current.allDevices.filter(({ id }) => id !== DEVICE_INPUT_ID),
        }))
      );
      secondPreview.resolve({});
      await waitFor(() =>
        expect(adapter.responses.some(({ requestId }) => requestId === raw.id)).toBe(true)
      );
      const response = adapter.responses.find(({ requestId }) => requestId === raw.id);
      expect(response.error.data.reason).toBe("deviceInventoryChanged");
      expect(commit).not.toHaveBeenCalled();
      expect(beginRestart).not.toHaveBeenCalled();
    });

    it("allows unavailable Automatic only while stopped and returns its warning", async () => {
      const unavailable = {
        ...structuredClone(deviceSnapshot),
        requestedId: DEVICE_INPUT_ID,
        automatic: { id: "default", label: "Automatic", available: false, resolved: null },
      };
      const preview = vi.fn(async () => {
        throw new Error("no default output");
      });
      mount({ agentDevice: unavailable, previewAgentDevice: preview });
      await waitUntilReady();
      const response = await send(
        request("device.select", { deviceId: "default", expectedGeneration: 1 })
      );
      expect(response.result).toMatchObject({
        changed: true,
        warnings: ["automaticCurrentlyUnavailable"],
        state: { selection: { requestedId: "default", available: false } },
      });
    });

    it("reports persistence and restart failures with committed state", async () => {
      const persistence = vi.fn(async (deviceId, { setDeviceState }) => {
        setDeviceState((current) => ({ ...current, requestedId: deviceId }));
        const error = new Error("disk full");
        /** @type {Error & { stateCommitted?: boolean }} */ (error).stateCommitted = true;
        throw error;
      });
      mount({ commitAgentDevice: persistence });
      await waitUntilReady();
      const persisted = await send(
        request("device.select", { deviceId: DEVICE_INPUT_ID, expectedGeneration: 1 })
      );
      expect(persisted.error.data).toMatchObject({
        reason: "persistenceFailed",
        details: { stateCommitted: true, revision: 1 },
      });

      cleanup();
      adapter.handler = null;
      adapter.responses.length = 0;
      adapter.ready.mockClear();
      const failedRestart = vi.fn(async ({ setDeviceLiveState }) => {
        setDeviceLiveState({ state: "error", transition: null, usingRequestedSelection: false });
        throw new Error("device busy");
      });
      mount({
        agentDeviceLive: {
          state: "running",
          transition: null,
          usingRequestedSelection: true,
        },
        beginAgentDeviceRestart: failedRestart,
      });
      await waitUntilReady();
      const restarted = await send(
        request("device.select", {
          deviceId: DEVICE_INPUT_ID,
          expectedGeneration: 1,
          allowMeasurementRestart: true,
        })
      );
      expect(restarted.error.data).toMatchObject({
        reason: "deviceStartFailed",
        details: {
          stateCommitted: true,
          revision: 1,
          state: { selection: { requestedId: DEVICE_INPUT_ID }, live: { running: false } },
        },
      });
    });

    it("separates GUI selection revision from inventory generation changes", async () => {
      let owner;
      mount({ onDeviceState: (next) => (owner = next) });
      await waitUntilReady();
      act(() => owner.setState((current) => ({ ...current, generation: 2 })));
      const hotplug = await send(request("device.list", {}, "hotplug"));
      expect(hotplug.result).toMatchObject({ revision: 0, generation: 2 });

      act(() => owner.setState((current) => ({ ...current, requestedId: DEVICE_INPUT_ID })));
      const gui = await send(request("device.inspect", {}, "gui-selection"));
      expect(gui.result).toMatchObject({
        revision: 1,
        generation: 2,
        selection: { requestedId: DEVICE_INPUT_ID },
      });
    });
  });

  it("attaches one listener when StrictMode re-runs the effect mid-installation", async () => {
    // StrictMode tears the first effect run down and starts a second on the same component, so
    // both runs share every ref. The first run's listener resolves after the second has already
    // reset the shared liveness flag, and it must still withdraw itself — leaving it attached
    // delivered every request twice, which silently ran a non-idempotent command such as
    // `preset save` two times while reporting one result.
    const installs = [];
    const deferred = (handler) =>
      new Promise((resolve) => {
        const stop = vi.fn();
        installs.push({ handler, stop, settle: () => resolve(stop) });
      });
    adapter.listen.mockImplementationOnce(deferred).mockImplementationOnce(deferred);

    render(
      <StrictMode>
        <WorkspaceProvider>
          <Harness onStore={() => {}} />
        </WorkspaceProvider>
      </StrictMode>
    );
    await waitFor(() => expect(installs).toHaveLength(2));

    installs[0].settle();
    installs[1].settle();

    await waitFor(() => expect(installs[0].stop).toHaveBeenCalledTimes(1));
    expect(installs[1].stop).not.toHaveBeenCalled();
    // Only the surviving run announces readiness.
    await waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));
  });

  it("does not mount for an unavailable runtime or an accessory surface", async () => {
    mount({ enabled: false });
    await Promise.resolve();
    expect(adapter.listen).not.toHaveBeenCalled();
    expect(adapter.ready).not.toHaveBeenCalled();
  });

  it("keeps capabilities independent from the latest inspect revision", async () => {
    const view = mount();
    await waitUntilReady();
    const initialTree = view.store.state.tree;

    const capabilities = await send(request("app.capabilities", {}, "cap"));
    expect(capabilities.result).toMatchObject({
      appVersion: "0.14.5",
      protocolVersion: 1,
      revision: 0,
      methods: expect.arrayContaining(["app.capabilities", "app.wait"]),
      features: { uiNavigation: expect.any(Object) },
    });
    expect(capabilities.result).not.toHaveProperty("cliVersion");
    expect(capabilities.result).not.toHaveProperty("revisions");
    const first = await send(request("app.inspect", {}, "inspect-1"));
    expect(first.result).toMatchObject(goldenResult("query.appInspect"));
    expect(first.result.revision).toBe(0);
    expect(first.result.appearance).toEqual({
      mode: "system",
      selectedThemeId: null,
      resolvedThemeId: "plvs-dark",
    });
    expect(first.result.loudnessProfile).toEqual({ activeId: null });
    expect(first.result.view).toEqual({
      ...defaultView,
      panelPresentation: DEFAULT_PANEL_PRESENTATION,
    });
    expect(first.result).not.toHaveProperty("revisions");
    expect(view.store.state.tree).toBe(initialTree);

    act(() => view.store.setTree({ type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" }));
    const second = await send(request("app.inspect", {}, "inspect-2"));
    expect(second.result.revision).toBe(1);
    expect(second.result.workspace.layout).toEqual({ type: "panel", panelId: "spectrum" });
  });

  it("routes UI inspection and actions through the semantic controller", async () => {
    const showSettings = vi.fn(async () => ({
      changed: true,
      action: "ui.show.settings",
      uiGeneration: 3,
      surface: { surfaceId: `ui-${"b".repeat(16)}`, kind: "settings" },
    }));
    const showThemeEditor = vi.fn(async () => ({
      changed: true,
      action: "ui.show.theme-editor",
      revision: 0,
      uiGeneration: 3,
      surface: { surfaceId: `ui-${"c".repeat(16)}`, kind: "themeEditor" },
    }));
    const showFeedback = vi.fn(async () => ({
      changed: true,
      action: "ui.show.feedback",
      uiGeneration: 3,
      surface: { surfaceId: `ui-${"d".repeat(16)}`, kind: "feedback" },
    }));
    const cancelSurface = vi.fn(async () => ({
      changed: true,
      action: "ui.cancel",
      uiGeneration: 3,
    }));
    const inspectUi = vi.fn(() => ({
      uiGeneration: showSettings.mock.calls.length > 0 ? 3 : 2,
      workbench: { instanceId: "instance-1", workspaceId: "workspace-1", displayName: "Studio" },
      window: { form: "normal", visible: true },
      activeBlockingEditors: [],
      topSurfaceId: showSettings.mock.calls.length > 0 ? `ui-${"b".repeat(16)}` : null,
      surfaces:
        showSettings.mock.calls.length > 0
          ? [{ surfaceId: `ui-${"b".repeat(16)}`, kind: "settings" }]
          : [],
    }));
    mount({
      agentUi: {
        uiGeneration: 2,
        inspectUi,
        showSettings,
        showPanelSettings: vi.fn(),
        showThemeEditor,
        showLoudnessProfileEditor: vi.fn(),
        showFeedback,
        closeSurface: vi.fn(),
        cancelSurface,
      },
    });
    await waitUntilReady();

    const inspected = await send(request("ui.inspect", {}, "ui-inspect"));
    expect(inspected.result).toMatchObject({ revision: 0, uiGeneration: 2 });

    const shown = await send(
      request(
        "ui.show.settings",
        { section: "appearance", expectedRevision: 0, expectedUiGeneration: 2 },
        "ui-show"
      )
    );
    expect(showSettings).toHaveBeenCalledWith({
      section: "appearance",
      expectedRevision: 0,
      expectedUiGeneration: 2,
    });
    expect(shown.result).toMatchObject({
      changed: true,
      action: "ui.show.settings",
      revision: 0,
      uiGeneration: 3,
      ui: { uiGeneration: 3 },
    });

    await send(
      request(
        "ui.show.themeEditor",
        {
          mode: "customize",
          themeId: "plvs-light",
          page: "advanced",
          expectedRevision: 0,
          expectedUiGeneration: 2,
        },
        "ui-theme"
      )
    );
    expect(showThemeEditor).toHaveBeenCalledWith({
      mode: "customize",
      themeId: "plvs-light",
      page: "advanced",
      expectedRevision: 0,
      expectedUiGeneration: 2,
    });

    await send(
      request("ui.show.feedback", { expectedRevision: 0, expectedUiGeneration: 2 }, "ui-feedback")
    );
    expect(showFeedback).toHaveBeenCalledWith({ expectedRevision: 0, expectedUiGeneration: 2 });

    const surfaceId = `ui-${"e".repeat(16)}`;
    await send(
      request("ui.cancel", { surfaceId, expectedRevision: 0, expectedUiGeneration: 2 }, "ui-cancel")
    );
    expect(cancelSurface).toHaveBeenCalledWith({
      surfaceId,
      expectedRevision: 0,
      expectedUiGeneration: 2,
    });
  });

  it("routes private development fixtures only when the development controller is enabled", async () => {
    const establish = vi.fn(async ({ name }) => ({
      changed: true,
      committed: true,
      name,
      fixtureId: `fixture-${"a".repeat(16)}`,
      revision: 0,
      uiGeneration: 1,
      surface: { surfaceId: `ui-${"b".repeat(16)}`, kind: "closeConfirmation" },
    }));
    mount({
      agentDevelopmentFixtures: { enabled: true, establish, reset: vi.fn() },
    });
    await waitUntilReady();

    const stale = await send(
      request(
        "dev.fixture.establish",
        {
          name: "close-confirmation.requested",
          expectedRevision: 1,
          expectedUiGeneration: 0,
        },
        "fixture-stale"
      )
    );
    expect(stale.error.data).toMatchObject({
      reason: "revisionConflict",
      details: { expectedRevision: 1, currentRevision: 0 },
    });
    expect(establish).not.toHaveBeenCalled();

    const response = await send(
      request(
        "dev.fixture.establish",
        {
          name: "close-confirmation.requested",
          expectedRevision: 0,
          expectedUiGeneration: 0,
        },
        "fixture-establish"
      )
    );
    expect(response.result).toMatchObject({
      name: "close-confirmation.requested",
      fixtureId: `fixture-${"a".repeat(16)}`,
      surface: { kind: "closeConfirmation" },
    });
    expect(establish).toHaveBeenCalledOnce();

    cleanup();
    adapter.ready.mockClear();
    mount({ agentDevelopmentFixtures: { enabled: false, establish, reset: vi.fn() } });
    await waitUntilReady();
    const unavailable = await send(
      request(
        "dev.fixture.establish",
        {
          name: "close-confirmation.requested",
          expectedRevision: 0,
          expectedUiGeneration: 0,
        },
        "fixture-unavailable"
      )
    );
    expect(unavailable.error.data.reason).toBe("methodNotFound");
  });

  it("routes only fixed development performance actions while development control is enabled", async () => {
    const inspect = vi.fn(async () => ({
      sampledAt: "2026-10-18T00:00:00.000Z",
      native: {
        sentFrames: 10,
        droppedFrames: 0,
        audioDroppedChunks: 0,
        mixDrops: {
          invalidTimestamps: 0,
          ingressQueueRejected: 0,
          timelineOverflow: 0,
          lateFrames: 23,
          analysisQueueRejected: 0,
        },
      },
      renderer: { animationFrame: { count: 20, latestAgeMs: 4, maxGapMs: 18 } },
    }));
    const stall = vi.fn(async (milliseconds) => ({ requestedMs: milliseconds, elapsedMs: 101 }));
    mount({
      agentDevelopmentFixtures: { enabled: true },
      agentDevelopmentPerformance: { enabled: true, inspect, stall },
    });
    await waitUntilReady();

    const inspection = await send(request("dev.performance.inspect", {}, "performance-inspect"));
    expect(inspection.result).toMatchObject({
      native: { sentFrames: 10, mixDrops: { lateFrames: 23 } },
      renderer: { animationFrame: { count: 20 } },
    });
    expect(inspect).toHaveBeenCalledOnce();

    const stalled = await send(
      request("dev.performance.stall", { milliseconds: 100 }, "performance-stall")
    );
    expect(stalled.result).toEqual({ requestedMs: 100, elapsedMs: 101 });
    expect(stall).toHaveBeenCalledWith(100);

    const arbitrary = await send(
      request(
        "dev.performance.stall",
        { milliseconds: 100, script: "arbitrary" },
        "performance-bad"
      )
    );
    expect(arbitrary.error.data.reason).toBe("invalidParams");

    cleanup();
    adapter.ready.mockClear();
    mount({
      agentDevelopmentFixtures: { enabled: false },
      agentDevelopmentPerformance: { enabled: false, inspect, stall },
    });
    await waitUntilReady();
    const unavailable = await send(
      request("dev.performance.inspect", {}, "performance-unavailable")
    );
    expect(unavailable.error.data.reason).toBe("methodNotFound");
  });

  it("lists and describes Modules before a Panel instance exists", async () => {
    mount({
      analysisContext: { channelCount: 6 },
      hasLoudnessReference: true,
    });
    await waitUntilReady();

    const listed = await send(request("module.list", {}, "module-list"));
    expect(listed.result).toMatchObject({
      revision: 0,
      modules: expect.arrayContaining([
        { moduleId: "spectrum", title: "Spectrum" },
        { moduleId: "waveform", title: "Waveform" },
      ]),
    });

    const described = await send(
      request("module.describe", { moduleId: "spectrum" }, "module-describe")
    );
    expect(described.result).toMatchObject({
      revision: 0,
      schemaBasis: "defaultControls",
      context: {
        channelTopology: { status: "detected", channelCount: 6 },
        hasLoudnessReference: true,
      },
      module: {
        moduleId: "spectrum",
        title: "Spectrum",
        layout: {
          hardMinimumWidth: 32,
          hardMinimumHeight: 36,
          unit: "logicalPx",
        },
        axisKinds: ["frequency"],
        defaultControls: expect.any(Object),
        controlsSchema: expect.any(Object),
      },
    });

    const missing = await send(
      request("module.describe", { moduleId: "missing" }, "module-missing")
    );
    expect(missing.error).toMatchObject({
      data: { reason: "moduleNotFound", path: "$.params.moduleId" },
    });
  });

  it("describes and inspects the retained LIVE measurement without changing revision", async () => {
    const getLiveMeasurement = vi.fn(() => ({
      generation: 3,
      record: {
        generation: 3,
        sequence: 7,
        elapsedMs: 1200,
        receivedAtMs: Date.now(),
        loudnessLayout: "stereo",
        loudnessLayoutKnown: true,
        dialogueActive: false,
        audio: {
          peakDb: [-4, -5],
          rmsDb: [-18, -19],
          truePeakL: -3,
          truePeakR: -4,
          tpMax: -1,
          momentary: -18,
          shortTerm: -19,
          integrated: -20,
          mMax: -14,
          stMax: -16,
          lra: 5,
          correlation: -Infinity,
          sideToMidDb: -Infinity,
          vectorscopePairX: 0,
          vectorscopePairY: 1,
          dialogueIntegrated: -Infinity,
          dialogueLra: 0,
          dialoguePercent: null,
          dialogueActiveNow: false,
        },
      },
    }));
    mount({
      measurementContext: {
        getLiveMeasurement,
        getChannelLabels: () => ["Left", "Right"],
        liveState: "running",
        vectorscopeRequests: [],
        dialogueActive: false,
      },
    });
    await waitUntilReady();

    const description = await send(request("measurement.describe", {}, "measurement-describe"));
    const first = await send(request("measurement.inspect", {}, "measurement-first"));
    const second = await send(request("measurement.inspect", {}, "measurement-second"));

    expect(description.result).toMatchObject({
      revision: 0,
      schemaVersion: 2,
      source: "live",
      freshnessThresholdMs: 2000,
    });
    expect(first.result).toMatchObject({
      revision: 0,
      source: { kind: "live", state: "running", sessionGeneration: 3 },
      sample: { sequence: 7, elapsedMs: 1200, freshness: "fresh" },
      topology: { channelLabels: ["Left", "Right"] },
      levels: { channels: [{ peakDbfs: -4 }, { peakDbfs: -5 }] },
      stereo: {
        pair: { x: 0, y: 1, labels: ["Left", "Right"] },
        correlation: null,
        sideToMidDb: null,
      },
      dialogue: { active: false },
    });
    expect(first.result.unavailable["stereo.correlation"]).toBe("notReady");
    expect(second.result.revision).toBe(0);
    expect(getLiveMeasurement).toHaveBeenCalledTimes(2);
  });

  it("returns no-sample Measurement inspection as a successful query", async () => {
    mount({
      measurementContext: {
        getLiveMeasurement: () => ({ generation: 4, record: null }),
        liveState: "stopped",
      },
    });
    await waitUntilReady();
    const response = await send(request("measurement.inspect", {}, "measurement-empty"));
    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      revision: 0,
      source: { state: "stopped", sessionGeneration: 4 },
      sample: { sequence: null, freshness: "unavailable" },
    });
  });

  it("waits for a different published LIVE measurement outside the command queue", async () => {
    let live = { generation: 3, record: null };
    const listeners = new Set();
    const measurementContext = {
      getLiveMeasurement: () => live,
      subscribeLiveMeasurement: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getChannelLabels: () => ["Left", "Right"],
      liveState: "running",
      vectorscopeRequests: [],
      dialogueActive: false,
    };
    mount({ measurementContext });
    await waitUntilReady();

    const waitRequest = request(
      "measurement.wait",
      { afterGeneration: 3, timeoutMs: 1000 },
      "measurement-wait"
    );
    act(() => adapter.handler(waitRequest));
    const inspection = await send(request("measurement.inspect", {}, "inspect-during-measurement"));
    expect(inspection.result.sample.sequence).toBeNull();

    live = {
      generation: 3,
      record: {
        generation: 3,
        sequence: 1,
        elapsedMs: 10,
        receivedAtMs: Date.now(),
        loudnessLayout: "stereo",
        loudnessLayoutKnown: true,
        dialogueActive: false,
        audio: { peakDb: [-4, -5], rmsDb: [-18, -19] },
      },
    };
    act(() => {
      for (const listener of listeners) listener(live);
    });

    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === waitRequest.id)).toBe(true)
    );
    expect(
      adapter.responses.find(({ requestId }) => requestId === waitRequest.id).result
    ).toMatchObject({
      outcome: "sample",
      matchedImmediately: false,
      measurement: {
        revision: 0,
        source: { sessionGeneration: 3 },
        sample: { sequence: 1 },
      },
    });
  });

  it("does not satisfy measurement.wait with a generation clear that has no sample", async () => {
    let live = { generation: 2, record: null };
    const listeners = new Set();
    mount({
      measurementContext: {
        getLiveMeasurement: () => live,
        subscribeLiveMeasurement: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        liveState: "stopped",
      },
    });
    await waitUntilReady();
    const waitRequest = request(
      "measurement.wait",
      { afterGeneration: 2, timeoutMs: 100 },
      "measurement-clear"
    );
    act(() => adapter.handler(waitRequest));
    live = { generation: 3, record: null };
    act(() => {
      for (const listener of listeners) listener(live);
    });

    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === waitRequest.id)).toBe(true)
    );
    expect(
      adapter.responses.find(({ requestId }) => requestId === waitRequest.id).error
    ).toMatchObject({
      code: -32071,
      data: {
        reason: "timeout",
        details: {
          afterGeneration: 2,
          afterSequence: null,
          currentGeneration: 3,
          currentSequence: null,
          liveState: "stopped",
        },
      },
    });
  });

  it("returns immediately when the published measurement identity already differs", async () => {
    mount({
      measurementContext: {
        getLiveMeasurement: () => ({
          generation: 4,
          record: {
            generation: 4,
            sequence: 2,
            elapsedMs: 20,
            receivedAtMs: Date.now(),
            loudnessLayout: "mono",
            loudnessLayoutKnown: true,
            dialogueActive: false,
            audio: { peakDb: [-3], rmsDb: [-12] },
          },
        }),
        liveState: "running",
      },
    });
    await waitUntilReady();

    const response = await send(
      request(
        "measurement.wait",
        { afterGeneration: 3, afterSequence: 1, timeoutMs: 1000 },
        "measurement-immediate"
      )
    );
    expect(response.result).toMatchObject({
      outcome: "sample",
      matchedImmediately: true,
      measurement: {
        source: { sessionGeneration: 4 },
        sample: { sequence: 2 },
      },
    });
  });

  it("waits for bounded measurement predicates and resets a broken hold", async () => {
    const record = (sequence, integrated) => ({
      generation: 5,
      sequence,
      elapsedMs: sequence * 10,
      receivedAtMs: Date.now(),
      loudnessLayout: "stereo",
      loudnessLayoutKnown: true,
      dialogueActive: false,
      audio: { peakDb: [-12, -13], rmsDb: [-24, -25], integrated },
    });
    let live = { generation: 5, record: record(1, -20) };
    const listeners = new Set();
    mount({
      measurementContext: {
        getLiveMeasurement: () => live,
        subscribeLiveMeasurement: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        liveState: "running",
      },
    });
    await waitUntilReady();

    const immediate = await send(
      request(
        "measurement.waitUntil",
        {
          predicate: { kind: "metricAvailable", metric: "loudness.integratedLufs" },
          timeoutMs: 500,
        },
        "predicate-immediate"
      )
    );
    expect(immediate.result).toMatchObject({
      outcome: "condition",
      matchedImmediately: true,
      measurement: { sample: { sequence: 1 } },
    });

    const held = request(
      "measurement.waitUntil",
      {
        predicate: {
          kind: "metricThreshold",
          metric: "loudness.integratedLufs",
          operator: "atOrAbove",
          value: -24,
          holdMs: 80,
        },
        timeoutMs: 500,
      },
      "predicate-held"
    );
    act(() => adapter.handler(held));
    await new Promise((resolve) => setTimeout(resolve, 25));
    live = { generation: 5, record: record(2, -30) };
    act(() => {
      for (const listener of listeners) listener(live);
    });
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(adapter.responses.some(({ requestId }) => requestId === held.id)).toBe(false);

    live = { generation: 5, record: record(3, -20) };
    act(() => {
      for (const listener of listeners) listener(live);
    });
    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === held.id)).toBe(true)
    );
    expect(adapter.responses.find(({ requestId }) => requestId === held.id).result).toMatchObject({
      outcome: "condition",
      matchedImmediately: false,
      measurement: { sample: { sequence: 3 } },
    });
  });

  it("describes, inspects, dry-runs, and commits the focused View resource", async () => {
    const flush = vi.fn(async () => {});
    mount({ flush, presets: { activeId: "preset-1", dirty: false } });
    await waitUntilReady();

    const described = await send(request("view.describe", {}, "view-describe"));
    expect(described.result).toMatchObject({
      revision: 0,
      view: defaultView,
      runtime: { windowPresentation: { state: "active", owner: "view" } },
      availability: { glassEnabled: { writable: false, reason: "platformUnsupported" } },
      schema: { surfaceOpacity: { type: "integer", minimum: 0, maximum: 100 } },
    });

    const dryRun = await send(
      request(
        "view.update",
        { patch: { pinned: true, focusView: { compactPanels: true } }, dryRun: true },
        "view-dry-run"
      )
    );
    expect(dryRun.result).toMatchObject({
      dryRun: true,
      revision: 0,
      changed: true,
      effects: ["panelPresentation", "alwaysOnTop", "compactPanels"],
      state: {
        view: { pinned: true, focusView: { compactPanels: true } },
        preset: { activeId: "preset-1", dirty: true },
      },
    });
    const unchanged = await send(request("view.inspect", {}, "view-after-dry-run"));
    expect(unchanged.result).toMatchObject({ revision: 0, view: defaultView });

    const committed = await send(
      request("view.update", { patch: { pinned: true, surfaceOpacity: 82 } }, "view-update")
    );
    expect(committed.error).toBeUndefined();
    expect(committed.result).toMatchObject({
      dryRun: false,
      revision: 1,
      changed: true,
      effects: ["alwaysOnTop", "surfaceOpacity"],
      state: {
        view: { pinned: true, surfaceOpacity: 82 },
        preset: { activeId: "preset-1", dirty: true },
      },
    });
    expect(flush).toHaveBeenCalledTimes(1);
    const inspected = await send(request("view.inspect", {}, "view-after-update"));
    expect(inspected.result).toMatchObject({
      revision: 1,
      view: { pinned: true, surfaceOpacity: 82 },
    });
  });

  it("enforces View validation and platform availability before applying", async () => {
    const applyAgentView = vi.fn();
    mount({ applyAgentView });
    await waitUntilReady();

    const invalid = await send(
      request("view.update", { patch: { surfaceOpacity: 80.5 } }, "view-invalid")
    );
    expect(invalid.error).toMatchObject({
      code: -32602,
      data: {
        reason: "invalidView",
        details: { issues: [{ code: "invalidRange", path: "$.surfaceOpacity" }] },
      },
    });
    const unavailable = await send(
      request("view.update", { patch: { glassEnabled: true } }, "view-unavailable")
    );
    expect(unavailable.error).toMatchObject({
      code: -32012,
      data: { reason: "controlUnavailable", details: { reason: "platformUnsupported" } },
    });
    expect(applyAgentView).not.toHaveBeenCalled();
  });

  it("allows View reset to clear stale Glass state on an unsupported platform", async () => {
    mount({ agentView: { ...defaultView, pinned: true, glassEnabled: true } });
    await waitUntilReady();
    const response = await send(request("view.reset", {}, "view-reset"));
    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      revision: 1,
      changed: true,
      state: { view: defaultView },
    });
  });

  it("reports View native application failure without committing public state", async () => {
    const failure = Object.assign(new Error("native failed"), {
      rollback: "completed",
      partial: false,
      changed: [],
    });
    mount({ applyAgentView: vi.fn(async () => Promise.reject(failure)) });
    await waitUntilReady();
    const response = await send(
      request("view.update", { patch: { pinned: true } }, "view-native-failure")
    );
    expect(response.error).toMatchObject({
      code: -32050,
      data: {
        reason: "applicationFailed",
        details: { partial: false, rollback: "completed", changed: [], revision: 0 },
      },
    });
    const inspected = await send(request("view.inspect", {}, "view-after-native-failure"));
    expect(inspected.result).toMatchObject({ revision: 0, view: defaultView });
  });

  it("lists and describes saved Presets through public shapes", async () => {
    const stored = {
      id: "preset-1",
      name: "Mixing",
      ...DEFAULT_WORKSPACE_STATE,
      loudnessProfileActive: "off",
    };
    mount({
      presets: { list: [stored], activeId: "preset-1", dirty: true },
    });
    await waitUntilReady();

    const listed = await send(request("preset.list", {}, "preset-list"));
    const described = await send(
      request("preset.describe", { presetId: "preset-1" }, "preset-describe")
    );

    expect(listed.result).toEqual({
      revision: 0,
      presets: [{ id: "preset-1", name: "Mixing" }],
      activeId: "preset-1",
      dirty: true,
    });
    expect(described.result).toMatchObject({
      revision: 0,
      preset: {
        id: "preset-1",
        name: "Mixing",
        workspace: { layout: expect.any(Object), panels: expect.any(Array) },
        window: { bounds: null },
        loudnessProfile: { activeId: null },
      },
    });
  });

  it("inspects and describes focused Settings with an independent revision", async () => {
    mount();
    await waitUntilReady();

    const inspected = await send(request("settings.inspect", {}, "settings-inspect"));
    const described = await send(request("settings.describe", {}, "settings-describe"));

    expect(inspected.result).toMatchObject({
      revision: 0,
      settings: publicSettings,
      availability: { openAtLogin: { writable: true, reason: null } },
    });
    expect(inspected.result).not.toHaveProperty("schema");
    expect(described.result).toMatchObject({
      revision: 0,
      settings: publicSettings,
      schema: {
        historyRetentionSec: { type: "enum", current: 3600, unit: "s" },
      },
    });
  });

  it("inspects the focused Transport lifecycle", async () => {
    mount();
    await waitUntilReady();
    const response = await send(request("transport.inspect", {}, "transport-inspect"));
    expect(response.result).toEqual({ revision: 0, ...transport });
  });

  it("inspects and describes Dock against the Workspace revision", async () => {
    mount();
    await waitUntilReady();
    const inspected = await send(request("dock.inspect", {}, "dock-inspect"));
    const described = await send(request("dock.describe", {}, "dock-describe"));
    expect(inspected.result).toMatchObject({
      revision: 0,
      supported: true,
      enabled: false,
      panels: [{ id: "waveform", moduleId: "waveform" }],
    });
    expect(inspected.result).not.toHaveProperty("presetsRevision");
    expect(described.result).toMatchObject({
      revision: 0,
      supported: true,
      height: { min: 68, max: 4294967295 },
    });
  });

  it("reads, describes and preserves the Dock Loudness reference layer under a reference", async () => {
    // The Dock handlers used to pass the bare Dock context, which never carried the active
    // profile's reference, so `ref` was dropped from every read and could not be written.
    mount({
      hasLoudnessReference: true,
      agentDock: {
        ...dock,
        panelsById: { loudness: { id: "loudness", moduleId: "loudness" } },
        panelOrder: ["loudness"],
        controlsByPanelId: {
          loudness: {
            loudnessHistoryVisibleLayerIds: ["momentary", "shortTerm", "ref"],
            loudnessYMinDb: -64,
            loudnessYMaxDb: 0,
            showReadouts: false,
          },
        },
      },
    });
    await waitUntilReady();

    const inspected = await send(request("dock.inspect", {}, "dock-reference-inspect"));
    expect(inspected.result.panels[0].controls.layers).toEqual([
      "momentary",
      "shortTerm",
      "reference",
    ]);

    const described = await send(
      request("dock.panel.describe", { panelId: "loudness" }, "dock-reference-describe")
    );
    expect(described.result.schema.layers.options).toContain("reference");

    const applied = await send(
      request(
        "dock.layout.apply",
        { layout: { panels: [{ panelId: "loudness", controls: {} }] }, dryRun: true },
        "dock-reference-layout"
      )
    );
    expect(applied.result.state.dock.panels[0].controls.layers).toContain("reference");
  });

  it("refreshes monitor discovery and rejects removed monitors without committing", async () => {
    let monitors = [{ id: "old", name: "Old" }];
    const readMonitorInventory = vi.fn(async () => ({ monitors, monitorInventoryReady: true }));
    const executeDock = vi.fn();
    const flush = vi.fn();
    mount({ agentDockContext: { readMonitorInventory }, executeAgentDock: executeDock, flush });
    await waitUntilReady();
    expect((await send(request("dock.describe", {}, "monitor-before"))).result.monitors).toEqual(
      monitors
    );
    monitors = [{ id: "new", name: "New" }];
    expect((await send(request("dock.describe", {}, "monitor-after"))).result.monitors).toEqual(
      monitors
    );
    const missing = await send(request("dock.enter", { monitor: "old" }, "removed-monitor"));
    expect(missing.error.data.reason).toBe("monitorNotFound");
    const preview = await send(
      request("dock.enter", { monitor: "new", dryRun: true }, "new-monitor")
    );
    expect(preview.result.state.dock.monitor).toBe("new");
    expect(preview.result.revision).toBe(0);
    expect(readMonitorInventory).toHaveBeenCalledTimes(4);
    expect(executeDock).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("fails a monitor read before mutation and retries it on the next request", async () => {
    const readMonitorInventory = vi
      .fn()
      .mockRejectedValueOnce(new Error("display service unavailable"))
      .mockResolvedValue({ monitors: [{ id: "new", name: "New" }], monitorInventoryReady: true });
    const executeDock = vi.fn();
    const flush = vi.fn();
    mount({ agentDockContext: { readMonitorInventory }, executeAgentDock: executeDock, flush });
    await waitUntilReady();
    const failed = await send(request("dock.enter", { monitor: "new" }, "inventory-failure"));
    expect(failed.error.data.reason).toBe("commandFailed");
    expect(executeDock).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
    const retried = await send(
      request("dock.enter", { monitor: "new", dryRun: true }, "inventory-retry")
    );
    expect(retried.result.state.dock.monitor).toBe("new");
    expect(retried.result.revision).toBe(0);
  });

  it("preserves the monitorNotFound reason from Dock validation", async () => {
    mount({
      agentDockContext: {
        monitors: [{ id: "monitor-1", name: "Display 1" }],
        monitorInventoryReady: true,
      },
    });
    await waitUntilReady();

    const response = await send(
      request("dock.enter", { monitor: "missing" }, "dock-monitor-missing")
    );

    expect(response.error).toMatchObject({
      data: {
        reason: "monitorNotFound",
        details: { issues: [expect.objectContaining({ code: "monitorNotFound" })] },
      },
    });
  });

  it("atomically replaces the Dock layout and settles on Workspace revision", async () => {
    mount();
    await waitUntilReady();
    const response = await send(
      request(
        "dock.layout.apply",
        { layout: { panels: [{ key: "meter", moduleId: "levelMeter", controls: {} }] } },
        "dock-layout"
      )
    );
    expect(response.result).toMatchObject({
      revision: 1,
      dryRun: false,
      changed: true,
      createdPanels: { meter: "levelMeter" },
      state: {
        dock: { panels: [{ id: "levelMeter", moduleId: "levelMeter" }] },
        preset: { activeId: null, dirty: false },
      },
    });
    expect(response.result).not.toHaveProperty("dock");
    expect(response.result).not.toHaveProperty("preset");
  });

  it("truthfully previews and no-ops Dock mutations", async () => {
    const executeDock = vi.fn(async () => {});
    const flush = vi.fn(async () => {});
    mount({ executeAgentDock: executeDock, flush });
    await waitUntilReady();

    const noOp = await send(request("dock.exit", {}, "dock-exit-no-op"));
    const dryRun = await send(request("dock.enter", { dryRun: true }, "dock-enter-dry-run"));

    expect(noOp.result).toMatchObject({
      revision: 0,
      dryRun: false,
      changed: false,
      state: { dock: { enabled: false } },
    });
    expect(dryRun.result).toMatchObject({
      revision: 0,
      dryRun: true,
      changed: true,
      state: { dock: { enabled: true } },
    });
    expect(executeDock).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("settles Dock entry on the native overlay fallback", async () => {
    mount({
      agentDock: { ...dock, enabled: false, reserveSpace: true },
      resolveAgentDock: (projected) => ({ ...projected, reserveSpace: false }),
    });
    await waitUntilReady();

    const response = await send(
      request("dock.enter", { edge: "top", reserveSpace: true }, "dock-overlay-fallback")
    );

    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      changed: true,
      warnings: [{ code: "dockReservationConflict", requested: true, effective: false }],
      state: { dock: { enabled: true, edge: "top", reserveSpace: false } },
    });
  });

  it("reports the observable Dock state when native execution fails", async () => {
    mount({ executeAgentDock: vi.fn(async () => Promise.reject(new Error("native refused"))) });
    await waitUntilReady();

    const transportChanged = await send(
      request("transport.source.file", { expectedRevision: 0 }, "transport-before-dock-failure")
    );
    expect(transportChanged.result.revision).toBe(1);

    const response = await send(
      request("dock.enter", { expectedRevision: 1 }, "dock-native-failure")
    );

    expect(response.error).toMatchObject({
      code: -32050,
      data: {
        reason: "applicationFailed",
        details: {
          stage: "execution",
          partial: false,
          changed: ["dock.enabled"],
          revision: 1,
          dock: { enabled: false },
        },
      },
    });
  });

  it("reports a committed Dock mutation when persistence fails", async () => {
    const flush = vi.fn(async () => Promise.reject(new Error("disk full")));
    mount({ flush });
    await waitUntilReady();

    const response = await send(
      request(
        "dock.layout.apply",
        { layout: { panels: [{ key: "meter", moduleId: "levelMeter", controls: {} }] } },
        "dock-persistence-failure"
      )
    );

    expect(response.error).toMatchObject({
      code: -32030,
      data: {
        reason: "persistenceFailed",
        details: {
          stage: "persistence",
          partial: true,
          changed: ["dock.panels"],
          revision: 1,
          dock: { panels: [{ id: "levelMeter" }] },
        },
      },
    });
  });

  it("applies a Transport source mutation and settles on its revision", async () => {
    mount();
    await waitUntilReady();

    const response = await send(
      request("transport.source.file", { expectedRevision: 0 }, "transport-source-file")
    );

    expect(response.result).toMatchObject({
      dryRun: false,
      revision: 1,
      changed: true,
      effects: [],
      warnings: [],
      state: { transport: { source: "file" } },
    });
  });

  it("does not execute a Transport dry-run", async () => {
    const executeTransport = vi.fn(async () => {});
    mount({ executeAgentTransport: executeTransport });
    await waitUntilReady();

    const response = await send(
      request("transport.source.file", { dryRun: true }, "transport-source-file-dry")
    );

    expect(response.result).toMatchObject({
      dryRun: true,
      revision: 0,
      changed: true,
      state: { transport: { source: "file" } },
    });
    expect(executeTransport).not.toHaveBeenCalled();
  });

  it("replaces a chart tail cursor on offset zero and waits for the revision even when the wire offset stays zero", async () => {
    mount({
      agentTransport: {
        ...transport,
        snapshot: { active: true, offsetSec: 0 },
        live: { ...transport.live, atLiveEdge: false },
      },
      chartTimestampMs: 1050,
    });
    await waitUntilReady();
    const select = (expectedRevision) =>
      send(
        request(
          "transport.snapshot.select",
          { offsetSec: 0, expectedRevision },
          "tail-" + expectedRevision
        )
      );
    const first = await select(0);
    expect(first.result).toMatchObject({ changed: true, revision: 1 });
    expect(first.result.state.transport.snapshot).toEqual({ active: true, offsetSec: 0 });
    expect((await select(1)).result).toMatchObject({ changed: false, revision: 1 });
  });

  it.each([false, true])(
    "selects and clears a retained snapshot through Transport (Dock: %s)",
    async (enabled) => {
      mount({ agentDock: { ...dock, enabled } });
      await waitUntilReady();

      const selected = await send(
        request(
          "transport.snapshot.select",
          { offsetSec: 12.5, expectedRevision: 0 },
          "snapshot-select"
        )
      );
      expect(selected.result).toMatchObject({
        changed: true,
        revision: 1,
        state: {
          transport: {
            snapshot: { active: true, offsetSec: 12.5 },
            live: { atLiveEdge: false },
          },
        },
      });

      const inspected = await send(request("transport.inspect", {}, "snapshot-inspect"));
      expect(inspected.result).toMatchObject({
        revision: 1,
        snapshot: { active: true, offsetSec: 12.5 },
      });

      const cleared = await send(
        request("transport.snapshot.clear", { expectedRevision: 1 }, "snapshot-clear")
      );
      expect(cleared.result).toMatchObject({
        changed: true,
        revision: 2,
        state: { transport: { snapshot: { active: false, offsetSec: null } } },
      });
    }
  );

  it("rejects a snapshot beyond retained history without executing", async () => {
    const executeTransport = vi.fn(async () => {});
    mount({ executeAgentTransport: executeTransport });
    await waitUntilReady();

    const response = await send(
      request("transport.snapshot.select", { offsetSec: 90.001 }, "snapshot-out-of-range")
    );
    expect(response.error).toMatchObject({
      code: -32602,
      data: {
        reason: "invalidTransport",
        details: { issues: [expect.objectContaining({ code: "outOfRange" })] },
      },
    });
    expect(executeTransport).not.toHaveBeenCalled();
  });

  it("reports completed Transport actions with their final state", async () => {
    mount();
    await waitUntilReady();

    const response = await send(
      request("transport.live.start", { expectedRevision: 0 }, "transport-start")
    );

    expect(response.result).toMatchObject({
      action: "transport.live.start",
      status: "completed",
      revision: 1,
      state: {
        transport: {
          source: "live",
          live: { state: "running", resolvedDeviceId: "device-1" },
        },
      },
    });
    expect(response.result).toMatchObject(goldenResult("action.transportLiveStart"));
    expect(response.result).not.toHaveProperty("changed");
    expect(response.result).not.toHaveProperty("dryRun");
  });

  it.each([
    ["transport.file.analyze", { path: "C:\\audio\\test.wav", expectedRevision: 0 }, transport],
    [
      "transport.file.reanalyze",
      { sessionId: "file-1", expectedRevision: 0 },
      {
        ...transport,
        source: "file",
        files: {
          activeId: "file-1",
          analyzingId: null,
          sessions: [
            {
              id: "file-1",
              path: "C:\\audio\\test.wav",
              fileName: "test.wav",
              state: "complete",
              error: null,
            },
          ],
        },
      },
    ],
  ])("reports accepted status for asynchronous %s", async (method, params, initialTransport) => {
    mount({ agentTransport: initialTransport });
    await waitUntilReady();

    const response = await send(request(method, params, `${method}-accepted`));

    expect(response.result).toMatchObject({
      action: method,
      status: "accepted",
      revision: 1,
      sessionId: "sessionId" in params ? params.sessionId : "file-new",
      runId: 2,
    });
  });

  it("waits for a particular File run even while a previous result is available", async () => {
    const session = { id: "file-1", runId: 2, runOutcome: null, state: "analyzing" };
    const snapshot = (run) => ({
      ...transport,
      source: "file",
      files: { ...transport.files, activeId: session.id, sessions: [{ ...session, ...run }] },
    });
    const view = mount({
      agentTransport: snapshot({ resultAvailable: true }),
      controlledAgentTransport: true,
    });
    await waitUntilReady();

    const older = await send(
      request("transport.file.wait", { sessionId: session.id, runId: 1 }, "old-run")
    );
    expect(older.result.outcome).toBe("superseded");
    const waiting = request(
      "transport.file.wait",
      { sessionId: session.id, runId: 2 },
      "current-run"
    );
    await act(async () => adapter.handler(waiting));
    expect(adapter.responses.some(({ requestId }) => requestId === waiting.id)).toBe(false);

    view.rerender(
      <WorkspaceProvider>
        <Harness
          agentTransport={snapshot({ state: "complete", runOutcome: "stopped" })}
          controlledAgentTransport
        />
      </WorkspaceProvider>
    );
    await adapterSettles(
      () => adapter.responses.some(({ requestId }) => requestId === waiting.id),
      "stopped file wait"
    );
    expect(
      adapter.responses.find(({ requestId }) => requestId === waiting.id).result
    ).toMatchObject({
      sessionId: session.id,
      runId: 2,
      outcome: "stopped",
    });
  });

  it("rejects stale Transport mutations before execution", async () => {
    const executeTransport = vi.fn(async () => {});
    mount({ executeAgentTransport: executeTransport });
    await waitUntilReady();

    const response = await send(
      request("transport.live.stop", { expectedRevision: 3 }, "transport-conflict")
    );

    expect(response.error).toMatchObject({
      code: -32004,
      data: {
        reason: "revisionConflict",
        path: "$.params.expectedRevision",
        details: { expectedRevision: 3, currentRevision: 0 },
      },
    });
    expect(executeTransport).not.toHaveBeenCalled();
  });

  it("reports Transport execution failures at the global revision", async () => {
    mount({
      executeAgentTransport: vi.fn(async () => Promise.reject(new Error("device refused"))),
      presets: {
        list: [{ id: "preset-1", name: "Mixing" }],
        activeId: null,
        dirty: false,
      },
    });
    await waitUntilReady();

    const renamed = await send(
      request(
        "preset.rename",
        { presetId: "preset-1", name: "Final Mix", expectedRevision: 0 },
        "preset-before-transport-failure"
      )
    );
    expect(renamed.result.revision).toBe(1);

    const response = await send(
      request("transport.live.start", { expectedRevision: 1 }, "transport-execution-failure")
    );

    expect(response.error).toMatchObject({
      data: {
        reason: "applicationFailed",
        details: { revision: 1 },
      },
    });
  });

  it("reports a capture that fails after the engine started instead of timing out", async () => {
    const execute = vi.fn(async (/** @type {string} */ _method, ..._rest) => ({}));
    const view = mount({
      agentTransport: transport,
      controlledAgentTransport: true,
      executeAgentTransport: execute,
    });
    await waitUntilReady();

    const starting = request("transport.live.start", { expectedRevision: 0 }, "start-then-fail");
    await act(async () => adapter.handler(starting));
    expect(execute.mock.calls[0][0]).toBe("transport.live.start");
    expect(adapter.responses.some(({ requestId }) => requestId === starting.id)).toBe(false);

    const message =
      "This output combines several devices (an aggregate device), which PLVS cannot measure yet.";
    view.rerender(
      <WorkspaceProvider>
        <Harness
          agentTransport={{
            ...transport,
            live: { ...transport.live, state: "error", error: { message } },
          }}
          controlledAgentTransport
          executeAgentTransport={execute}
        />
      </WorkspaceProvider>
    );
    await adapterSettles(
      () => adapter.responses.some(({ requestId }) => requestId === starting.id),
      "the failed start"
    );
    const response = adapter.responses.find(({ requestId }) => requestId === starting.id);
    expect(response.error).toMatchObject({
      code: -32063,
      data: {
        reason: "deviceStartFailed",
        details: {
          stateCommitted: true,
          state: { transport: { live: { state: "error", error: { message } } } },
        },
      },
    });
    expect(response.error.message).toContain(message);
  });

  it("passes a File track refusal through instead of reporting an execution failure", async () => {
    const refusal = {
      reason: "fileTrackSelectionRequired",
      path: "$.params.trackIndex",
      message: "The file has several audio tracks; choose one with --track <index>.",
      code: -32087,
      details: { path: "C:/movie.mkv", tracks: [{ index: 1 }, { index: 2 }] },
    };
    mount({ executeAgentTransport: vi.fn(async () => Promise.reject(refusal)) });
    await waitUntilReady();

    const response = await send(
      request("transport.file.analyze", { path: "C:/movie.mkv", expectedRevision: 0 }, "tracks")
    );

    expect(response.error).toMatchObject({
      code: -32087,
      data: { reason: "fileTrackSelectionRequired", details: refusal.details },
    });
    const after = await send(request("transport.inspect", {}, "tracks-after"));
    expect(after.result.revision).toBe(0);
  });

  it("completes a File analyze that selects the unchanged file's existing result", async () => {
    const fileTransport = {
      ...structuredClone(transport),
      source: "file",
      files: {
        activeId: "file-1",
        analyzingId: null,
        sessions: [
          { id: "file-1", path: "C:/audio.wav", fileName: "audio.wav", state: "complete" },
        ],
      },
    };
    mount({
      agentTransport: fileTransport,
      executeAgentTransport: vi.fn(async () => ({
        sessionId: "file-1",
        reused: true,
        result: { status: "completed", sessionId: "file-1" },
      })),
    });
    await waitUntilReady();

    const response = await send(
      request("transport.file.analyze", { path: "C:/audio.wav", expectedRevision: 0 }, "reuse")
    );

    expect(response.result).toMatchObject({
      action: "transport.file.analyze",
      status: "completed",
      sessionId: "file-1",
      state: { transport: { files: { activeId: "file-1", analyzingId: null } } },
    });
  });

  it("updates Settings atomically and returns its final state", async () => {
    const flush = vi.fn(async () => {});
    mount({ flush });
    await waitUntilReady();

    const response = await send(
      request(
        "settings.update",
        {
          patch: { closeBehavior: "tray", interfaceSize: "large" },
          expectedRevision: 0,
        },
        "settings-update"
      )
    );

    expect(response.result).toMatchObject({
      dryRun: false,
      revision: 1,
      changed: true,
      state: {
        settings: { closeBehavior: "tray", interfaceSize: "large" },
        availability: { openAtLogin: { writable: true, reason: null } },
      },
      effects: [],
      warnings: [],
    });
    expect(response.result).not.toHaveProperty("settings");
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("previews and saves File Dialogue Detection independently of Live detection", async () => {
    const flush = vi.fn(async () => {});
    mount({
      agentSettings: { ...publicSettings, fileDialogueDetection: false },
      agentSettingsContext: {
        ...settingsContext,
        dialogueDetectionActive: true,
        hasCompletedFileAnalysis: true,
      },
      flush,
    });
    await waitUntilReady();

    const update = (id, fileDialogueDetection, expectedRevision, dryRun = false) =>
      send(
        request(
          "settings.update",
          { patch: { fileDialogueDetection }, expectedRevision, dryRun },
          id
        )
      );
    const preview = await update("file-dialogue-preview", true, 0, true);
    expect(preview.result).toMatchObject({
      dryRun: true,
      changed: true,
      revision: 0,
      effects: [],
      warnings: [{ code: "fileReanalysisRequired" }],
      state: { settings: { fileDialogueDetection: true } },
    });
    expect(flush).not.toHaveBeenCalled();
    const initial = await send(request("settings.inspect", {}, "file-dialogue-initial"));
    expect(initial.result.settings.fileDialogueDetection).toBe(false);

    const saved = await update("file-dialogue-update", true, 0);
    expect(saved.result).toMatchObject({
      changed: true,
      revision: 1,
      effects: [],
      state: {
        settings: { fileDialogueDetection: true },
        runtime: { dialogueDetection: { active: true } },
      },
    });
    const inspected = await send(request("settings.inspect", {}, "file-dialogue-saved"));
    expect(inspected.result.settings.fileDialogueDetection).toBe(true);
    expect((await update("file-dialogue-noop", true, 1)).result).toMatchObject({
      changed: false,
      revision: 1,
    });
    expect(
      (await update("file-dialogue-invalid", "false", 1)).error.data.details.issues
    ).toMatchObject([{ code: "invalidType", path: "$.fileDialogueDetection" }]);
    expect(flush).toHaveBeenCalledTimes(1);
    expect((await update("file-dialogue-disable", false, 1)).result).toMatchObject({
      changed: true,
      revision: 2,
      effects: [],
      state: { settings: { fileDialogueDetection: false } },
    });
  });

  it("rejects Appearance through Settings without applying or persisting it", async () => {
    const apply = vi.fn(async () => {});
    const flush = vi.fn(async () => {});
    mount({ applyAgentSettings: apply, flush });
    await waitUntilReady();

    const response = await send(
      request(
        "settings.update",
        { patch: { appearance: { mode: "fixed", themeId: "plvs-light" } }, expectedRevision: 0 },
        "settings-appearance-removed"
      )
    );

    expect(response.error).toMatchObject({
      code: -32602,
      data: {
        reason: "invalidSettings",
        details: {
          issues: [expect.objectContaining({ code: "unknownControl", path: "$.appearance" })],
        },
      },
    });
    expect(apply).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("reports Settings application failures at the global revision", async () => {
    const view = mount({
      applyAgentSettings: vi.fn(async () => Promise.reject(new Error("setting refused"))),
    });
    await waitUntilReady();

    act(() => view.store.setTree({ type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" }));
    const inspected = await send(request("app.inspect", {}, "workspace-before-settings-failure"));
    expect(inspected.result.revision).toBe(1);

    const response = await send(
      request(
        "settings.update",
        { patch: { interfaceSize: "large" }, expectedRevision: 1 },
        "settings-application-failure"
      )
    );

    expect(response.error).toMatchObject({
      data: {
        reason: "applicationFailed",
        details: { revision: 1 },
      },
    });
  });

  it("previews a required Settings restart without demanding confirmation", async () => {
    mount({
      agentSettingsContext: { ...settingsContext, dialogueDetectionActive: true },
    });
    await waitUntilReady();

    const response = await send(
      request(
        "settings.update",
        { patch: { dialogueVadEngine: "silero" }, dryRun: true },
        "settings-restart-dry"
      )
    );

    expect(response.result).toMatchObject({
      dryRun: true,
      revision: 0,
      changed: true,
      effects: ["measurementRestart"],
      confirmation: { requiredFlag: "allowMeasurementRestart" },
      state: { settings: { dialogueVadEngine: "silero" } },
    });
  });

  it("does not count initial Settings capability hydration as a revision", async () => {
    const view = mount({
      agentSettingsContext: {
        ...settingsContext,
        autostartReady: false,
        shortcutsReady: false,
      },
    });
    await waitUntilReady();
    view.rerender(
      <WorkspaceProvider>
        <Harness
          agentSettings={{ ...publicSettings, openAtLogin: true }}
          agentSettingsContext={{
            ...settingsContext,
            autostartReady: true,
            shortcutsReady: true,
          }}
          controlledAgentSettings
        />
      </WorkspaceProvider>
    );
    const inspected = await send(request("settings.inspect", {}, "settings-hydrated"));
    expect(inspected.result.revision).toBe(0);
  });

  it.each([
    [
      "autostart",
      { autostartReady: false, shortcutsReady: true },
      { interfaceSize: "large" },
      { interfaceSize: "large" },
    ],
    [
      "clear shortcut",
      { autostartReady: true, shortcutsReady: false },
      { closeBehavior: "tray" },
      { closeBehavior: "tray" },
    ],
  ])(
    "tracks ordinary Settings while %s capability hydration is unavailable",
    async (capability, readiness, patch, expectedSettings) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const flush = vi.fn(async () => {});
        mount({
          flush,
          agentSettingsContext: { ...settingsContext, ...readiness },
        });
        await vi.waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));
        const waitRequest = request(
          "app.wait",
          { afterRevision: 0, timeoutMs: 1000 },
          `settings-${capability}-wait`
        );
        const updateRequest = request(
          "settings.update",
          { patch, expectedRevision: 0 },
          `settings-${capability}-update`
        );

        act(() => adapter.handler(waitRequest));
        act(() => adapter.handler(updateRequest));
        await vi.waitFor(
          () =>
            expect(adapter.responses.some(({ requestId }) => requestId === updateRequest.id)).toBe(
              true
            ),
          { timeout: 7000 }
        );

        const response = adapter.responses.find(({ requestId }) => requestId === updateRequest.id);
        expect(response?.error).toBeUndefined();
        expect(response?.result).toMatchObject({
          revision: 1,
          changed: true,
          state: { settings: expectedSettings },
        });
        expect(
          adapter.responses.find(({ requestId }) => requestId === waitRequest.id)?.result
        ).toEqual({
          outcome: "changed",
          matchedImmediately: false,
          revision: 1,
        });
        expect(flush).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("waits outside the command queue until the global revision changes", async () => {
    const view = mount();
    await waitUntilReady();
    const waitRequest = request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, "wait-change");
    act(() => adapter.handler(waitRequest));

    const inspected = await send(request("app.inspect", {}, "inspect-during-wait"));
    expect(inspected.result.revision).toBe(0);
    act(() => view.store.setTree({ type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" }));
    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === "wait-change")).toBe(true)
    );
    expect(adapter.responses.find(({ requestId }) => requestId === "wait-change").result).toEqual({
      outcome: "changed",
      matchedImmediately: false,
      revision: 1,
    });
    expect(
      adapter.responses.find(({ requestId }) => requestId === "wait-change").result
    ).toMatchObject(goldenResult("wait.changed"));
  });

  it("releases a revision waiter immediately when its client disconnects", async () => {
    mount();
    await waitUntilReady();
    act(() => adapter.handler(request("app.wait", { afterRevision: 0, timeoutMs: 100 }, "gone")));
    act(() => adapter.handler({ type: "cancel", requestId: "gone" }));

    for (let index = 0; index < 4; index += 1) {
      act(() =>
        adapter.handler(
          request("app.wait", { afterRevision: 0, timeoutMs: 100 }, `remaining-${index}`)
        )
      );
    }

    await waitFor(() =>
      expect(
        adapter.responses.filter(({ requestId }) => requestId.startsWith("remaining-"))
      ).toHaveLength(4)
    );
    expect(adapter.responses.find(({ requestId }) => requestId === "gone")).toBeUndefined();
    expect(
      adapter.responses.filter(({ requestId }) => requestId.startsWith("remaining-"))
    ).toSatisfy((responses) => responses.every(({ error }) => error?.data?.reason === "timeout"));
  });

  it("refuses a fifth concurrent revision waiter with waitLimitReached", async () => {
    mount();
    await waitUntilReady();
    for (let index = 0; index < 4; index += 1) {
      act(() =>
        adapter.handler(
          request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, `active-${index}`)
        )
      );
    }

    const response = await send(
      request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, "over-limit")
    );

    expect(response.error).toMatchObject({
      code: -32070,
      data: { reason: "waitLimitReached" },
    });
  });

  it("shares the four-request limit between revision and measurement waits", async () => {
    mount({
      measurementContext: {
        getLiveMeasurement: () => ({ generation: 0, record: null }),
        subscribeLiveMeasurement: () => () => {},
        liveState: "stopped",
      },
    });
    await waitUntilReady();
    for (let index = 0; index < 3; index += 1) {
      act(() =>
        adapter.handler(
          request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, `shared-app-${index}`)
        )
      );
    }
    act(() =>
      adapter.handler(
        request("measurement.wait", { afterGeneration: 0, timeoutMs: 1000 }, "shared-measurement")
      )
    );

    const response = await send(
      request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, "shared-over-limit")
    );
    expect(response.error).toMatchObject({
      code: -32070,
      data: { reason: "waitLimitReached" },
    });
  });

  it("returns a timeout error with the current global revision", async () => {
    mount();
    await waitUntilReady();
    const response = await send(
      request("app.wait", { afterRevision: 0, timeoutMs: 100 }, "wait-timeout")
    );
    expect(response.error).toMatchObject({
      code: -32071,
      data: {
        reason: "timeout",
        details: { afterRevision: 0, currentRevision: 0 },
      },
    });
  });

  it("returns stable Preset missing-target errors", async () => {
    mount();
    await waitUntilReady();

    const missing = await send(
      request("preset.describe", { presetId: "missing" }, "preset-missing")
    );

    expect(missing.error).toMatchObject({
      code: -32020,
      data: { reason: "presetNotFound", path: "$.params.presetId" },
    });
  });

  it("renames, reorders, and deletes Presets with revision and persistence settlement", async () => {
    const flush = vi.fn(async () => {});
    const first = { id: "preset-1", name: "Mixing" };
    const second = { id: "preset-2", name: "Mastering" };
    mount({
      flush,
      presets: { list: [first, second], activeId: "preset-1", dirty: true },
    });
    await waitUntilReady();

    const renamed = await send(
      request(
        "preset.rename",
        { presetId: "preset-1", name: "  Final Mix  ", expectedRevision: 0 },
        "preset-rename"
      )
    );
    const reorderDryRun = await send(
      request(
        "preset.reorder",
        { presetIds: ["preset-2", "preset-1"], dryRun: true, expectedRevision: 1 },
        "preset-reorder-dry"
      )
    );
    const deleted = await send(
      request("preset.delete", { presetId: "preset-1", expectedRevision: 1 }, "preset-delete")
    );
    const listed = await send(request("preset.list", {}, "preset-list-after-delete"));

    expect(renamed.result).toMatchObject({
      dryRun: false,
      changed: true,
      state: {
        preset: { id: "preset-1", name: "Final Mix" },
        presets: { activeId: "preset-1", dirty: true },
      },
      revision: 1,
      warnings: [],
    });
    expect(renamed.result).not.toHaveProperty("presetState");
    expect(reorderDryRun.result).toMatchObject({
      dryRun: true,
      changed: true,
      state: {
        presets: {
          activeId: "preset-1",
          dirty: true,
          presetIds: ["preset-2", "preset-1"],
        },
      },
      revision: 1,
    });
    expect(deleted.result).toMatchObject({
      deletedPreset: { id: "preset-1", name: "Final Mix" },
      changed: true,
      state: { presets: { activeId: null, dirty: false } },
      revision: 2,
    });
    expect(listed.result.presets).toEqual([{ id: "preset-2", name: "Mastering" }]);
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it("keeps invalid and no-op Preset library mutations side-effect free", async () => {
    const flush = vi.fn(async () => {});
    mount({
      flush,
      presets: { list: [{ id: "preset-1", name: "Mixing" }], activeId: null, dirty: false },
    });
    await waitUntilReady();

    const noOp = await send(
      request("preset.rename", { presetId: "preset-1", name: " Mixing " }, "preset-rename-noop")
    );
    const invalid = await send(
      request("preset.reorder", { presetIds: ["missing"] }, "preset-reorder-invalid")
    );

    expect(noOp.result).toMatchObject({
      changed: false,
      revision: 0,
      state: {
        preset: { id: "preset-1", name: "Mixing" },
        presets: { activeId: null, dirty: false },
      },
    });
    expect(invalid.error).toMatchObject({
      code: -32602,
      data: {
        reason: "invalidPreset",
        details: { issues: [expect.objectContaining({ code: "invalidPermutation" })] },
      },
    });
    expect(flush).not.toHaveBeenCalled();
  });

  it("saves a captured scene and previews an update without allocating or persisting", async () => {
    const flush = vi.fn(async () => {});
    const snapshot = { tree: { type: "leaf", tabs: [] }, windowPinned: true };
    mount({
      flush,
      capturePresetSnapshot: vi.fn(async () => snapshot),
      presets: { list: [], activeId: null, dirty: false },
    });
    await waitUntilReady();

    const saved = await send(
      request(
        "preset.save",
        {
          name: "  New Mix  ",
          expectedRevision: 0,
        },
        "preset-save"
      )
    );
    const updateDryRun = await send(
      request(
        "preset.update",
        {
          presetId: "preset-new",
          expectedRevision: 1,
          dryRun: true,
        },
        "preset-update-dry"
      )
    );

    expect(saved.result).toMatchObject({
      dryRun: false,
      changed: true,
      state: {
        preset: { id: "preset-new", name: "New Mix" },
        presets: { activeId: "preset-new", dirty: false },
      },
      revision: 1,
    });
    expect(updateDryRun.result).toMatchObject({
      dryRun: true,
      changed: false,
      state: {
        preset: { id: "preset-new", name: "New Mix" },
        presets: { activeId: "preset-new", dirty: false },
      },
      revision: 1,
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("preserves structured blocking-editor refusals for Preset capture", async () => {
    const flush = vi.fn(async () => {});
    mount({
      flush,
      assertPresetOperationAllowed: (operation) => {
        throw new SceneOperationBlockedError(operation, ["crash-report"]);
      },
      presets: { list: [], activeId: null, dirty: false },
    });
    await waitUntilReady();

    const response = await send(request("preset.save", { name: "Blocked" }, "preset-save-blocked"));

    expect(response.error).toMatchObject({
      code: -32040,
      data: {
        reason: "editorActive",
        details: { operation: "preset.save", editors: ["crash-report"] },
      },
    });
    expect(flush).not.toHaveBeenCalled();
  });

  it.each([
    ["preset.save", { name: "Late Blocked" }],
    ["preset.update", { presetId: "preset-1" }],
    ["preset.apply", { presetId: "preset-1" }],
  ])("refuses %s when a blocking editor opens during scene capture", async (method, params) => {
    const flush = vi.fn(async () => {});
    const snapshot = createDeferred();
    const capturePresetSnapshot = vi.fn(() => snapshot.promise);
    let editorOpen = false;
    const view = mount({
      flush,
      capturePresetSnapshot,
      assertPresetOperationAllowed: (operation) => {
        if (editorOpen) throw new SceneOperationBlockedError(operation, ["theme"]);
      },
      applyPresetToWorkspace: true,
      presets: {
        list: [
          {
            id: "preset-1",
            name: "Mix",
            ...DEFAULT_WORKSPACE_STATE,
            windowPinned: true,
          },
        ],
        activeId: null,
        dirty: false,
      },
    });
    await waitUntilReady();
    const beforePresets = await send(request("preset.list", {}, `${method}-before`));
    const beforeWorkspace = JSON.stringify(view.store.state);
    const raw = request(method, params, `${method}-late-blocked`);

    act(() => adapter.handler(raw));
    await waitFor(() => expect(capturePresetSnapshot).toHaveBeenCalledTimes(1));
    editorOpen = true;
    await act(async () => {
      snapshot.resolve({
        ...DEFAULT_WORKSPACE_STATE,
        tree: { type: "leaf", tabs: ["captured"] },
        windowPinned: false,
      });
    });
    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === raw.id)).toBe(true)
    );

    const response = adapter.responses.find(({ requestId }) => requestId === raw.id);
    expect(response.error).toMatchObject({
      code: -32040,
      data: {
        reason: "editorActive",
        details: { operation: method, editors: ["theme"] },
      },
    });
    const afterPresets = await send(request("preset.list", {}, `${method}-after`));
    expect(afterPresets.result).toEqual(beforePresets.result);
    expect(JSON.stringify(view.store.state)).toBe(beforeWorkspace);
    expect(flush).not.toHaveBeenCalled();
  });

  it("fails one command instead of the channel when a commit is never observed", async () => {
    // A settlement predicate that never matches used to hang forever, and because commands share
    // one serialized queue every later command hung behind it - the control channel was dead until
    // the app restarted. The backstop turns that into a single stated failure.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // Resolves without ever moving Dock state, so the settlement can never match.
      mount({ executeAgentDock: vi.fn(async () => {}) });
      await vi.waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));

      act(() => adapter.handler(request("dock.enter", { edge: "top" }, "dock-stuck")));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });

      const response = adapter.responses.find(({ requestId }) => requestId === "dock-stuck");
      expect(response?.error).toMatchObject({
        code: -32031,
        data: { reason: "commitNotObserved", details: { stateCommitted: true } },
      });

      // The queue moved on rather than staying blocked behind it.
      act(() => adapter.handler(request("app.inspect", {}, "after-stuck")));
      await vi.waitFor(() =>
        expect(adapter.responses.some(({ requestId }) => requestId === "after-stuck")).toBe(true)
      );
      const after = adapter.responses.find(({ requestId }) => requestId === "after-stuck");
      expect(after.error).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails one command instead of the channel when execution never settles", async () => {
    // Settlement is bounded, but the business function a mutation awaits before it was not. A LIVE
    // stop from the error state returned a promise that never settled, and every later command hung
    // behind it in the serialized queue until the app restarted.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const inspectRevision = async (id) => {
      act(() => adapter.handler(request("app.inspect", {}, id)));
      await vi.waitFor(() =>
        expect(adapter.responses.some(({ requestId }) => requestId === id)).toBe(true)
      );
      const response = adapter.responses.find(({ requestId }) => requestId === id);
      expect(response.error).toBeUndefined();
      return response.result.revision;
    };
    try {
      const hung = createDeferred();
      const view = mount({ executeAgentDock: vi.fn(() => hung.promise) });
      await vi.waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));

      act(() => adapter.handler(request("dock.enter", { edge: "top" }, "dock-hung")));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });

      const response = adapter.responses.find(({ requestId }) => requestId === "dock-hung");
      expect(response?.error).toMatchObject({
        code: -32032,
        data: { reason: "requestNotSettled", details: { method: "dock.enter" } },
      });

      // The queue moved on, and the abandoned request's revision batch no longer swallows the
      // revision bumps of changes made outside Agent Control.
      const initial = await inspectRevision("after-hung");
      act(() => view.store.setTree({ type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" }));
      const first = await inspectRevision("after-first-change");
      act(() => view.store.setTree({ type: "leaf", tabs: ["waveform"], activeTab: "waveform" }));
      const second = await inspectRevision("after-second-change");
      expect(first).toBeGreaterThan(initial);
      expect(second).toBeGreaterThan(first);

      // Let the abandoned command reach its settlement wait, so unmounting rejects a handled promise.
      await act(async () => hung.resolve());
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels timed-out File preparation and refuses a late start", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const probe = createDeferred();
      const cancel = vi.fn();
      const start = vi.fn();
      const executeAgentTransport = vi.fn(async (_method, _params, guardFileEntry, signal) => {
        signal.addEventListener("abort", cancel, { once: true });
        await probe.promise;
        guardFileEntry(true);
        start();
      });
      mount({ executeAgentTransport });
      await vi.waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));
      act(() =>
        adapter.handler(
          request(
            "transport.file.analyze",
            { path: "/audio/slow.wav", expectedRevision: 0 },
            "slow-file-probe"
          )
        )
      );
      await act(async () => vi.advanceTimersByTimeAsync(8_100));

      expect(
        adapter.responses.find(({ requestId }) => requestId === "slow-file-probe")?.error.data
          .reason
      ).toBe("requestNotSettled");
      expect(cancel).toHaveBeenCalledOnce();
      await act(async () => probe.resolve());
      expect(start).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies a Preset whose stored controls no longer match the migrated Workspace", async () => {
    // A Preset saved before a control existed stores a different `panelControlsById` than the one
    // applying it produces, because applying migrates. Waiting for the live Workspace to equal the
    // *stored* record therefore never settled, and since commands share one serialized queue that
    // hung every later command until the app restarted.
    const flush = vi.fn(async () => {});
    const stale = {
      id: "preset-1",
      name: "Saved Long Ago",
      ...DEFAULT_WORKSPACE_STATE,
      panelControlsById: { spectrum: { spectrumSpeedPercent: 40, removedLegacyControl: 7 } },
    };
    // The Preset really does differ from what applying it yields, or the test proves nothing.
    expect(JSON.stringify(presetWorkspaceView(stale).panelControlsById)).not.toBe(
      JSON.stringify(stale.panelControlsById)
    );

    const view = mount({
      flush,
      applyPresetToWorkspace: true,
      capturePresetSnapshot: vi.fn(async () => ({
        ...DEFAULT_WORKSPACE_STATE,
        windowPinned: false,
      })),
      presets: { list: [stale], activeId: null, dirty: false },
    });
    await waitUntilReady();

    const response = await send(request("preset.apply", { presetId: "preset-1" }, "preset-stale"));

    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      dryRun: false,
      state: { preset: { id: "preset-1" } },
    });
    expect(flush).toHaveBeenCalled();

    // The channel is still usable: a hung settlement used to block everything behind it.
    const after = await send(request("app.inspect", {}, "after-stale-apply"));
    expect(after.error).toBeUndefined();
    expect(view.store.state.panelControlsById.spectrum.spectrumSpeedPercent).toBe(40);
  });

  it.each([false, true])(
    "reports only actual scene changes after a window failure (workspace changed: %s)",
    async (workspaceChanged) => {
      const initial = { ...DEFAULT_WORKSPACE_STATE, windowPinned: false };
      const target = {
        ...initial,
        ...(workspaceChanged ? { panelOrder: [...initial.panelOrder].reverse() } : {}),
        id: "preset-1",
        name: "New Look",
        windowPinned: true,
        loudnessProfileActive: "off",
      };
      const capturePresetSnapshot = vi.fn(async () => initial);
      if (workspaceChanged) {
        capturePresetSnapshot.mockResolvedValueOnce(initial).mockResolvedValue({
          ...initial,
          panelOrder: target.panelOrder,
        });
      }
      mount({
        capturePresetSnapshot,
        presets: { list: [target], activeId: null, dirty: false },
        presetApplyFailure: Object.assign(new Error("native refused"), { stage: "window" }),
      });
      await waitUntilReady();

      const response = await send(
        request(
          "preset.apply",
          { presetId: "preset-1", expectedRevision: 0 },
          "preset-window-failed"
        )
      );

      expect(response.error.data).toMatchObject({
        reason: "applicationFailed",
        details: {
          stage: "window",
          changed: workspaceChanged ? ["workspace"] : [],
          partial: workspaceChanged,
          presetState: { activeId: null, dirty: false },
        },
      });
    }
  );

  it("applies a matching Preset by associating it without replacing the Workspace", async () => {
    const flush = vi.fn(async () => {});
    const snapshot = { tree: { type: "leaf", tabs: [] }, windowPinned: true };
    mount({
      flush,
      capturePresetSnapshot: vi.fn(async () => snapshot),
      presets: {
        list: [{ id: "preset-1", name: "Mix", ...snapshot }],
        activeId: null,
        dirty: false,
      },
    });
    await waitUntilReady();

    const response = await send(
      request(
        "preset.apply",
        {
          presetId: "preset-1",
          expectedRevision: 0,
        },
        "preset-apply"
      )
    );

    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      dryRun: false,
      changed: true,
      state: {
        preset: { id: "preset-1", name: "Mix" },
        presets: { activeId: "preset-1", dirty: false },
      },
      revision: 1,
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("publishes one revision after all staggered Preset Apply commits settle", async () => {
    const flush = vi.fn(async () => {});
    const presetApplyBarrier = createDeferred();
    const target = {
      id: "preset-1",
      name: "Target",
      ...DEFAULT_WORKSPACE_STATE,
      tree: { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
    };
    const view = mount({
      flush,
      applyPresetToWorkspace: true,
      presetApplyBarrier: presetApplyBarrier.promise,
      capturePresetSnapshot: vi.fn(async () => ({
        ...DEFAULT_WORKSPACE_STATE,
        windowPinned: false,
      })),
      presets: { list: [target], activeId: null, dirty: false },
    });
    await waitUntilReady();
    const applyRequest = request(
      "preset.apply",
      { presetId: "preset-1", expectedRevision: 0 },
      "staggered-preset-apply"
    );
    act(() => {
      adapter.handler(applyRequest);
    });
    await waitFor(() => expect(view.store.state.tree).toEqual(target.tree));

    act(() => {
      adapter.handler(
        request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, "wait-preset-apply")
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      adapter.responses.find(({ requestId }) => requestId === "wait-preset-apply")
    ).toBeUndefined();

    await act(async () => {
      presetApplyBarrier.resolve();
    });
    await waitFor(() =>
      expect(
        adapter.responses.some(({ requestId }) => requestId === "staggered-preset-apply")
      ).toBe(true)
    );
    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === "wait-preset-apply")).toBe(
        true
      )
    );
    const applied = adapter.responses.find(
      ({ requestId }) => requestId === "staggered-preset-apply"
    );
    const waited = adapter.responses.find(({ requestId }) => requestId === "wait-preset-apply");

    expect(applied.result.revision).toBe(1);
    expect(waited.result).toEqual({
      outcome: "changed",
      matchedImmediately: false,
      revision: 1,
    });
    expect(view.store.state.tree).toEqual(target.tree);
    expect(applied.result.state.presets).toMatchObject({
      activeId: "preset-1",
      dirty: false,
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("previews Preset resource fallbacks", async () => {
    const target = {
      id: "preset-1",
      name: "Mix",
      tree: { type: "leaf", tabs: [] },
      windowPinned: true,
      loudnessProfileActive: "profile:deleted",
      dock: { enabled: true, monitor: "missing-monitor" },
    };
    mount({
      capturePresetSnapshot: vi.fn(async () => ({ tree: target.tree, windowPinned: true })),
      presets: { list: [target], activeId: null, dirty: false },
      agentDockContext: {
        monitors: [{ id: "stale", name: "Disconnected" }],
        fallbackMonitor: "stale",
        readMonitorInventory: async () => ({
          monitors: [{ id: "monitor-1", name: "Display 1" }],
          fallbackMonitor: "monitor-1",
          monitorInventoryReady: true,
        }),
      },
    });
    await waitUntilReady();

    const response = await send(
      request("preset.apply", { presetId: "preset-1", dryRun: true }, "preset-fallback-dry")
    );

    expect(response.result.warnings).toEqual([
      {
        code: "loudnessProfileUnavailable",
        path: "$.loudnessProfileActive",
        requested: "deleted",
        effective: null,
      },
      {
        code: "dockMonitorUnavailable",
        path: "$.dock.monitor",
        requested: "missing-monitor",
        effective: "monitor-1",
      },
    ]);
  });

  it("reports the channel fallback and applies the saved channels unchanged", async () => {
    const target = {
      id: "preset-1",
      name: "Surround",
      ...structuredClone(DEFAULT_WORKSPACE_STATE),
      tree: { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
      panelControlsById: {
        ...structuredClone(DEFAULT_WORKSPACE_STATE.panelControlsById),
        spectrum: {
          ...structuredClone(DEFAULT_WORKSPACE_STATE.panelControlsById.spectrum),
          spectrumChannel: { type: "pair", x: 4, y: 5 },
        },
      },
    };
    const view = mount({
      applyPresetToWorkspace: true,
      analysisContext: { channelCount: 2, channelLabels: ["L", "R"] },
      capturePresetSnapshot: vi.fn(async () => ({
        ...structuredClone(DEFAULT_WORKSPACE_STATE),
        windowPinned: false,
      })),
      presets: { list: [target], activeId: null, dirty: false },
    });
    await waitUntilReady();

    const response = await send(
      request("preset.apply", { presetId: "preset-1" }, "preset-channel-adaptation")
    );

    expect(response.error).toBeUndefined();
    expect(response.result.warnings).toEqual([
      expect.objectContaining({
        code: "channelSelectionAdapted",
        path: "$.panelControlsById.spectrum.spectrumChannel",
        requested: { type: "pair", x: 4, y: 5 },
        effective: { type: "pair", x: 0, y: 1 },
      }),
    ]);
    // The panel keeps the request; it analyses the fallback until a source has those channels.
    expect(view.store.state.panelControlsById.spectrum.spectrumChannel).toEqual({
      type: "pair",
      x: 4,
      y: 5,
    });
    expect(target.panelControlsById.spectrum.spectrumChannel).toEqual({
      type: "pair",
      x: 4,
      y: 5,
    });
  });

  it("does not advance the public revision for transient fullscreen state", async () => {
    const view = mount();
    await waitUntilReady();

    act(() => view.store.setFullscreen("spectrum"));
    const inspected = await send(request("app.inspect", {}, "inspect-fullscreen"));

    expect(inspected.result.revision).toBe(0);
  });

  it("reports Loudness reference availability from the active Profile", async () => {
    mount({ hasLoudnessReference: true });
    await waitUntilReady();

    const inspected = await send(request("app.inspect", {}, "inspect-reference"));
    const loudness = inspected.result.workspace.panels.find(({ id }) => id === "loudness");

    expect(loudness.controls.layers).toEqual(["momentary", "shortTerm", "reference"]);
  });

  it("reports panel analysis against the current channel topology", async () => {
    const view = mount({ analysisContext: { channelCount: 4 } });
    await waitUntilReady();
    act(() => {
      view.store.setPanelControlsForPanel("spectrum", {
        ...view.store.state.panelControlsById.spectrum,
        spectrumChannel: { type: "pair", x: 0, y: 3 },
      });
    });

    const inspected = await send(request("app.inspect", {}, "inspect-analysis"));
    const spectrum = inspected.result.workspace.panels.find(({ id }) => id === "spectrum");

    expect(spectrum.analysis).toEqual({ status: "active" });
  });

  it("reports the channel a panel analyses while its requested one waits for channels", async () => {
    const channelTopology = {
      channelCount: 2,
      spectrumChannelOptions: buildSpectrumChannelOptions(2, ["L", "R"]),
      peakLabelContext: {},
    };
    const view = mount({ analysisContext: { channelCount: 2, channelTopology } });
    await waitUntilReady();
    act(() => {
      view.store.setPanelControlsForPanel("spectrum", {
        ...view.store.state.panelControlsById.spectrum,
        spectrumChannel: { type: "pair", x: 4, y: 5 },
      });
    });

    const inspected = await send(request("app.inspect", {}, "inspect-effective-channel"));
    const spectrum = inspected.result.workspace.panels.find(({ id }) => id === "spectrum");

    expect(spectrum.controls.channel).toEqual({ type: "pair", x: 4, y: 5 });
    expect(spectrum.analysis).toEqual({
      status: "waitingForChannels",
      effectiveChannel: { type: "pair", x: 0, y: 1 },
    });
  });

  it("describes one live panel with its dynamic public control schema", async () => {
    mount({ analysisContext: { channelCount: 6 }, hasLoudnessReference: false });
    await waitUntilReady();

    const response = await send(
      request("panel.describe", { panelId: "loudness" }, "describe-panel")
    );

    expect(response.result).toMatchObject({
      revision: 0,
      panel: {
        id: "loudness",
        moduleId: "loudness",
        controls: { layers: ["momentary", "shortTerm"] },
      },
      schema: {
        type: "object",
        patchMode: "merge",
        properties: {
          layers: { options: ["momentary", "shortTerm"] },
        },
      },
    });
  });

  it("returns panelNotFound when describing an unknown panel", async () => {
    mount();
    await waitUntilReady();

    const response = await send(
      request("panel.describe", { panelId: "missing" }, "describe-missing")
    );

    expect(response.error).toMatchObject({
      code: -32010,
      data: { reason: "panelNotFound", path: "$.params.panelId" },
    });
  });

  it("suggests the closest Panel IDs for an unknown panel", async () => {
    mount();
    await waitUntilReady();

    const response = await send(
      request("panel.describe", { panelId: "levelMetr" }, "describe-typo")
    );

    expect(response.error.data.reason).toBe("panelNotFound");
    expect(response.error.data.details.suggestions).toEqual(["levelMeter"]);
    expect(response.error.data.details.availablePanelIds).toContain("levelMeter");
  });

  it("describes and inspects Axis Control without mutating Workspace state", async () => {
    const view = mount({
      analysisContext: { timeMaxWindowSec: 3600, timeMaxOffsetSec: 3540 },
    });
    await waitUntilReady();
    const initialState = view.store.state;

    const described = await send(request("axis.describe", {}, "axis-describe"));
    const inspected = await send(request("axis.inspect", {}, "axis-inspect"));

    expect(described.result).toMatchObject({
      revision: 0,
      schema: {
        time: { properties: { windowSec: { maximum: 3600 } } },
      },
      shared: { frequency: { minHz: 20, maxHz: 20000 } },
    });
    expect(inspected.result).toMatchObject({
      revision: 0,
      shared: { time: { windowSec: 60, offsetSec: 0 } },
      panels: expect.any(Array),
    });
    expect(inspected.result).not.toHaveProperty("schema");
    expect(view.store.state).toBe(initialState);
  });

  it("updates a shared axis as one durable Workspace mutation", async () => {
    const flush = vi.fn(async () => {});
    const presets = { activeId: "preset-1", dirty: false };
    const view = mount({ flush, presets });
    await waitUntilReady();

    const response = await send(
      request(
        "axis.shared.update",
        {
          kind: "frequency",
          range: { minHz: 200, maxHz: 5000 },
          expectedRevision: 0,
        },
        "axis-shared-update"
      )
    );

    expect(response.result).toMatchObject({
      dryRun: false,
      revision: 1,
      changed: true,
      warnings: [],
      state: {
        axis: { shared: { frequency: { minHz: 200, maxHz: 5000 } } },
        preset: { activeId: "preset-1", dirty: true },
      },
    });
    expect(response.result).not.toHaveProperty("axis");
    expect(response.result).not.toHaveProperty("preset");
    expect(response.result).not.toHaveProperty("persisted");
    expect(view.store.state.axisViewports.frequency).toEqual({ min: 200, max: 5000 });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("dry-runs a panel unlink and rejects a linked local range atomically", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const initialState = view.store.state;

    const dryRun = await send(
      request(
        "axis.panel.update",
        {
          panelId: "spectrum",
          kind: "frequency",
          patch: { linked: false, range: { minHz: 200, maxHz: 5000 } },
          dryRun: true,
        },
        "axis-panel-dry"
      )
    );
    const invalid = await send(
      request(
        "axis.panel.update",
        {
          panelId: "spectrum",
          kind: "frequency",
          patch: { range: { minHz: 200, maxHz: 5000 } },
        },
        "axis-panel-invalid"
      )
    );

    expect(dryRun.result).toMatchObject({
      dryRun: true,
      revision: 0,
      changed: true,
      state: {
        axis: {
          panels: expect.arrayContaining([
            expect.objectContaining({
              id: "spectrum",
              axes: expect.objectContaining({
                frequency: expect.objectContaining({ linked: false }),
              }),
            }),
          ]),
        },
      },
    });
    expect(invalid.error).toMatchObject({
      code: -32602,
      data: {
        reason: "invalidAxis",
        details: { issues: [expect.objectContaining({ code: "rangeWhileLinked" })] },
      },
    });
    expect(view.store.state).toBe(initialState);
    expect(flush).not.toHaveBeenCalled();
  });

  it("resets panel and shared axes and returns stable target errors", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    act(() => {
      view.store.replaceWorkspace({
        ...view.store.state,
        axisViewports: {
          ...view.store.state.axisViewports,
          frequency: { min: 200, max: 5000 },
        },
        panelControlsById: {
          ...view.store.state.panelControlsById,
          spectrum: {
            ...view.store.state.panelControlsById.spectrum,
            linkFrequencyViewport: false,
            spectrumXMinFreq: 1000,
            spectrumXMaxFreq: 8000,
          },
        },
      });
    });
    flush.mockClear();

    const panelReset = await send(
      request(
        "axis.panel.reset",
        { panelId: "spectrum", kind: "frequency", expectedRevision: 1 },
        "axis-panel-reset"
      )
    );
    const sharedReset = await send(
      request("axis.shared.reset", { kind: "frequency", expectedRevision: 2 }, "axis-shared-reset")
    );
    const unavailable = await send(
      request(
        "axis.panel.reset",
        { panelId: "levelMeter", kind: "frequency", expectedRevision: 3 },
        "axis-unavailable"
      )
    );

    expect(panelReset.result.changed).toBe(true);
    expect(sharedReset.result.state.axis.shared.frequency).toEqual({ minHz: 20, maxHz: 20000 });
    expect(unavailable.error).toMatchObject({
      code: -32012,
      data: { reason: "axisUnavailable", path: "$.params.kind" },
    });
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it("returns one structured error for invalid or unsupported requests", async () => {
    mount();
    await waitUntilReady();
    const response = await send(request("unknown.method", {}, "bad"));
    expect(response).toEqual({
      requestId: "bad",
      error: expect.objectContaining({
        code: -32601,
        data: expect.objectContaining({ reason: "methodNotFound" }),
      }),
    });
    expect(adapter.respond).toHaveBeenCalledTimes(1);
  });

  it("dry-runs with planned IDs without mutation or persistence", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const initialState = view.store.state;
    const response = await send(
      request(
        "workspace.applyLayout",
        {
          dryRun: true,
          expectedRevision: 0,
          layout: { type: "panel", key: "map", moduleId: "stereo-map" },
        },
        "dry"
      )
    );

    expect(response.result).toMatchObject({
      revision: 0,
      dryRun: true,
      changed: true,
      state: { workspace: { layout: { type: "panel", panelId: "stereo-map-2" } } },
      createdPanels: { map: "stereo-map-2" },
    });
    expect(response.result).not.toHaveProperty("persisted");
    expect(view.store.state).toBe(initialState);
    expect(flush).not.toHaveBeenCalled();
  });

  it("updates panel controls atomically and returns the complete persisted panel", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();

    const response = await send(
      request(
        "panel.update",
        {
          panelId: "levelMeter",
          expectedRevision: 0,
          patch: { mode: "rms", playbackMax: true },
        },
        "panel-update"
      )
    );

    expect(response.result).toMatchObject({
      dryRun: false,
      revision: 1,
      changed: true,
      warnings: [],
      state: {
        panel: {
          id: "levelMeter",
          moduleId: "levelMeter",
          controls: { mode: "rms", playbackMax: true },
        },
        preset: { activeId: null, dirty: false },
      },
    });
    expect(response.result).not.toHaveProperty("panel");
    expect(response.result).not.toHaveProperty("preset");
    expect(response.result).not.toHaveProperty("persisted");
    expect(view.store.state.panelControlsById.levelMeter).toMatchObject({
      levelMeterMode: "rms",
      levelMeterPlaybackMax: true,
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("persists a panel update in the same commit as a rename", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({
      flush,
      afterSetPanelControls: (store) => store.renamePanel("levelMeter", "Main Meter"),
    });
    await waitUntilReady();

    const response = await send(
      request(
        "panel.update",
        { panelId: "levelMeter", expectedRevision: 0, patch: { mode: "rms" } },
        "renamed-panel-update"
      )
    );

    expect(response.result.state.panel).toMatchObject({
      title: "Main Meter",
      controls: { mode: "rms" },
    });
    expect(view.store.state.panelsById.levelMeter.customTitle).toBe("Main Meter");
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("dry-runs a panel update without changing revision, state, or persistence", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const initialState = view.store.state;

    const response = await send(
      request(
        "panel.update",
        { panelId: "levelMeter", dryRun: true, patch: { mode: "rms" } },
        "panel-dry"
      )
    );

    expect(response.result).toMatchObject({
      dryRun: true,
      revision: 0,
      changed: true,
      state: { panel: { controls: { mode: "rms" } } },
    });
    expect(response.result).toMatchObject(goldenResult("mutation.panelDryRun"));
    expect(view.store.state).toBe(initialState);
    expect(flush).not.toHaveBeenCalled();
  });

  it("returns all panel validation issues without partial mutation", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const initialControls = view.store.state.panelControlsById.levelMeter;

    const response = await send(
      request(
        "panel.update",
        {
          panelId: "levelMeter",
          patch: { unknown: true, mode: "vu", playbackMax: "yes" },
        },
        "panel-invalid"
      )
    );

    expect(response.error).toMatchObject({
      data: {
        reason: "invalidControls",
        path: "$.params.patch",
        details: {
          issues: [
            expect.objectContaining({ code: "unknownControl", path: "$.unknown" }),
            expect.objectContaining({ code: "invalidEnum", path: "$.mode" }),
            expect.objectContaining({ code: "invalidType", path: "$.playbackMax" }),
          ],
        },
      },
    });
    expect(view.store.state.panelControlsById.levelMeter).toBe(initialControls);
    expect(flush).not.toHaveBeenCalled();
  });

  it("names the intended control and the inspection wrapper in panel validation issues", async () => {
    mount();
    await waitUntilReady();

    const typo = await send(
      request("panel.update", { panelId: "levelMeter", patch: { mdoe: "vu" } }, "panel-typo")
    );
    expect(typo.error.data.details.issues).toEqual([
      expect.objectContaining({ code: "unknownControl", path: "$.mdoe", suggestions: ["mode"] }),
    ]);

    const wrapped = await send(
      request(
        "panel.update",
        { panelId: "levelMeter", patch: { controls: { mode: "peak" } } },
        "panel-wrapped"
      )
    );
    const [issue] = wrapped.error.data.details.issues;
    expect(issue).toMatchObject({ code: "unknownControl", path: "$.controls" });
    expect(issue.message).toContain('remove the "controls" wrapper');
  });

  it("keeps a no-op panel update clean and marks an effective update dirty", async () => {
    const flush = vi.fn(async () => {});
    const presets = { activeId: "preset-1", dirty: false };
    const view = mount({ flush, presets });
    await waitUntilReady();
    const initialState = view.store.state;

    const noOp = await send(
      request("panel.update", { panelId: "levelMeter", patch: { mode: "peak" } }, "panel-no-op")
    );
    expect(noOp.result).toMatchObject({
      revision: 0,
      changed: false,
      state: { preset: { activeId: "preset-1", dirty: false } },
    });
    expect(view.store.state).toBe(initialState);
    expect(flush).not.toHaveBeenCalled();

    const changed = await send(
      request("panel.update", { panelId: "levelMeter", patch: { mode: "rms" } }, "panel-dirty")
    );
    expect(changed.result.state.preset).toEqual({ activeId: "preset-1", dirty: true });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("reports a panel persistence failure with the committed revision", async () => {
    const flush = vi
      .fn()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined);
    const view = mount({ flush });
    await waitUntilReady();
    act(() => {
      adapter.handler(request("app.wait", { afterRevision: 0, timeoutMs: 1000 }, "wait-flush"));
    });

    const response = await send(
      request("panel.update", { panelId: "levelMeter", patch: { mode: "rms" } }, "panel-flush")
    );

    expect(response.error).toMatchObject({
      code: -32030,
      data: {
        reason: "persistenceFailed",
        details: { stateCommitted: true, revision: 1 },
      },
    });
    expect(view.store.state.panelControlsById.levelMeter.levelMeterMode).toBe("rms");

    await waitFor(() =>
      expect(adapter.responses.some(({ requestId }) => requestId === "wait-flush")).toBe(true)
    );
    expect(adapter.responses.find(({ requestId }) => requestId === "wait-flush").result).toEqual({
      outcome: "changed",
      matchedImmediately: false,
      revision: 1,
    });

    const recovered = await send(
      request(
        "panel.update",
        { panelId: "levelMeter", patch: { mode: "peak" }, expectedRevision: 1 },
        "panel-after-flush"
      )
    );
    expect(recovered.result).toMatchObject({ changed: true, revision: 2 });
  });

  it("resets panel controls and local axis state as one persisted Workspace mutation", async () => {
    const flush = vi.fn(async () => {});
    const presets = { activeId: "preset-1", dirty: false };
    const view = mount({ flush, presets });
    await waitUntilReady();
    act(() => {
      view.store.setPanelControlsForPanel("spectrum", {
        ...view.store.state.panelControlsById.spectrum,
        spectrumMaxHold: "hold",
        spectrumSpeedPercent: 80,
        linkFrequencyViewport: false,
        spectrumXMinFreq: 200,
        spectrumXMaxFreq: 5000,
      });
    });
    const revision = (await send(request("app.inspect", {}, "before-reset"))).result.revision;
    flush.mockClear();

    const response = await send(
      request("panel.reset", { panelId: "spectrum", expectedRevision: revision }, "panel-reset")
    );

    expect(response.result).toMatchObject({
      dryRun: false,
      revision: revision + 1,
      changed: true,
      warnings: [],
      state: {
        panel: {
          id: "spectrum",
          moduleId: "spectrum",
          controls: { maxHold: "off", speedPercent: 25 },
          axes: { frequency: { linked: true } },
        },
        preset: { activeId: "preset-1", dirty: true },
      },
    });
    expect(view.store.state.panelControlsById.spectrum).toMatchObject({
      spectrumMaxHold: "off",
      spectrumSpeedPercent: 25,
      linkFrequencyViewport: true,
      spectrumXMinFreq: 20,
      spectrumXMaxFreq: 20000,
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("dry-runs and no-ops panel resets without persistence", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const initialState = view.store.state;

    const noOp = await send(request("panel.reset", { panelId: "stereo-map" }, "reset-no-op"));
    const dryRun = await send(
      request("panel.reset", { panelId: "spectrogram", dryRun: true }, "reset-dry")
    );

    expect(noOp.result).toMatchObject({ revision: 0, changed: false, dryRun: false });
    expect(dryRun.result).toMatchObject({ revision: 0, changed: false, dryRun: true });
    expect(view.store.state).toBe(initialState);
    expect(flush).not.toHaveBeenCalled();
  });

  it("applies once, waits for commit and persistence, and returns the committed revision", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const response = await send(
      request(
        "workspace.applyLayout",
        {
          expectedRevision: 0,
          layout: { type: "panel", panelId: "spectrum" },
        },
        "apply"
      )
    );

    expect(response.result).toMatchObject({
      revision: 1,
      changed: true,
      state: { workspace: { layout: { type: "panel", panelId: "spectrum" } } },
    });
    expect(response.result).not.toHaveProperty("layout");
    expect(response.result).not.toHaveProperty("persisted");
    expect(view.store.state.tree).toEqual({
      type: "leaf",
      tabs: ["spectrum"],
      activeTab: "spectrum",
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("applies an empty Workspace and accepts its inspected layout again", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();

    const applied = await send(
      request("workspace.applyLayout", { layout: null, expectedRevision: 0 }, "empty-layout-apply")
    );
    expect(applied.result).toMatchObject({ changed: true, state: { workspace: { layout: null } } });
    expect(view.store.state).toMatchObject({
      tree: null,
      panelsById: {},
      panelOrder: [],
      panelControlsById: {},
      pinnedPanelsById: {},
    });

    const inspected = await send(request("app.inspect", {}, "empty-layout-inspect"));
    expect(inspected.result.workspace.layout).toBeNull();
    const reapplied = await send(
      request(
        "workspace.applyLayout",
        { layout: inspected.result.workspace.layout, expectedRevision: inspected.result.revision },
        "empty-layout-reapply"
      )
    );
    expect(reapplied.result).toMatchObject({
      changed: false,
      state: { workspace: { layout: null } },
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("does not commit or persist when applying the current layout", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    const initialState = view.store.state;
    const inspected = await send(request("app.inspect", {}, "inspect-current"));

    const response = await send(
      request(
        "workspace.applyLayout",
        { expectedRevision: 0, layout: inspected.result.workspace.layout },
        "apply-current"
      )
    );

    expect(response.result).toMatchObject({
      revision: 0,
      changed: false,
      state: { workspace: { layout: inspected.result.workspace.layout } },
    });
    expect(view.store.state).toBe(initialState);
    expect(flush).not.toHaveBeenCalled();
  });

  it("checks revision at the queue head before compiling or mutating", async () => {
    const flush = vi.fn(async () => {});
    const view = mount({ flush });
    await waitUntilReady();
    act(() => view.store.setTree({ type: "leaf", tabs: ["stats"], activeTab: "stats" }));

    const response = await send(
      request(
        "workspace.applyLayout",
        {
          expectedRevision: 0,
          layout: { type: "panel", key: "new", moduleId: "spectrum" },
        },
        "stale"
      )
    );

    expect(response.error).toMatchObject({
      code: -32004,
      data: expect.objectContaining({ reason: "revisionConflict" }),
    });
    expect(view.store.state.tree).toEqual({
      type: "leaf",
      tabs: ["stats"],
      activeTab: "stats",
    });
    expect(flush).not.toHaveBeenCalled();
  });

  it("reports the committed revision when persistence fails", async () => {
    const flush = vi.fn(async () => {
      throw new Error("disk full");
    });
    mount({ flush });
    await waitUntilReady();
    const response = await send(
      request(
        "workspace.applyLayout",
        { layout: { type: "panel", panelId: "spectrum" } },
        "failed-flush"
      )
    );
    expect(response.error).toMatchObject({
      code: -32030,
      data: {
        reason: "persistenceFailed",
        details: { stateCommitted: true, revision: 1 },
      },
    });
    expect(response).not.toHaveProperty("result");
  });

  it("serializes requests and never sends a late response after unmount", async () => {
    /** @type {(value?: unknown) => void} */
    let releaseFlush;
    const flush = vi.fn(() => new Promise((resolve) => (releaseFlush = resolve)));
    const view = mount({ flush });
    await waitUntilReady();

    act(() => {
      adapter.handler(
        request(
          "workspace.applyLayout",
          { layout: { type: "panel", panelId: "spectrum" } },
          "first"
        )
      );
      adapter.handler(request("app.inspect", {}, "second"));
    });
    await waitFor(() => expect(releaseFlush).toBeTypeOf("function"));
    expect(adapter.responses).toHaveLength(0);

    view.unmount();
    releaseFlush();
    await Promise.resolve();
    await Promise.resolve();
    expect(adapter.responses).toHaveLength(0);
  });

  it("bumps the revision when the theme library changes outside a command", async () => {
    const view = mount({ customThemes: { "t-1": makeTheme("t-1", "Studio") } });
    await waitUntilReady();
    const before = (await send(request("app.capabilities", {}, "theme-before"))).result.revision;

    view.rerender(
      <WorkspaceProvider>
        <Harness
          customThemes={{
            "t-1": makeTheme("t-1", "Studio"),
            "t-2": makeTheme("t-2", "Night"),
          }}
        />
      </WorkspaceProvider>
    );

    const after = (await send(request("app.capabilities", {}, "theme-after"))).result.revision;
    expect(after).toBe(before + 1);
  });

  it("tracks Appearance, custom order, and complete Theme documents but not system resolution", async () => {
    const first = makeTheme("custom-a", "A");
    const second = makeTheme("custom-b", "B");
    const system = {
      appearance: { mode: "system", selectedThemeId: null, resolvedThemeId: "plvs-dark" },
      themes: [first, second],
    };
    const view = mount({ themeState: system });
    await waitUntilReady();
    const initialRevision = (await send(request("app.capabilities", {}, "theme-state-start")))
      .result.revision;
    expect(initialRevision).toBe(0);

    const rerender = async (themeState, id) => {
      view.rerender(
        <WorkspaceProvider>
          <Harness themeState={themeState} />
        </WorkspaceProvider>
      );
      return (await send(request("app.capabilities", {}, id))).result.revision;
    };

    let revision = await rerender(
      { ...system, appearance: { ...system.appearance, resolvedThemeId: "plvs-light" } },
      "theme-resolution"
    );
    expect(revision).toBe(0);

    const fixed = {
      ...system,
      appearance: { mode: "fixed", selectedThemeId: "custom-a", resolvedThemeId: "custom-a" },
    };
    revision = await rerender(fixed, "theme-selection");
    expect(revision).toBe(1);

    const edited = {
      ...fixed,
      themes: [{ ...first, core: { ...first.core, workspace: "#111111" } }, second],
    };
    revision = await rerender(edited, "theme-document");
    expect(revision).toBe(2);

    revision = await rerender({ ...edited, themes: [...edited.themes].reverse() }, "theme-order");
    expect(revision).toBe(3);
  });

  it("increments the global revision once for a simultaneous Theme library and Appearance commit", async () => {
    const before = {
      appearance: { mode: "system", selectedThemeId: null, resolvedThemeId: "plvs-dark" },
      themes: [],
    };
    const view = mount({ themeState: before });
    await waitUntilReady();
    const created = makeTheme("custom-created", "Created");
    view.rerender(
      <WorkspaceProvider>
        <Harness
          themeState={{
            appearance: {
              mode: "fixed",
              selectedThemeId: created.id,
              resolvedThemeId: created.id,
            },
            themes: [created],
          }}
        />
      </WorkspaceProvider>
    );

    const revision = (await send(request("app.capabilities", {}, "theme-cross-store"))).result
      .revision;
    expect(revision).toBe(1);
  });

  it("bumps the revision when the loudness profile library changes outside a command", async () => {
    const view = mount({ loudnessProfiles: [{ id: "p-1", name: "EBU R128", rules: [] }] });
    await waitUntilReady();
    const before = (await send(request("app.capabilities", {}, "loudness-before"))).result.revision;

    view.rerender(
      <WorkspaceProvider>
        <Harness
          loudnessProfiles={[
            { id: "p-1", name: "EBU R128", rules: [] },
            { id: "p-2", name: "ATSC A/85", rules: [] },
          ]}
        />
      </WorkspaceProvider>
    );

    const after = (await send(request("app.capabilities", {}, "loudness-after"))).result.revision;
    expect(after).toBe(before + 1);
  });

  it("tracks active selection and every normalized Loudness Profile field in revision identity", async () => {
    const base = {
      id: "p-1",
      name: "EBU R128",
      referenceLufs: -23,
      rules: [{ metricId: "integrated", op: ">", value: -22.5, severity: "fail" }],
    };
    settingsStore.patch({
      loudnessProfiles: { active: "off", profiles: [base] },
    });
    const view = mount({ loudnessProfiles: [base] });
    await waitUntilReady();
    let revision = (await send(request("app.capabilities", {}, "profile-revision-start"))).result
      .revision;

    const expectOneBump = async (profiles, active, id) => {
      settingsStore.patch({ loudnessProfiles: { active, profiles } });
      view.rerender(
        <WorkspaceProvider>
          <Harness loudnessProfiles={profiles} />
        </WorkspaceProvider>
      );
      await waitFor(async () => {
        const next = (await send(request("app.capabilities", {}, id))).result.revision;
        expect(next).toBe(revision + 1);
        revision = next;
      });
    };

    await expectOneBump([base], "profile:p-1", "profile-selection");
    const ruleEdited = {
      ...base,
      rules: [{ ...base.rules[0], value: -21.5, severity: "warn" }],
    };
    await expectOneBump([ruleEdited], "profile:p-1", "profile-rule");
    const renamed = { ...ruleEdited, name: "Renamed" };
    await expectOneBump([renamed], "profile:p-1", "profile-rename");
    const created = { id: "p-2", name: "Second", referenceLufs: null, rules: [] };
    await expectOneBump([renamed, created], "profile:p-1", "profile-create");
    await expectOneBump([created, renamed], "profile:p-1", "profile-reorder");
    await expectOneBump([renamed], "profile:p-1", "profile-delete");

    view.rerender(
      <WorkspaceProvider>
        <Harness loudnessProfiles={structuredClone([renamed])} />
      </WorkspaceProvider>
    );
    const noOp = (await send(request("app.capabilities", {}, "profile-noop"))).result.revision;
    expect(noOp).toBe(revision);
  });

  it("exports the normalized Everything configuration without changing revision", async () => {
    const configuration = {
      app: "PLVS",
      kind: "configuration-profile",
      version: 2,
      settings: { interfaceSize: "large" },
      workspace: {},
      presets: { list: [], activeId: null },
      themes: { themes: {}, order: [] },
      windowBounds: null,
      captureDeviceId: "default",
      keyboardShortcuts: publicSettings.keyboardShortcuts,
    };
    const exportConfiguration = vi.fn(async () => configuration);
    mount({ exportConfiguration });
    await waitUntilReady();

    const before = (await send(request("app.capabilities", {}, "config-before"))).result.revision;
    const response = await send(request("config.export", {}, "config-export"));
    const after = (await send(request("app.capabilities", {}, "config-after"))).result.revision;

    expect(response.result).toEqual({ revision: before, configuration });
    expect(after).toBe(before);
    expect(exportConfiguration).toHaveBeenCalledTimes(1);
  });

  it("validates configuration imports without writing or relaunching in dry-run", async () => {
    const configuration = { app: "PLVS", kind: "configuration-profile", version: 1 };
    const normalized = { ...configuration, settings: {}, workspace: {} };
    const normalizeConfiguration = vi.fn(() => normalized);
    const importConfiguration = vi.fn();
    const relaunchAfterConfigurationChange = vi.fn();
    mount({ normalizeConfiguration, importConfiguration, relaunchAfterConfigurationChange });
    await waitUntilReady();

    const response = await send(
      request("config.import", { configuration, expectedRevision: 0, dryRun: true }, "config-dry")
    );

    expect(response.result).toEqual({
      dryRun: true,
      revision: 0,
      changed: true,
      relaunch: false,
      configuration: normalized,
    });
    expect(normalizeConfiguration).toHaveBeenCalledWith(configuration);
    expect(importConfiguration).not.toHaveBeenCalled();
    expect(relaunchAfterConfigurationChange).not.toHaveBeenCalled();
  });

  it("relaunches only after the CLI has received a persisted configuration result", async () => {
    const configuration = { app: "PLVS", kind: "configuration-profile", version: 1 };
    const delivery = createDeferred();
    const order = [];
    const importConfiguration = vi.fn(async () => order.push("persisted"));
    const relaunchAfterConfigurationChange = vi.fn(async () => order.push("relaunched"));
    adapter.respond.mockImplementationOnce(
      standIn(async (response) => {
        adapter.responses.push(response);
        order.push("response-started");
        await delivery.promise;
        order.push("response-delivered");
      })
    );
    mount({
      importConfiguration,
      normalizeConfiguration: (value) => value,
      relaunchAfterConfigurationChange,
    });
    await waitUntilReady();

    const response = await send(
      request("config.import", { configuration, expectedRevision: 0 }, "config-import")
    );
    expect(response).toEqual({
      requestId: "config-import",
      result: { dryRun: false, revision: 0, changed: true, relaunch: true },
      awaitDelivery: true,
    });
    expect(order).toEqual(["persisted", "response-started"]);

    delivery.resolve();
    await waitFor(() => expect(relaunchAfterConfigurationChange).toHaveBeenCalledTimes(1));
    expect(order).toEqual(["persisted", "response-started", "response-delivered", "relaunched"]);
  });

  it("refuses configuration import before mutation while a blocking editor is open", async () => {
    const importConfiguration = vi.fn();
    mount({
      importConfiguration,
      normalizeConfiguration: (value) => value,
      assertPresetOperationAllowed: (operation) => {
        throw new SceneOperationBlockedError(operation, ["theme"]);
      },
    });
    await waitUntilReady();

    const response = await send(
      request(
        "config.import",
        {
          configuration: { app: "PLVS", kind: "configuration-profile", version: 1 },
          expectedRevision: 0,
        },
        "config-blocked"
      )
    );

    expect(response.error.data.reason).toBe("editorActive");
    expect(response.error.data.details.editors).toEqual(["theme"]);
    expect(importConfiguration).not.toHaveBeenCalled();
  });

  describe("Theme Control", () => {
    function authoring(name = "Studio", overrides = {}) {
      const { id: _id, ...document } = makeTheme("unused", name);
      return { ...document, ...overrides };
    }

    it("inspects Appearance and describes built-in and custom current documents", async () => {
      seedThemeLibrary([makeTheme("custom-studio", "Studio")]);
      mountWithThemes();
      await waitUntilReady();

      const inspected = await send(request("theme.inspect", {}, "theme-inspect"));
      const builtin = await send(
        request("theme.describe", { themeId: "plvs-dark" }, "theme-describe-builtin")
      );
      const custom = await send(
        request("theme.describe", { themeId: "custom-studio" }, "theme-describe-custom")
      );

      expect(inspected.result).toEqual({
        revision: 0,
        appearance: { mode: "system", selectedThemeId: null, resolvedThemeId: "plvs-dark" },
      });
      expect(builtin.result).toMatchObject({
        revision: 0,
        theme: { id: "plvs-dark", formatVersion: 2, semanticsVersion: 6 },
        kind: "builtin",
        active: true,
        index: null,
      });
      expect(custom.result).toMatchObject({
        theme: {
          id: "custom-studio",
          name: "Studio",
          formatVersion: 2,
          semanticsVersion: 6,
        },
        kind: "custom",
        active: false,
        index: 0,
      });
      expect(builtin.result.theme).not.toHaveProperty("roles");
      const missing = await send(
        request("theme.describe", { themeId: "missing" }, "theme-describe-missing")
      );
      expect(missing.error.data.reason).toBe("themeNotFound");
    });

    it("selects, follows System, creates, updates, renames, duplicates, reorders, and deletes", async () => {
      const flush = vi.fn(async () => {});
      mountWithThemes({ flush });
      await waitUntilReady();
      let revision = 0;

      let response = await send(
        request(
          "theme.select",
          { themeId: "plvs-light", expectedRevision: revision },
          "theme-select"
        )
      );
      revision = response.result.revision;
      expect(response.result.state.appearance).toMatchObject({
        mode: "fixed",
        selectedThemeId: "plvs-light",
      });

      response = await send(
        request("theme.followSystem", { expectedRevision: revision }, "theme-follow")
      );
      revision = response.result.revision;
      expect(response.result.state.appearance.mode).toBe("system");

      response = await send(
        request(
          "theme.create",
          { document: authoring("Created"), expectedRevision: revision },
          "theme-create"
        )
      );
      expect(response.error).toBeUndefined();
      revision = response.result.revision;
      const createdId = response.result.plan.theme.id;
      expect(createdId).toMatch(/^custom-/);
      expect(response.result.state.appearance.selectedThemeId).toBe(createdId);

      response = await send(
        request(
          "theme.update",
          {
            themeId: createdId,
            document: authoring("Updated", {
              core: { ...authoring().core, workspace: "#111111" },
            }),
            expectedRevision: revision,
          },
          "theme-update"
        )
      );
      revision = response.result.revision;
      expect(response.result.plan.theme).toMatchObject({ id: createdId, name: "Updated" });
      expect(response.result.state.appearance.selectedThemeId).toBe(createdId);

      response = await send(
        request(
          "theme.rename",
          { themeId: createdId, name: "Renamed", expectedRevision: revision },
          "theme-rename"
        )
      );
      revision = response.result.revision;
      expect(response.result.plan.theme.name).toBe("Renamed");

      response = await send(
        request(
          "theme.duplicate",
          { themeId: "plvs-dark", name: "Dark Copy", expectedRevision: revision },
          "theme-duplicate"
        )
      );
      revision = response.result.revision;
      const duplicateId = response.result.plan.theme.id;
      expect(response.result.plan.source.kind).toBe("builtin");
      expect(response.result.state.appearance.selectedThemeId).toBe(duplicateId);

      response = await send(
        request(
          "theme.reorder",
          { themeIds: [duplicateId, createdId], expectedRevision: revision },
          "theme-reorder"
        )
      );
      revision = response.result.revision;
      expect(response.result.plan.themeIds).toEqual([duplicateId, createdId]);

      response = await send(
        request(
          "theme.delete",
          { themeId: duplicateId, expectedRevision: revision },
          "theme-delete"
        )
      );
      expect(response.result.plan.fallbackThemeId).toBe("plvs-dark");
      expect(response.result.state.appearance).toMatchObject({
        mode: "fixed",
        selectedThemeId: "plvs-dark",
      });
      expect(response.result.revision).toBe(8);
      expect(flush).toHaveBeenCalledTimes(8);
    });

    it("keeps dry-run and no-op side-effect free and enforces revision and permissions", async () => {
      const flush = vi.fn(async () => {});
      mountWithThemes({ flush });
      await waitUntilReady();

      const preview = await send(
        request(
          "theme.create",
          { document: authoring("Preview"), expectedRevision: 0, dryRun: true },
          "theme-create-preview"
        )
      );
      expect(preview.result).toMatchObject({ dryRun: true, revision: 0, changed: true });
      expect(preview.result.plan).not.toHaveProperty("theme");
      expect(preview.result.state.themes.filter(({ kind }) => kind === "custom")).toEqual([]);

      const noOp = await send(
        request("theme.followSystem", { expectedRevision: 0 }, "theme-follow-noop")
      );
      expect(noOp.result).toMatchObject({ changed: false, revision: 0 });

      const stale = await send(
        request("theme.select", { themeId: "plvs-dark", expectedRevision: 9 }, "theme-select-stale")
      );
      expect(stale.error.data.reason).toBe("revisionConflict");

      const immutable = await send(
        request(
          "theme.update",
          { themeId: "plvs-dark", document: authoring(), expectedRevision: 0 },
          "theme-update-builtin"
        )
      );
      expect(immutable.error.data.reason).toBe("themeNotMutable");

      const invalid = await send(
        request(
          "theme.create",
          { document: { ...authoring(), id: "claimed" }, expectedRevision: 0 },
          "theme-create-invalid"
        )
      );
      expect(invalid.error.data).toMatchObject({
        reason: "invalidTheme",
        details: { issues: [expect.objectContaining({ path: "$.id" })] },
      });
      expect(flush).not.toHaveBeenCalled();
    });

    it("blocks conflicting mutations before draft, stores, preview, ID, or persistence changes", async () => {
      const flush = vi.fn(async () => {});
      const view = mountWithThemes({ flush });
      await waitUntilReady();
      act(() => view.theme.editor.beginCreate("Draft"));
      const beforeDraft = structuredClone(view.theme.editor.draft);
      const beforeSettings = settingsStore.read();
      const beforeThemes = themesStore.read();

      const response = await send(
        request(
          "theme.create",
          { document: authoring("Blocked"), expectedRevision: 0 },
          "theme-create-blocked"
        )
      );
      expect(response.error.data).toMatchObject({
        reason: "editorActive",
        details: { editors: ["theme"] },
      });
      expect(view.theme.editor.draft).toEqual(beforeDraft);
      expect(settingsStore.read()).toEqual(beforeSettings);
      expect(themesStore.read()).toEqual(beforeThemes);
      expect(flush).not.toHaveBeenCalled();

      const reordered = await send(
        request("theme.reorder", { themeIds: [], expectedRevision: 0 }, "theme-reorder-editor")
      );
      expect(reordered.result.changed).toBe(false);
    });

    it("reports committed state and revision when persistence fails", async () => {
      const flush = vi.fn(async () => {
        throw new Error("disk full");
      });
      mountWithThemes({ flush });
      await waitUntilReady();
      const response = await send(
        request(
          "theme.select",
          { themeId: "plvs-light", expectedRevision: 0 },
          "theme-persistence-failure"
        )
      );
      expect(response.error).toMatchObject({
        code: -32030,
        data: {
          reason: "persistenceFailed",
          details: { stateCommitted: true, revision: 1 },
        },
      });
    });
  });

  describe("library transfer", () => {
    const PROFILE_A = { id: "prof-a", name: "EBU R128", referenceLufs: -23, rules: [] };
    const PROFILE_B = { id: "prof-b", name: "ATSC A/85", referenceLufs: -24, rules: [] };

    function themePack(items) {
      return { app: "PLVS", kind: "theme-pack", version: 1, exportedAt: "", items };
    }

    it("lists a library", async () => {
      getAdapter("loudness").append([PROFILE_A, PROFILE_B]);
      mount();
      await waitUntilReady();

      const response = await send(request("loudnessProfile.list", {}, "loudness-list"));

      expect(response.result.profiles).toEqual([
        { id: "prof-a", name: "EBU R128" },
        { id: "prof-b", name: "ATSC A/85" },
      ]);
      expect(response.result.activeId).toBeNull();
    });

    it("reports the active Loudness Profile selection", async () => {
      settingsStore.patch({
        loudnessProfiles: { profiles: [PROFILE_A, PROFILE_B], active: "profile:prof-b" },
      });
      mount();
      await waitUntilReady();

      const response = await send(request("loudnessProfile.list", {}, "loudness-active"));

      expect(response.result.activeId).toBe("prof-b");
    });

    it("lists built-in and custom Themes with current Appearance", async () => {
      seedThemeLibrary([makeTheme("t-1", "Studio")]);
      mount();
      await waitUntilReady();

      const response = await send(request("theme.list", {}, "theme-list"));

      expect(response.result).toMatchObject({
        appearance: { mode: "system", selectedThemeId: null, resolvedThemeId: "plvs-dark" },
        themes: [
          { id: "plvs-dark", name: "Dark", kind: "builtin", colorScheme: "dark" },
          { id: "plvs-light", name: "Light", kind: "builtin", colorScheme: "light" },
          { id: "t-1", name: "Studio", kind: "custom", colorScheme: "dark" },
        ],
      });
    });

    it("exports the whole library", async () => {
      seedThemeLibrary([makeTheme("t-1", "Studio")]);
      mount();
      await waitUntilReady();

      const response = await send(request("theme.export", {}, "theme-export"));

      expect(response.result.pack.kind).toBe("theme-pack");
      expect(response.result.pack.version).toBe(2);
      expect(response.result.pack.items.map((item) => item.id)).toEqual(["t-1"]);
      expect(response.result.pack.items[0].kind).toBe("plvs-theme");
      expect(response.result.pack.dependencies).toEqual([]);
    });

    it("refuses to export an empty custom Theme library", async () => {
      mount();
      await waitUntilReady();

      const response = await send(request("theme.export", {}, "theme-export-empty"));

      expect(response.error).toMatchObject({
        code: -32602,
        data: {
          reason: "themeNotExportable",
          path: "$.params",
          details: { issues: [expect.objectContaining({ code: "emptyItems" })] },
        },
      });
    });

    it("fails an export naming an id that is not in the library", async () => {
      seedThemeLibrary([makeTheme("t-1", "Studio")]);
      mount();
      await waitUntilReady();

      const response = await send(
        request("theme.export", { ids: ["ghost", "gone"] }, "theme-export-missing")
      );

      expect(response.error).toMatchObject({
        code: -32020,
        data: {
          reason: "themeNotFound",
          path: "$.params.ids",
          details: { missingIds: ["ghost", "gone"] },
        },
      });
    });

    it("rejects built-in Theme export separately from a missing custom Theme", async () => {
      mount();
      await waitUntilReady();
      const response = await send(
        request("theme.export", { ids: ["plvs-dark"] }, "theme-export-builtin")
      );
      expect(response.error).toMatchObject({
        code: -32602,
        data: {
          reason: "themeNotExportable",
          path: "$.params.ids",
          details: { themeIds: ["plvs-dark"] },
        },
      });
    });

    it("imports a pack and reports the plan", async () => {
      mount();
      await waitUntilReady();

      const response = await send(
        request(
          "theme.import",
          { pack: themePack([makeTheme("t-1", "Studio")]), dryRun: false },
          "theme-import"
        )
      );

      expect(response.result.changed).toBe(true);
      expect(response.result.plan.items[0].disposition).toBe("added");
      expect(response.result.state.themes).toEqual([{ id: "t-1", name: "Studio" }]);
      expect(readThemeLibrary()).toEqual([{ id: "t-1", name: "Studio" }]);
    });

    it("increments the revision exactly once for one import", async () => {
      // Two things can move the revision for a single import: a bump in the handler and the
      // library signature effect that fires once the write reaches React. The harness subscribes
      // to `themesStore` the way App.jsx does, so this is the case that measured +2.
      mount();
      await waitUntilReady();
      const before = (await send(request("app.capabilities", {}, "rev-before"))).result.revision;

      await send(
        request(
          "theme.import",
          { pack: themePack([makeTheme("t-1", "Studio")]), expectedRevision: before },
          "rev-import"
        )
      );

      const after = (await send(request("app.capabilities", {}, "rev-after"))).result.revision;
      expect(after).toBe(before + 1);
    });

    it("writes nothing on a dry run", async () => {
      const flush = vi.fn(async () => {});
      mount({ flush });
      await waitUntilReady();
      const revision = (await send(request("app.capabilities", {}, "dry-before"))).result.revision;

      const response = await send(
        request(
          "theme.import",
          {
            pack: themePack([makeTheme("t-1", "Studio")]),
            expectedRevision: revision,
            dryRun: true,
          },
          "theme-import-dry"
        )
      );

      expect(response.result).toMatchObject(goldenResult("mutation.libraryImportDryRun"));
      expect(response.result.revision).toBe(revision);
      expect(readThemeLibrary()).toEqual([]);
      expect(flush).not.toHaveBeenCalled();
    });

    it("treats an import of what is already there as a no-op", async () => {
      const theme = makeTheme("t-1", "Studio");
      seedThemeLibrary([theme]);
      const flush = vi.fn(async () => {});
      mount({ flush });
      await waitUntilReady();
      const revision = (await send(request("app.capabilities", {}, "noop-before"))).result.revision;

      const response = await send(
        request("theme.import", { pack: themePack([theme]), expectedRevision: revision }, "noop")
      );

      expect(response.result.changed).toBe(false);
      expect(response.result.plan.items[0].disposition).toBe("skipped");
      expect(response.result.revision).toBe(revision);
      expect(flush).not.toHaveBeenCalled();
    });

    it("imports a Preset pack through the Preset library", async () => {
      // The Preset family settles on a different watcher from the other two -- `usePresets`
      // re-reads `presetsStore` and the Preset signature effect is what bumps -- so it needs its
      // own coverage or an import there would simply hang until the settlement timed out.
      mount({ presetLibraryFromStore: true, presets: { list: [], activeId: null, dirty: false } });
      await waitUntilReady();

      const response = await send(
        request(
          "preset.import",
          {
            pack: {
              app: "PLVS",
              kind: "preset-pack",
              version: 1,
              exportedAt: "",
              items: [{ id: "p-1", name: "Mix", panelOrder: [], panelsById: {} }],
            },
          },
          "preset-import"
        )
      );

      expect(response.result.changed).toBe(true);
      expect(response.result.state.presets).toEqual([{ id: "p-1", name: "Mix" }]);
    });

    it("refuses to export an empty Preset library as Pack V2", async () => {
      mount({ presetLibraryFromStore: true, presets: { list: [], activeId: null, dirty: false } });
      await waitUntilReady();

      const response = await send(request("preset.export", {}, "preset-export-empty"));

      expect(response.error).toMatchObject({
        code: -32602,
        data: {
          reason: "presetNotExportable",
          path: "$.params",
          details: { issues: [expect.objectContaining({ code: "emptyItems" })] },
        },
      });
    });

    it("imports a Loudness Profile pack through the Loudness library", async () => {
      // The Loudness family settles on the `loudnessProfiles` prop, which `LoudnessProfileContext`
      // feeds from `plvs:settings`. Without a test that reproduces that subscription, removing the
      // watcher's `resolveLibrarySettlement` call leaves the suite green and every import in
      // production hanging until the settlement times out.
      mount({ loudnessProfilesFromStore: true });
      await waitUntilReady();
      const before = (await send(request("app.capabilities", {}, "loudness-import-before"))).result
        .revision;

      const response = await send(
        request(
          "loudnessProfile.import",
          {
            pack: {
              app: "PLVS",
              kind: "loudness-pack",
              version: 1,
              exportedAt: "",
              items: [PROFILE_A],
            },
            expectedRevision: before,
          },
          "loudness-import"
        )
      );

      expect(response.error).toBeUndefined();
      expect(response.result.changed).toBe(true);
      expect(response.result.state.profiles).toEqual([{ id: "prof-a", name: "EBU R128" }]);
      expect(response.result.revision).toBe(before + 1);
    });

    it("returns Import Plan collision warnings through Agent Control", async () => {
      settingsStore.patch({
        loudnessProfiles: {
          profiles: [{ ...PROFILE_A, referenceLufs: -16 }],
          active: "off",
        },
      });
      mount({ loudnessProfilesFromStore: true });
      await waitUntilReady();

      const response = await send(
        request(
          "loudnessProfile.import",
          {
            pack: {
              app: "PLVS",
              kind: "loudness-pack",
              version: 1,
              items: [PROFILE_A],
            },
            dryRun: true,
          },
          "loudness-import-collision"
        )
      );

      expect(response.result.warnings).toEqual([
        expect.objectContaining({
          severity: "warning",
          code: "idCollisionCopied",
          path: "$.items[0].id",
        }),
      ]);
      expect(response.result.plan.items[0].disposition).toBe("duplicated");
    });

    it("refuses to export an empty Loudness Profile library as Pack V2", async () => {
      mount({ loudnessProfilesFromStore: true });
      await waitUntilReady();

      const response = await send(request("loudnessProfile.export", {}, "loudness-export-empty"));

      expect(response.error).toMatchObject({
        code: -32602,
        data: {
          reason: "loudnessProfileNotExportable",
          path: "$.params",
          details: { issues: [expect.objectContaining({ code: "emptyItems" })] },
        },
      });
    });

    it("settles a Preset import whose only write is a bundled Loudness Profile", async () => {
      // A shared pack re-imported after the recipient deleted the Profile it carries: the Preset is
      // byte-identical to the local one and is skipped, so `presetsStore` is never written and the
      // Preset watcher never fires. Settling on the requested family would time out here and report
      // a successful import as `commitNotObserved`.
      const preset = {
        id: "p-1",
        name: "Mix",
        panelOrder: [],
        panelsById: {},
        loudnessProfileActive: "profile:prof-a",
      };
      presetsStore.patch({ list: [preset] });
      mount({
        presetLibraryFromStore: true,
        loudnessProfilesFromStore: true,
        presets: { list: [], activeId: null, dirty: false },
      });
      await waitUntilReady();
      const before = (await send(request("app.capabilities", {}, "bundled-before"))).result
        .revision;

      const response = await send(
        request(
          "preset.import",
          {
            pack: {
              app: "PLVS",
              kind: "preset-pack",
              version: 1,
              exportedAt: "",
              items: [preset],
              loudnessProfiles: [PROFILE_A],
            },
            expectedRevision: before,
          },
          "bundled-profile-import"
        )
      );

      expect(response.error).toBeUndefined();
      expect(response.result.changed).toBe(true);
      expect(response.result.plan.items[0].disposition).toBe("skipped");
      expect(response.result.plan.loudnessProfiles[0].disposition).toBe("added");
      expect(response.result.revision).toBe(before + 1);
      expect(getAdapter("loudness").list()).toHaveLength(1);
    });

    it("refuses an import that names a stale revision", async () => {
      const flush = vi.fn(async () => {});
      mount({ flush });
      await waitUntilReady();

      const response = await send(
        request(
          "theme.import",
          { pack: themePack([makeTheme("t-1", "Studio")]), expectedRevision: 7 },
          "stale"
        )
      );

      expect(response.error).toMatchObject({
        code: -32004,
        data: {
          reason: "revisionConflict",
          details: { expectedRevision: 7, currentRevision: 0 },
        },
      });
      expect(readThemeLibrary()).toEqual([]);
      // The settlement-timeout rescue below must not widen into a flush on every failure: a
      // refusal that never wrote anything has nothing to persist.
      expect(flush).not.toHaveBeenCalled();
    });

    it("persists an import whose commit is never observed", async () => {
      // The loss this guards: `commit()` writes the library synchronously, but the handler's own
      // `await flush()` sits after the settlement, so a timeout skipped it and the themes were
      // gone at the next launch while the error claimed the state was committed.
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const flush = vi.fn(async () => {});
        // A static library prop, so the signature effect never fires and the settlement never
        // matches -- exactly the shape of the live failure.
        mount({ flush, customThemes: {} });
        await vi.waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));

        act(() =>
          adapter.handler(
            request(
              "theme.import",
              { pack: themePack([makeTheme("t-1", "Studio")]) },
              "import-unobserved"
            )
          )
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(6000);
        });

        expect(flush).toHaveBeenCalledTimes(1);
        expect(readThemeLibrary()).toEqual([{ id: "t-1", name: "Studio" }]);
        const response = adapter.responses.find(
          ({ requestId }) => requestId === "import-unobserved"
        );
        expect(response?.error).toMatchObject({
          code: -32031,
          data: {
            reason: "commitNotObserved",
            details: { stateCommitted: true, persisted: true },
          },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("reports an unobserved commit that could not be persisted either", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const flush = vi.fn(async () => {
          throw new Error("disk full");
        });
        mount({ flush, customThemes: {} });
        await vi.waitFor(() => expect(adapter.ready).toHaveBeenCalledTimes(1));

        act(() =>
          adapter.handler(
            request(
              "theme.import",
              { pack: themePack([makeTheme("t-1", "Studio")]) },
              "import-unpersisted"
            )
          )
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(6000);
        });

        const response = adapter.responses.find(
          ({ requestId }) => requestId === "import-unpersisted"
        );
        // Still the unobserved commit: reclassifying it as `persistenceFailed` would hide that
        // React never saw the change. Only the durability claim changes.
        expect(response?.error.code).toBe(-32031);
        expect(response?.error.data.reason).toBe("commitNotObserved");
        expect(response?.error.data.details.persisted).toBe(false);
        expect(response?.error.message).toMatch(/disk full/);
        expect(flush).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not dirty the active preset", async () => {
      // Asserted against the store, not the controlled Preset object `app.inspect` reports: the
      // claim is that the import path wrote no `dirty`, and a `presetsStore.patch` from inside it
      // would never reach that object.
      presetsStore.patch({ list: [], activeId: "preset-1", dirty: false });
      mount({ presets: { list: [], activeId: "preset-1", dirty: false } });
      await waitUntilReady();

      await send(
        request("theme.import", { pack: themePack([makeTheme("t-1", "Studio")]) }, "no-dirty")
      );

      expect(presetsStore.read().dirty).toBe(false);
      const inspection = await send(request("app.inspect", {}, "no-dirty-inspect"));
      expect(inspection.result.preset).toEqual({ activeId: "preset-1", dirty: false });
    });

    it("imports while a blocking editor is open", async () => {
      // Not a scene operation: an append-only merge that moves no selection cannot destroy a
      // draft, and the GUI's Import buttons are not disabled by editor state either. The guard
      // throws if the handler touches it, so calling `assertSceneOperationAllowed` fails this.
      mount({
        assertPresetOperationAllowed: (operation) => {
          throw new SceneOperationBlockedError(operation, ["theme"]);
        },
        agentDockContext: { activeEditors: ["theme"] },
      });
      await waitUntilReady();

      const response = await send(
        request("theme.import", { pack: themePack([makeTheme("t-1", "Studio")]) }, "editor-open")
      );

      expect(response.error).toBeUndefined();
      expect(response.result.changed).toBe(true);
    });

    it("rejects a pack of the wrong kind", async () => {
      mount();
      await waitUntilReady();

      const response = await send(
        request(
          "theme.import",
          { pack: { app: "PLVS", kind: "preset-pack", version: 1, items: [] } },
          "wrong-kind"
        )
      );

      expect(response.error.code).toBe(-32602);
      expect(response.error.data.reason).toBe("invalidPack");
      expect(response.error.message).toMatch(/Presets file/);
      expect(readThemeLibrary()).toEqual([]);
    });

    it("returns path-addressed issues for an invalid portable Theme", async () => {
      mount();
      await waitUntilReady();

      const response = await send(
        request(
          "theme.import",
          {
            pack: {
              app: "PLVS",
              kind: "theme-pack",
              version: 2,
              items: [{ id: "t-1", kind: "plvs-theme" }],
              dependencies: [],
            },
          },
          "invalid-portable-theme"
        )
      );

      expect(response.error.data).toMatchObject({
        reason: "invalidPack",
        details: {
          issues: expect.arrayContaining([
            expect.objectContaining({ path: "$.items[0].formatVersion" }),
          ]),
        },
      });
      expect(readThemeLibrary()).toEqual([]);
    });

    it("shows an imported theme in the library the editor renders", async () => {
      // The assertion has to be on rendered state: a store read would pass whether or not the
      // write went through the adapters, and it is `notifyLocal` inside them that makes the
      // theme list re-read at all.
      window.matchMedia = standIn(
        vi.fn((query) => ({
          matches: false,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }))
      );
      mount();
      await waitUntilReady();
      const themes = renderHook(() => useThemeSettings());

      await send(
        request("theme.import", { pack: themePack([makeTheme("t-1", "Studio")]) }, "renders")
      );

      expect(Object.keys(themes.result.current.customThemes)).toContain("t-1");
    });
  });

  describe("Loudness Profile control", () => {
    const PROFILE_A = { id: "prof-a", name: "A", referenceLufs: -23, rules: [] };
    const PROFILE_B = { id: "prof-b", name: "B", referenceLufs: null, rules: [] };
    const DOCUMENT = {
      name: "Broadcast",
      referenceLufs: -24,
      rules: [{ metricId: "truePeak", op: ">", value: -1, severity: "warn" }],
    };

    function seedProfiles(active = "off") {
      settingsStore.patch({ loudnessProfiles: { active, profiles: [PROFILE_A, PROFILE_B] } });
    }

    it("describes a complete normalized Profile", async () => {
      seedProfiles("profile:prof-a");
      mountWithProfiles();
      await waitUntilReady();

      const response = await send(
        request("loudnessProfile.describe", { profileId: "prof-a" }, "profile-describe")
      );
      expect(response.result).toEqual({
        revision: 0,
        profile: PROFILE_A,
        active: true,
        index: 0,
      });
    });

    it("selects a Profile when the stored Preset record is dirty but no Preset is active", async () => {
      // Editing a panel with no active Preset leaves `dirty: true` in the store, which the app
      // renders as not dirty. The selection plan reads the store; the settlement must wait for
      // what the app renders, or it waits for a Preset state that can never appear.
      seedProfiles();
      presetsStore.patch({ list: [], activeId: null, dirty: true });
      const flush = vi.fn(async () => {});
      mountWithProfiles({ flush });
      await waitUntilReady();

      const response = await send(
        request(
          "loudnessProfile.select",
          { profileId: "prof-a", expectedRevision: 0 },
          "profile-select-stale-dirty"
        )
      );

      expect(response.error).toBeUndefined();
      expect(response.result).toMatchObject({ changed: true, revision: 1 });
      expect(settingsStore.read().loudnessProfiles.active).toBe("profile:prof-a");
      expect(flush).toHaveBeenCalledTimes(1);
    }, 8000);

    it("executes select/create/update/rename/reorder/delete with one revision and flush each", async () => {
      seedProfiles();
      presetsStore.patch({
        list: [{ id: "preset-a", loudnessProfileActive: "profile:prof-a" }],
        activeId: "preset-a",
        dirty: false,
      });
      const flush = vi.fn(async () => {});
      mountWithProfiles({ flush });
      await waitUntilReady();

      const selected = await send(
        request(
          "loudnessProfile.select",
          { profileId: "prof-a", expectedRevision: 0 },
          "profile-select"
        )
      );
      expect(selected.result).toMatchObject({
        dryRun: false,
        revision: 1,
        changed: true,
        plan: { from: null, to: "prof-a" },
        state: { activeId: "prof-a" },
      });

      const created = await send(
        request(
          "loudnessProfile.create",
          { document: DOCUMENT, expectedRevision: 1 },
          "profile-create"
        )
      );
      const createdId = created.result.plan.profile.id;
      expect(created.result).toMatchObject({
        revision: 2,
        plan: { document: DOCUMENT, selectCreated: true },
        state: { activeId: createdId },
      });

      const updated = await send(
        request(
          "loudnessProfile.update",
          { profileId: "prof-a", document: DOCUMENT, expectedRevision: 2 },
          "profile-update"
        )
      );
      expect(updated.result).toMatchObject({
        revision: 3,
        plan: { profile: { id: "prof-a", ...DOCUMENT } },
        state: { activeId: createdId },
      });

      const renamed = await send(
        request(
          "loudnessProfile.rename",
          { profileId: "prof-a", name: "  Renamed  ", expectedRevision: 3 },
          "profile-rename"
        )
      );
      expect(renamed.result).toMatchObject({
        revision: 4,
        plan: { profile: { id: "prof-a", name: "Renamed" } },
      });

      const reordered = await send(
        request(
          "loudnessProfile.reorder",
          { profileIds: [createdId, "prof-b", "prof-a"], expectedRevision: 4 },
          "profile-reorder"
        )
      );
      expect(reordered.result).toMatchObject({
        revision: 5,
        plan: { profileIds: [createdId, "prof-b", "prof-a"] },
      });

      const deleted = await send(
        request(
          "loudnessProfile.delete",
          { profileId: "prof-a", expectedRevision: 5 },
          "profile-delete"
        )
      );
      expect(deleted.result).toMatchObject({
        revision: 6,
        plan: {
          deletedProfile: { id: "prof-a", name: "Renamed" },
          selectionFallsBackToOff: false,
          affectedPresetIds: ["preset-a"],
        },
      });
      expect(presetsStore.read().list[0].loudnessProfileActive).toBe("off");
      expect(flush).toHaveBeenCalledTimes(6);
    });

    it("dry-runs and no-ops without allocation, mutation, revision, or persistence", async () => {
      seedProfiles("profile:prof-a");
      const flush = vi.fn(async () => {});
      mountWithProfiles({ flush });
      await waitUntilReady();
      const before = structuredClone(settingsStore.read());

      const dryRun = await send(
        request(
          "loudnessProfile.create",
          { document: DOCUMENT, expectedRevision: 0, dryRun: true },
          "profile-create-dry"
        )
      );
      expect(dryRun.result).toMatchObject({
        dryRun: true,
        revision: 0,
        changed: true,
        plan: { document: DOCUMENT, selectCreated: true },
      });
      expect(dryRun.result.plan).not.toHaveProperty("profile");

      const noOp = await send(
        request(
          "loudnessProfile.select",
          { profileId: "prof-a", expectedRevision: 0 },
          "profile-select-noop"
        )
      );
      expect(noOp.result).toMatchObject({ changed: false, revision: 0 });
      expect(settingsStore.read()).toEqual(before);
      expect(flush).not.toHaveBeenCalled();
    });

    it("dry-runs every mutation through its real planner without changing either store", async () => {
      seedProfiles();
      presetsStore.patch({
        list: [{ id: "preset-a", loudnessProfileActive: "profile:prof-a" }],
        activeId: "preset-a",
        dirty: false,
      });
      const flush = vi.fn(async () => {});
      mountWithProfiles({ flush });
      await waitUntilReady();
      const settingsBefore = structuredClone(settingsStore.read());
      const presetsBefore = structuredClone(presetsStore.read());
      const cases = [
        ["loudnessProfile.select", { profileId: "prof-a" }],
        ["loudnessProfile.create", { document: DOCUMENT }],
        ["loudnessProfile.update", { profileId: "prof-a", document: DOCUMENT }],
        ["loudnessProfile.rename", { profileId: "prof-a", name: "Renamed" }],
        ["loudnessProfile.delete", { profileId: "prof-a" }],
        ["loudnessProfile.reorder", { profileIds: ["prof-b", "prof-a"] }],
      ];

      for (const [method, params] of cases) {
        const response = await send(
          request(
            method,
            { .../** @type {object} */ (params), expectedRevision: 0, dryRun: true },
            `dry-${method}`
          )
        );
        expect(response.result).toMatchObject({
          dryRun: true,
          revision: 0,
          changed: true,
          warnings: [],
          plan: expect.any(Object),
          state: { profiles: expect.any(Array) },
        });
      }
      expect(settingsStore.read()).toEqual(settingsBefore);
      expect(presetsStore.read()).toEqual(presetsBefore);
      expect(flush).not.toHaveBeenCalled();
    });

    it("detects normalized select, update, rename, and reorder no-ops", async () => {
      seedProfiles("profile:prof-a");
      const flush = vi.fn(async () => {});
      mountWithProfiles({ flush });
      await waitUntilReady();
      for (const [method, params] of [
        ["loudnessProfile.select", { profileId: "prof-a" }],
        [
          "loudnessProfile.update",
          {
            profileId: "prof-a",
            document: { name: " A ", referenceLufs: -23, rules: [] },
          },
        ],
        ["loudnessProfile.rename", { profileId: "prof-a", name: " A " }],
        ["loudnessProfile.reorder", { profileIds: ["prof-a", "prof-b"] }],
      ]) {
        const response = await send(
          request(
            method,
            { .../** @type {object} */ (params), expectedRevision: 0 },
            `noop-${method}`
          )
        );
        expect(response.result).toMatchObject({ dryRun: false, changed: false, revision: 0 });
      }
      expect(flush).not.toHaveBeenCalled();
    });

    it("rejects a stale revision before planning every mutation", async () => {
      seedProfiles();
      const settingsBefore = structuredClone(settingsStore.read());
      mountWithProfiles();
      await waitUntilReady();
      for (const [method, params] of [
        ["loudnessProfile.select", { profileId: "prof-a" }],
        ["loudnessProfile.create", { document: DOCUMENT }],
        ["loudnessProfile.update", { profileId: "prof-a", document: DOCUMENT }],
        ["loudnessProfile.rename", { profileId: "prof-a", name: "Renamed" }],
        ["loudnessProfile.delete", { profileId: "prof-a" }],
        ["loudnessProfile.reorder", { profileIds: ["prof-b", "prof-a"] }],
      ]) {
        const response = await send(
          request(
            method,
            { .../** @type {object} */ (params), expectedRevision: 9 },
            `stale-${method}`
          )
        );
        expect(response.error.data.reason).toBe("revisionConflict");
      }
      expect(settingsStore.read()).toEqual(settingsBefore);
    });

    it("maps validation, missing target, permutation, and stale revision failures", async () => {
      seedProfiles();
      mountWithProfiles();
      await waitUntilReady();
      const invalid = await send(
        request(
          "loudnessProfile.create",
          { document: { name: "", referenceLufs: 4, rules: [] }, expectedRevision: 0 },
          "profile-invalid"
        )
      );
      expect(invalid.error.data).toMatchObject({
        reason: "invalidProfile",
        details: { issues: expect.any(Array) },
      });
      const missing = await send(
        request(
          "loudnessProfile.delete",
          { profileId: "missing", expectedRevision: 0 },
          "profile-missing"
        )
      );
      expect(missing.error.data.reason).toBe("loudnessProfileNotFound");
      const permutation = await send(
        request(
          "loudnessProfile.reorder",
          { profileIds: ["prof-a"], expectedRevision: 0 },
          "profile-permutation"
        )
      );
      expect(permutation.error.data.reason).toBe("invalidPermutation");
      const stale = await send(
        request(
          "loudnessProfile.select",
          { profileId: "off", expectedRevision: 9 },
          "profile-stale"
        )
      );
      expect(stale.error.data.reason).toBe("revisionConflict");
    });

    it("refuses blocked mutations before Settings or Presets change while allowing reorder", async () => {
      seedProfiles();
      presetsStore.patch({ list: [], activeId: null, dirty: false });
      const view = mountWithProfiles();
      await waitUntilReady();
      act(() => view.profile.beginEdit("prof-a"));
      const settingsBefore = structuredClone(settingsStore.read());
      const presetsBefore = structuredClone(presetsStore.read());

      for (const [method, params] of [
        ["loudnessProfile.select", { profileId: "prof-a" }],
        ["loudnessProfile.create", { document: DOCUMENT }],
        ["loudnessProfile.update", { profileId: "prof-a", document: DOCUMENT }],
        ["loudnessProfile.rename", { profileId: "prof-a", name: "Name" }],
        ["loudnessProfile.delete", { profileId: "prof-a" }],
      ]) {
        const response = await send(
          request(
            method,
            { .../** @type {object} */ (params), expectedRevision: 0 },
            `blocked-${method}`
          )
        );
        expect(response.error.data).toMatchObject({
          reason: "editorActive",
          details: { editors: ["loudnessProfile"] },
        });
        expect(settingsStore.read()).toEqual(settingsBefore);
        expect(presetsStore.read()).toEqual(presetsBefore);
      }

      const reorder = await send(
        request(
          "loudnessProfile.reorder",
          { profileIds: ["prof-b", "prof-a"], expectedRevision: 0 },
          "blocked-reorder"
        )
      );
      expect(reorder.result.changed).toBe(true);
      expect(view.profile.draft).not.toBe(null);
    });

    it("reports persistence failure after a committed Profile mutation", async () => {
      seedProfiles();
      const flush = vi.fn(async () => {
        throw new Error("disk full");
      });
      mountWithProfiles({ flush });
      await waitUntilReady();

      const response = await send(
        request(
          "loudnessProfile.rename",
          { profileId: "prof-a", name: "Renamed", expectedRevision: 0 },
          "profile-persistence"
        )
      );
      expect(response.error).toMatchObject({
        data: {
          reason: "persistenceFailed",
          details: { stateCommitted: true, revision: 1 },
        },
      });
      expect(settingsStore.read().loudnessProfiles.profiles[0].name).toBe("Renamed");
    });

    it.each([
      ["select", "loudnessProfile.select", { profileId: "prof-a" }],
      ["create", "loudnessProfile.create", { document: DOCUMENT }],
      ["update", "loudnessProfile.update", { profileId: "prof-a", document: DOCUMENT }],
      ["rename", "loudnessProfile.rename", { profileId: "prof-a", name: "Renamed" }],
      ["delete", "loudnessProfile.delete", { profileId: "prof-a" }],
      ["reorder", "loudnessProfile.reorder", { profileIds: ["prof-b", "prof-a"] }],
    ])("reports committed revision when %s persistence fails", async (_name, method, params) => {
      seedProfiles();
      presetsStore.patch({ list: [], activeId: "preset-a", dirty: false });
      const flush = vi.fn(async () => {
        throw new Error("disk full");
      });
      mountWithProfiles({ flush });
      await waitUntilReady();

      const response = await send(
        request(method, { ...params, expectedRevision: 0 }, `flush-${method}`)
      );
      expect(response.error).toMatchObject({
        data: {
          reason: "persistenceFailed",
          details: { stateCommitted: true, revision: 1 },
        },
      });
    });
  });
});

describe("File analysis report", () => {
  const completeSession = {
    id: "file-analysis-1757548800000-k3j9x2",
    path: "C:\\audio\\mix.wav",
    fileName: "mix.wav",
    state: "complete",
    progress: 1,
    probe: {
      path: "C:\\audio\\mix.wav",
      fileName: "mix.wav",
      container: "wav",
      durationMs: 12000,
      selectedTrack: {
        index: 0,
        codec: "pcm_s16le",
        sampleRateHz: 48000,
        channels: 2,
        language: null,
      },
    },
    summary: {
      durationMs: 12000,
      sampleRateHz: 48000,
      channels: 2,
      integratedLufs: -23.1,
      lra: 4.2,
      mMaxLufs: -18,
      stMaxLufs: -20.5,
      truePeakMaxDbtp: -1.2,
      samplePeakMaxLDb: -1.5,
      samplePeakMaxRDb: -1.75,
      samplePeakMaxDb: -1.5,
      maximaLocations: {
        samplePeakMax: { channelIndex: 0, framePosition: 48000, timeSeconds: 1 },
        truePeakMax: null,
        mMaxWindowEnd: { framePosition: 48001, timeSeconds: 48001 / 48000 },
        stMaxWindowEnd: null,
      },
      channelPeaks: [
        {
          channelIndex: 0,
          samplePeakMaxDb: -1.5,
          truePeakMaxDbtp: -1.2,
          samplePeakMaxLocation: { framePosition: 48000, timeSeconds: 1 },
          truePeakMaxLocation: { framePosition: 48000.375, timeSeconds: 48000.375 / 48000 },
        },
        {
          channelIndex: 1,
          samplePeakMaxDb: -1.75,
          truePeakMaxDbtp: -1.4,
          samplePeakMaxLocation: null,
          truePeakMaxLocation: null,
        },
      ],
      dialogueIntegrated: null,
      dialogueLra: 0,
    },
    createdAt: 1757548790000,
    analyzedAt: 1757548800000,
    decodedFrames: 576000,
    analysisSettings: { dialogue: { enabled: false } },
    error: null,
  };
  const reportTransport = (sessions) => ({
    ...transport,
    source: "file",
    files: { activeId: sessions[0]?.id ?? null, analyzingId: null, sessions },
  });

  const broadcast = {
    id: "p1",
    name: "Broadcast",
    referenceLufs: -23,
    rules: [
      { metricId: "integrated", op: ">", value: -22.5, severity: "fail" },
      { metricId: "integrated", op: "<", value: -23.5, severity: "fail" },
    ],
  };
  const profileContext = (draft = null) => ({
    active: "profile:p1",
    document: broadcast,
    draft,
    profiles: [broadcast],
  });

  it("exports selected successful File results in request order using the report profile", async () => {
    const retained = {
      ...completeSession,
      id: "retained",
      runId: 5,
      resultId: "retained:4",
      fileName: "=retained.wav",
      state: "analyzing",
      resultAvailable: true,
    };
    mount({
      agentTransport: reportTransport([completeSession, retained]),
      loudnessProfile: profileContext(),
    });
    await waitUntilReady();

    const result = await send(
      request(
        "transport.file.exportStatistics",
        {
          sessionIds: [retained.id, completeSession.id],
        },
        "file-export-csv"
      )
    );
    expect(result.result.sessionIds).toEqual([retained.id, completeSession.id]);
    const [header, first, second] = result.result.csv.split("\r\n");
    expect(header).toMatch(/^\uFEFFschema_version,/);
    expect(first).toMatch(/^1,retained:4,/);
    expect(first).toContain("'=retained.wav");
    expect(first).toContain("Broadcast");
    expect(second).toContain(completeSession.fileName);
    const failed = await send(
      request(
        "transport.file.exportStatistics",
        {
          sessionIds: [completeSession.id, "missing"],
        },
        "file-export-missing"
      )
    );
    expect(failed.error.data).toMatchObject({ reason: "fileSessionNotFound" });
  });

  it("records the Loudness Profile in force when the report is made", async () => {
    mount({
      agentTransport: reportTransport([completeSession]),
      loudnessProfile: profileContext(),
    });
    await waitUntilReady();

    const response = await send(
      request("transport.file.report", { sessionId: completeSession.id }, "file-report-profile")
    );

    expect(response.result.report.loudnessProfile).toMatchObject({
      mode: "saved",
      id: "p1",
      name: "Broadcast",
      rules: broadcast.rules,
      byMetric: { integrated: "ok" },
      overall: "ok",
      counts: { ok: 1, warn: 0, fail: 0, notEvaluated: 0 },
    });
  });

  it("judges an open editor's draft as preview", async () => {
    mount({
      agentTransport: reportTransport([completeSession]),
      loudnessProfile: profileContext({ editingId: "p1", document: broadcast, dirty: true }),
    });
    await waitUntilReady();

    const response = await send(
      request("transport.file.report", { sessionId: completeSession.id }, "file-report-preview")
    );

    expect(response.result.report.loudnessProfile).toMatchObject({ mode: "preview", id: "p1" });
  });

  it("returns the report as Markdown on request", async () => {
    mount({ agentTransport: reportTransport([completeSession]) });
    await waitUntilReady();

    const response = await send(
      request(
        "transport.file.report",
        { sessionId: completeSession.id, reportFormat: "markdown" },
        "file-report-markdown"
      )
    );

    expect(response.result.sessionId).toBe(completeSession.id);
    expect(response.result.report).toBeUndefined();
    expect(response.result.markdown.startsWith("# PLVS Loudness Report\n")).toBe(true);
    expect(response.result.markdown).toContain("\n**mix.wav**\n");
    expect(response.result.markdown).toContain("\n- Integrated: -23.1 LUFS\n");
    expect(response.result.markdown).toContain(
      "- Ch2: Sample Peak Max -1.8 dBFS · True Peak Max -1.4 dBTP"
    );
  });

  it("returns the GUI export document for a completed session without changing state", async () => {
    const snapshot = reportTransport([completeSession]);
    mount({ agentTransport: snapshot });
    await waitUntilReady();

    const response = await send(
      request("transport.file.report", { sessionId: completeSession.id }, "file-report")
    );

    expect(response.result).toEqual({
      revision: 0,
      sessionId: completeSession.id,
      report: buildFileAnalysisReport(
        { ...completeSession, metadata: completeSession.probe },
        { appVersion: runtime.appVersion, exportedAt: response.result.report.exportedAt }
      ),
    });
    expect(response.result.report).toMatchObject({
      schemaVersion: 3,
      reportType: "fileAnalysis",
      app: { version: runtime.appVersion },
      source: { fileName: "mix.wav", container: "wav" },
      summary: {
        integratedLufs: -23.1,
        samplePeakMaxDb: -1.5,
        channelPeaks: completeSession.summary.channelPeaks,
        maximaLocations: completeSession.summary.maximaLocations,
      },
    });
    const after = await send(request("transport.inspect", {}, "file-report-after"));
    expect(after.result).toEqual({ revision: 0, ...snapshot });
  });

  it("reports an unknown session as fileSessionNotFound", async () => {
    mount({ agentTransport: reportTransport([completeSession]) });
    await waitUntilReady();

    const response = await send(
      request("transport.file.report", { sessionId: "missing" }, "file-report-missing")
    );

    expect(response.error).toMatchObject({
      code: -32080,
      data: { reason: "fileSessionNotFound", details: { sessionId: "missing" } },
    });
  });

  it.each(["probing", "analyzing", "stopped", "error"])(
    "refuses a %s session with fileAnalysisNotComplete",
    async (state) => {
      const session = { ...completeSession, state };
      mount({ agentTransport: reportTransport([session]) });
      await waitUntilReady();

      const response = await send(
        request("transport.file.report", { sessionId: session.id }, `file-report-${state}`)
      );

      expect(response.error).toMatchObject({
        code: -32085,
        data: {
          reason: "fileAnalysisNotComplete",
          details: { sessionId: session.id, state },
        },
      });
      const after = await send(request("transport.inspect", {}, `file-report-${state}-after`));
      expect(after.result.revision).toBe(0);
    }
  );

  it.each(["analyzing", "error"])(
    "reports a retained successful result during %s",
    async (state) => {
      const session = { ...completeSession, state, resultAvailable: true };
      mount({ agentTransport: reportTransport([session]) });
      await waitUntilReady();
      const response = await send(
        request("transport.file.report", { sessionId: session.id }, `file-retained-${state}`)
      );
      expect(response.error).toBeUndefined();
      expect(response.result.report.summary.integratedLufs).toBe(
        completeSession.summary.integratedLufs
      );
    }
  );
});
