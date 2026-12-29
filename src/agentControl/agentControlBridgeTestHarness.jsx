import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cwd } from "node:process";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { WorkspaceProvider, useWorkspaceStore } from "../workspace/WorkspaceContext.jsx";
import { presetsStore, settingsStore, themesStore } from "../persistence/index.js";
import { normalizePresets } from "../hooks/usePresets.js";
import { getAdapter } from "../transfer/libraryAdapters.js";
import { listCustomThemes } from "../theme/customThemesRepo.js";
import { BUILTIN_THEMES_V2 } from "../theme/builtinThemesV2.js";
import { useThemeSettings } from "../hooks/useThemeSettings.js";
import { useCustomThemeSettings } from "../hooks/useCustomThemeSettings.js";
import { BlockingEditorsProvider } from "../hooks/BlockingEditorsContext.jsx";
import { LoudnessProfileProvider, useLoudnessProfile } from "../hooks/LoudnessProfileContext.jsx";
import { useAgentControlBridge } from "./useAgentControlBridge.js";
import { presetWorkspaceView } from "../lib/presetWorkspaceView.js";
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
      setPresetState((current) => ({
        ...current,
        activeId: id,
        dirty: false,
        conflictToken: null,
      }));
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
    renamePanel: store.renamePanel,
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

export {
  DEVICE_INPUT_ID,
  DEVICE_OUTPUT_ID,
  Harness,
  adapter,
  adapterSettles,
  createDeferred,
  defaultView,
  deviceSnapshot,
  dock,
  goldenResult,
  makeTheme,
  mount,
  mountWithProfiles,
  mountWithThemes,
  publicSettings,
  readThemeLibrary,
  request,
  runtime,
  seedThemeLibrary,
  send,
  settingsContext,
  transport,
  visualControl,
  waitUntilReady,
};
