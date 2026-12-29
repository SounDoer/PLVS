import { flushSync } from "react-dom";
import { useLiveHistoryNotice } from "../hooks/useLiveHistoryNotice.js";
import { isTauri } from "../ipc/env.js";
import { liveHistoryWindowSec } from "../math/historyMath.js";
import { measurePlacementGeometry } from "../workspace/panelPlacementGeometry.js";
import { KEYBOARD_SHORTCUT_ACTIONS } from "../data/keyboardShortcutActions.js";
import { useWindowChrome } from "../hooks/WindowChromeContext.jsx";
import { isDockSaveFailure } from "../hooks/useDockMode.js";
import { useAppLifecycle } from "../hooks/AppLifecycleContext.jsx";
import { dockUpdateStatus } from "./dockUpdateStatus.js";
import { useSource } from "../runtime/SourceContext.jsx";
import { normalizePanelPresentation } from "../lib/panelPresentation.js";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useWorkspaceStore } from "../workspace/WorkspaceContext.jsx";
import { useLoudnessProfile } from "../hooks/LoudnessProfileContext.jsx";
import { usePresetLibrary } from "../hooks/PresetsContext.jsx";
import { useMeterDisplayState, useMeterRuntime } from "../runtime/MeterRuntimeContext.jsx";
import { useSourceActions } from "../runtime/SourceActionsContext.jsx";
import { useDisplaySummary, useDisplayChannels } from "../runtime/DisplaySnapshotContext.jsx";
import { useAnalysisSession } from "../runtime/AnalysisSessionContext.jsx";
import {
  useUiNavigationTarget,
  useUiStatusReport,
  useUiSurface,
} from "../uiNavigation/UiNavigationContext.jsx";
import { preparePanelSettingsNavigation } from "../uiNavigation/panelSettingsNavigation.js";
import { LOUDNESS_PROFILE_OFF } from "../lib/loudnessProfileCatalog.js";
import { errorDetails, noticeErrorDetails } from "../lib/errorDetails.js";
import { sourceMixMembers } from "../lib/sourceMixes.js";
import { reportSceneOperationError } from "../lib/sceneOperationNotice.js";
import { useAppSettings } from "../settings/SettingsContext.jsx";
import { useDock } from "./DockContext.jsx";
import { useDockAccessoryBridge } from "./useDockAccessoryBridge.js";
import { useDockEditorNavigation } from "./useDockEditorNavigation.js";
import { DEFAULT_SURFACE_OPACITY } from "../settings/defaults.js";
import { getPeakMeterChannelLabels } from "../math/peakMeterChannelLabels.js";
import { useDockAccessoryVisibility } from "./useDockAccessoryVisibility.js";
import { interfaceScale } from "../preferences/interfaceScale.js";
import {
  buildAppStatusItems,
  inferredChannelLayout,
  statusActionTarget,
  statusDismissTarget,
  statusHelpTarget,
} from "../lib/appStatus.js";
import { troubleshootingUrl } from "../lib/troubleshooting.js";
import {
  DOCS_URL,
  SHARESETS_URL,
  RELEASES_INDEX_URL,
  openExternalUrl,
} from "../ipc/openExternal.js";
import { dialogueVadEngineOption } from "../lib/dialogueVadEngines.js";
import { useDevelopmentEventFixtureAdapter } from "../dev/DevelopmentEventFixturesContext.jsx";
import { developmentStatusItems } from "../dev/developmentStatusFixtureData.js";
import { createUiNavigationError } from "../uiNavigation/uiNavigationModel.js";
import { sourceMixMenuChoices } from "../uiNavigation/useToolbarMenuNavigation.js";
import {
  configurationRestartStatus,
  reloadAfterProfileChange,
  subscribeConfigurationRestart,
} from "../persistence/profile.js";
import { randomUuid } from "../lib/randomUuid.js";

/** The toolbar menu each Dock editor view is, and the header button that opens it. */
const DOCK_MENUS = {
  device: { menu: "sources", button: "sources" },
  "loudness-profile": { menu: "loudness-profile", button: "profile" },
  modules: { menu: "panels", button: "modules" },
  views: { menu: "views", button: "views" },
  presets: { menu: "presets", button: "presets" },
  status: { menu: "status", button: "status" },
};
const HEADER_ANCHOR_WAIT_MS = 1500;

const STATUS_FIXTURE_NAMES = {
  layout: "status.layout",
  summary: "status.summary",
  details: "status.details",
  speakerlayout: "status.speaker-layout",
  capturefailed: "status.capture-failed",
  update: "status.update",
  updateready: "status.update-ready",
  updatefailed: "status.update-failed",
};

/**
 * @typedef {{
 *   visibility: ReturnType<typeof useDockAccessoryVisibility>,
 *   hoveredDockPanelId: string | null,
 *   visualRuntimeRef: import("react").MutableRefObject<any>,
 *   onSettingsError: (value: any) => Promise<void>,
 *   setSettingsGeometry: (value: any) => void,
 *   exportDockLibraryItemRef: import("react").MutableRefObject<any>,
 *   setSettingsTargets: (value: any) => void,
 *   setImportGeometry: (value: any) => void,
 *   setUpdateGeometry: (value: any) => void,
 *   setImportActive: (value: boolean) => void,
 *   statusItems: import("../lib/appStatus.js").AppStatusItem[],
 *   statusOpen: boolean,
 *   runStatusAction: (action: string, topic?: string) => Promise<{url?: string} | undefined>,
 *   dismissStatus: (id: string, key: string) => void,
 *   clearStatusMeasurement: (key: string) => void,
 *   statusClearDisabled: boolean,
 *   normalSourcesOpenerRef: import("react").MutableRefObject<(() => void) | null>,
 *   openDockMenu: (view: string) => Promise<void>,
 *   getAccessoryTargets: () => { id: string, rect: any, surface: string }[],
 * }} DockAccessories
 */
const DockAccessoriesContext = createContext(/** @type {DockAccessories | null} */ (null));

/**
 * The two accessory webviews beside the Dock strip: when each is shown, the state published to
 * them, and what their actions do in the main window.
 *
 * A second owner beside `DockProvider`, not part of it: the accessories list presets and loudness
 * profiles and drive the source, and those owners need the Dock form themselves.
 *
 * Its effects stay in this one component in a fixed order: visibility, navigation registration,
 * then the bridge that publishes to the accessories.
 */
export function DockAccessoriesProvider({ children }) {
  const { updateControls, firmwareControls } = useAppLifecycle();
  const {
    state: workspaceState,
    setActiveTab,
    setAxisViewport,
    confirmPinnedAdd,
    dismissPlacementNotice,
  } = useWorkspaceStore();
  const {
    dialogueVadEngine,
    historyRetentionSec,
    interfaceSize,
    settingsOpen,
    settingsOpenEpoch,
    keyboardShortcuts,
    shortcutCapturing,
    setSettingsOpen,
  } = useAppSettings();
  const { view, applyViewState, setPanelPresentation, setDockSurfaceOpacity } = useWindowChrome();
  const presentation = normalizePanelPresentation(view.panelPresentation, view.focusView);
  const {
    audioOutputs,
    defaultOutputReference,
    audioInputs,
    captureApplications,
    safeAudioDeviceId,
    sourceMixes,
    footerSourceLabel,
    refreshInventory,
    onSelectCaptureDevice,
  } = useSource();
  const { sourceMode, liveAudioDrop, liveInterruption, running } = useMeterRuntime();
  const {
    notice: displayNotice,
    mixCaptureStatus,
    raiseNotice,
    clearNotice,
  } = useMeterDisplayState();
  const historyNotice = useLiveHistoryNotice(
    isTauri(),
    sourceMode === "live" && historyRetentionSec !== 0
  );
  const notice = displayNotice ?? historyNotice;
  const { sourceTransportState, histSourceList, frozenHistorySec } = useDisplaySummary();
  const { loudnessLayoutKnown, autoChannelRoles } = useDisplayChannels();
  const historyTotalSamples = histSourceList?.length ?? 0;
  const {
    channelCount,
    channelLabelRuntime,
    sourceChannels,
    setSourceChannelsExpanded,
    setChannelLayout,
    setChannelLabelToken,
    resetChannelLabels,
    vectorscopePairOptions,
    spectrumChannelOptions,
  } = useAnalysisSession();
  const {
    canClear,
    clearAll,
    clearAudioDropMeasurement,
    onSourceTransportAction,
    dispatchShortcut,
  } = useSourceActions();
  const presets = usePresetLibrary();
  const exportDockLibraryItemRef = useRef(null);
  const loudnessProfile = useLoudnessProfile();
  const {
    docked,
    dockEdge,
    dockHeight,
    dockSuspended,
    reserveSpace,
    toggleReserveSpace,
    aboveFullScreen,
    toggleAboveFullScreen,
    exitDockRestoringAttributes,
    onDockChange,
    resetDockLayout,
    layoutIsDefault,
    layout: dockLayout,
  } = useDock();
  const dockPanels = dockLayout.panels;
  // What Visual Capture may target right now. Written during render and read lazily when a capture
  // request arrives.
  const visualRuntimeRef = useRef(null);
  const [importGeometry, setImportGeometry] = useState(null);
  const [updateGeometry, setUpdateGeometry] = useState(null);
  const [settingsGeometry, setSettingsGeometry] = useState(null);
  const settingsTargetsRef = useRef([]);
  const setSettingsTargets = useCallback((targets) => {
    settingsTargetsRef.current = targets;
  }, []);
  const [importActive, setImportActive] = useState(false);
  const [statusFixture, setStatusFixture] = useState(null);

  const onDockAccessoryError = useCallback(
    async (accessoryError) => {
      if (!docked) return;
      const result = await exitDockRestoringAttributes({ reportError: false });
      if (result.ok) {
        raiseNotice(
          "error",
          "Dock Controls Unavailable",
          noticeErrorDetails(
            "You can continue in the main window. Open Dock again from Views.",
            accessoryError
          ),
          { helpTopic: "dock" }
        );
        return;
      }
      raiseNotice(
        "error",
        "Dock Controls Unavailable",
        `${isDockSaveFailure(result.error) ? "You can continue in the main window. PLVS will use the last saved window mode on restart." : "Try restoring the main window again."}\n${errorDetails("Dock controls", accessoryError)}\n${errorDetails(
          "Window restoration",
          result.error
        )}`,
        { helpTopic: "dock" }
      );
    },
    [docked, exitDockRestoringAttributes, raiseNotice]
  );
  const headerForced = statusFixture
    ? ["capture-failed", "speaker-layout"].includes(statusFixture.phase)
    : notice?.requiresAttention === true;
  const headerHeight = interfaceScale(interfaceSize).heightL;
  const dockAccessoryVisibility = useDockAccessoryVisibility({
    headerHeight,
    preserveOnBlur:
      Boolean(
        updateControls.details || firmwareControls?.state.details || firmwareControls?.state.failure
      ) ||
      importActive ||
      statusFixture?.phase === "speaker-layout",
    active: docked && !dockSuspended,
    edge: dockEdge,
    geometryVersion: dockHeight,
    forceHeaderVisible: headerForced,
    // Snapshot transport is now always available in the strip; no automatic toolbar reveal.
    snapshotActive: false,
    waitForHeaderReady: true,
    onError: onDockAccessoryError,
  });
  const closeDockEditor = dockAccessoryVisibility.closeEditor;
  const editorView = dockAccessoryVisibility.editorView;
  const editorSession = useMemo(
    () => (docked && editorView ? randomUuid() : null),
    [docked, editorView]
  );
  const {
    ready: editorUiReady,
    request: editorUiRequest,
    receive: receiveEditorNavigation,
    showPanelReset,
  } = useDockEditorNavigation(
    editorSession,
    docked && !dockSuspended && dockAccessoryVisibility.editorVisible
  );
  useEffect(() => {
    if (docked && settingsOpen) closeDockEditor();
  }, [docked, settingsOpen, settingsOpenEpoch, closeDockEditor]);
  const preparePanelSettings = useCallback(
    ({ panelId }) =>
      preparePanelSettingsNavigation({
        panelId,
        windowForm: docked ? "dock" : "normal",
        workspace: workspaceState,
        dockPanels,
        setActiveTab,
        openDockEditor: dockAccessoryVisibility.openEditor,
      }),
    [docked, dockAccessoryVisibility.openEditor, dockPanels, setActiveTab, workspaceState]
  );
  useUiNavigationTarget("panelSettings", { prepare: preparePanelSettings });
  const dockPanelSettingsView = dockAccessoryVisibility.editorView?.startsWith("module:")
    ? dockAccessoryVisibility.editorView
    : null;
  const dockPanelSettingsId = dockPanelSettingsView?.slice("module:".length) ?? null;
  const dockPanelSettingsActive = Boolean(
    editorUiReady &&
    dockPanelSettingsId &&
    dockPanels.some((panel) => panel.id === dockPanelSettingsId)
  );
  useUiSurface({
    active: dockPanelSettingsActive,
    kind: "panelSettings",
    origin: "navigable",
    blocking: false,
    dismissible: true,
    supportedActions: ["close"],
    target: { panelId: dockPanelSettingsId, presentation: "dock" },
    onClose: () => dockAccessoryVisibility.closeEditor(dockPanelSettingsView),
  });

  const [hoveredDockPanelId, setHoveredDockPanelId] = useState(null);

  // Toolbar navigation follows the same path as the header buttons. The header reports where its
  // buttons are each time it is shown, so a menu opened from here anchors where a click would.
  const headerAnchorsRef = useRef(/** @type {Record<string, number>} */ ({}));
  const visibilityRef = useRef(dockAccessoryVisibility);
  visibilityRef.current = dockAccessoryVisibility;
  // Named pointer targets the toolbar and editor WebViews report, in their own CSS pixels.
  const accessoryTargetsRef = useRef(
    /** @type {Record<string, { id: string, rect: any }[]>} */ ({})
  );
  const getAccessoryTargets = useCallback(() => {
    const visibility = visibilityRef.current;
    if (!docked || dockSuspended) return [];
    return [
      ...(settingsGeometry?.visible
        ? settingsTargetsRef.current.map((target) => ({
            ...target,
            surface: settingsGeometry?.windowLabel ?? "dock-settings",
          }))
        : []),
      ...(visibility.headerVisible ? (accessoryTargetsRef.current["dock-header"] ?? []) : []).map(
        (target) => ({ ...target, surface: "dock-header" })
      ),
      ...(visibility.editorVisible ? (accessoryTargetsRef.current["dock-editor"] ?? []) : []).map(
        (target) => ({ ...target, surface: "dock-editor" })
      ),
    ];
  }, [docked, dockSuspended, settingsGeometry]);
  const dockToolbarShown = docked && !dockSuspended && dockAccessoryVisibility.headerVisible;
  const openDockMenu = useCallback(
    async (/** @type {string} */ view) => {
      if (!docked || dockSuspended) {
        throw createUiNavigationError("surfaceUnavailable", { kind: "toolbarMenu" });
      }
      if (!visibilityRef.current.headerVisible) visibilityRef.current.toggleToolbar();
      const button = DOCK_MENUS[view].button;
      const deadline = Date.now() + HEADER_ANCHOR_WAIT_MS;
      while (!Number.isFinite(headerAnchorsRef.current[button]) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 16));
      }
      setHoveredDockPanelId(null);
      if (view === "device") void refreshInventory();
      visibilityRef.current.openEditor(view, headerAnchorsRef.current[button]);
    },
    [docked, dockSuspended, refreshInventory]
  );
  const dockMenu =
    docked && dockAccessoryVisibility.editorVisible
      ? DOCK_MENUS[dockAccessoryVisibility.editorView]?.menu
      : undefined;
  const openDockMix = useCallback(
    (mixId = undefined) => {
      if (dockMenu !== "sources" || !sourceMixes?.supported || sourceMixes.draft) return;
      const mix = sourceMixes.list.find(({ id }) => id === mixId);
      if (mixId !== undefined && !mix)
        throw createUiNavigationError("uiActionUnavailable", { choice: `edit:${mixId}` });
      sourceMixes.open(mix);
      closeDockEditor("device");
    },
    [dockMenu, sourceMixes, closeDockEditor]
  );
  const [viewResetSession, setViewResetSession] = useState(null);
  const armedViewResetRef = useRef(null);
  const dockViewResetArmed = editorSession !== null && editorSession === viewResetSession;
  useLayoutEffect(() => {
    armedViewResetRef.current = null;
  }, [editorSession]);
  const setDockViewResetArmed = useCallback(
    (armed) => {
      const session = armed ? editorSession : null;
      armedViewResetRef.current = session;
      setViewResetSession(session);
    },
    [editorSession]
  );
  const canResetDockView =
    presentation.dock.hideAxesAndLabels || view.dockSurfaceOpacity !== DEFAULT_SURFACE_OPACITY;
  const resetDockView = useCallback(async () => {
    if (!editorSession || armedViewResetRef.current !== editorSession) return false;
    setDockViewResetArmed(false);
    return applyViewState(
      {
        panelPresentation: { dock: { hideAxesAndLabels: false } },
        dockSurfaceOpacity: DEFAULT_SURFACE_OPACITY,
      },
      { changed: ["view.panelPresentation.dock.hideAxesAndLabels", "view.dockSurfaceOpacity"] }
    );
  }, [applyViewState, editorSession, setDockViewResetArmed]);
  let dockMenuChoices;
  if (dockMenu === "sources" && sourceMixes?.supported) {
    dockMenuChoices = sourceMixMenuChoices(
      sourceMixes.list,
      safeAudioDeviceId,
      onSelectCaptureDevice,
      () => closeDockEditor("device"),
      openDockMix
    );
  } else if (dockMenu === "panels") {
    dockMenuChoices = [
      {
        id: "reset-layout",
        label: "Reset Layout",
        disabled: layoutIsDefault,
        run: showPanelReset,
      },
    ];
  } else if (dockMenu === "views") {
    dockMenuChoices = dockViewResetArmed
      ? [
          { id: "cancel-reset", label: "Cancel Reset", run: () => setDockViewResetArmed(false) },
          { id: "confirm-reset", label: "Confirm Reset", run: resetDockView },
        ]
      : [
          {
            id: "reset-view-settings",
            label: "Reset View Settings",
            disabled: !canResetDockView,
            run: () => setDockViewResetArmed(true),
          },
        ];
  }
  useUiSurface({
    active: Boolean(dockMenu) && editorUiReady,
    kind: "toolbarMenu",
    origin: "navigable",
    blocking: false,
    dismissible: true,
    supportedActions: ["close"],
    target: { menu: dockMenu, presentation: "dock" },
    onClose: () => dockAccessoryVisibility.closeEditor(dockAccessoryVisibility.editorView),
    choices: dockMenuChoices,
  });
  useUiNavigationTarget("dockToolbar", {
    show: () => {
      if (!docked || dockSuspended) {
        throw createUiNavigationError("surfaceUnavailable", { kind: "dockToolbar" });
      }
      if (!visibilityRef.current.headerVisible) visibilityRef.current.toggleToolbar();
    },
  });
  useUiSurface({
    active: dockToolbarShown,
    kind: "dockToolbar",
    origin: "navigable",
    blocking: false,
    // While an error holds the toolbar open, the arrow cannot hide it either.
    dismissible: !headerForced,
    supportedActions: headerForced ? [] : ["close"],
    target: {},
    onClose: () => visibilityRef.current.toggleToolbar(),
  });
  visualRuntimeRef.current = {
    windowForm: docked ? "dock" : "normal",
    sourceMode,
    availableScreenshotTargets: docked
      ? [
          "main",
          ...(dockAccessoryVisibility.headerVisible ? ["dockHeader"] : []),
          ...(dockAccessoryVisibility.editorVisible ? ["dockEditor"] : []),
          ...(importGeometry?.visible ? ["dockImport"] : []),
          ...(updateGeometry?.visible ? ["dockUpdate"] : []),
          ...(settingsGeometry?.visible ? ["dockSettings"] : []),
        ]
      : ["main", "workspace", "panel"],
    availableAudioSources: sourceMode === "live" ? ["none", "measuredSource"] : ["none"],
    accessoryGeometry: {
      dockImport: importGeometry,
      dockUpdate: updateGeometry,
      dockSettings: settingsGeometry,
      dockHeader: {
        visible: docked && !dockSuspended && dockAccessoryVisibility.headerVisible,
        width: window.innerWidth,
        height: headerHeight,
      },
      dockEditor: {
        visible: docked && !dockSuspended && dockAccessoryVisibility.editorVisible,
        width: dockAccessoryVisibility.editorSize.width,
        height: dockAccessoryVisibility.editorSize.height,
      },
    },
  };
  const openUpdateDetails = updateControls.openDetails;
  const dockUpdate = dockUpdateStatus(updateControls);
  const dockUpdateKey = JSON.stringify(dockUpdate);
  const configurationRestart = useSyncExternalStore(
    subscribeConfigurationRestart,
    configurationRestartStatus
  );
  const statusMix =
    sourceMode === "live" && mixCaptureStatus && mixCaptureStatus.sourceId === safeAudioDeviceId
      ? sourceMixes.list.find(({ id }) => id === safeAudioDeviceId)
      : null;
  const [dismissedStatus, setDismissedStatus] = useState(
    /** @type {Record<string, string>} */ ({})
  );
  const statusKey = JSON.stringify(
    statusFixture
      ? developmentStatusItems(statusFixture.phase, statusFixture.dismissed)
      : buildAppStatusItems({
          notice,
          mixCapture: statusMix
            ? {
                unavailable: running
                  ? sourceMixMembers(statusMix)
                      .filter(({ id }) => mixCaptureStatus.unavailable.includes(id))
                      .map(({ label }) => label)
                  : [],
                total: sourceMixMembers(statusMix).length,
                incomplete: mixCaptureStatus.incomplete,
                episode: mixCaptureStatus.episode,
              }
            : null,
          layoutUnknown: sourceMode === "live" && channelCount > 0 && loudnessLayoutKnown === false,
          layoutInferred:
            sourceMode === "live"
              ? inferredChannelLayout({
                  channelCount,
                  loudnessLayoutKnown,
                  autoChannelRoles,
                  manualRoles: channelLabelRuntime?.channelLabelOverride,
                })
              : null,
          autoChannelRoles,
          audioDrop: sourceMode === "live" ? liveAudioDrop : null,
          interruption: sourceMode === "live" ? liveInterruption : null,
          dismissed: dismissedStatus,
          update: dockUpdate,
          firmware: firmwareControls?.status,
          configurationRestart,
        })
  );
  const placement = !docked && workspaceState.placementNotice;
  const statusItems = useMemo(() => {
    const items = JSON.parse(statusKey);
    if (placement)
      items.unshift({
        id: "panel-placement",
        kind: "warning",
        text: placement.text,
        details: placement.details,
        dismissKey: "placement",
        ...(placement.moduleId && { action: "unpin-add", actionLabel: placement.actionLabel }),
      });
    return items;
  }, [statusKey, placement]);
  const dismissStatus = useCallback(
    (id, key) => {
      if (!key || !statusItems.some((item) => item.id === id && item.dismissKey === key)) return;
      if (id === "panel-placement") return dismissPlacementNotice();
      if (statusFixture) {
        setStatusFixture((current) =>
          current?.fixtureId === statusFixture.fixtureId
            ? { ...current, dismissed: { ...current.dismissed, [id]: key } }
            : current
        );
      } else {
        setDismissedStatus((current) => ({ ...current, [id]: key }));
      }
    },
    [dismissPlacementNotice, statusFixture, statusItems]
  );
  const statusClearDisabled = Boolean(statusFixture) || sourceMode !== "live" || !canClear;
  const clearStatusMeasurement = useCallback(
    (key) => {
      if (
        !statusClearDisabled &&
        key &&
        statusItems.some((item) => item.id === "audio-drop" && item.dismissKey === key)
      ) {
        void clearAudioDropMeasurement(key);
      }
    },
    [clearAudioDropMeasurement, statusClearDisabled, statusItems]
  );
  const { closeEditor } = dockAccessoryVisibility;
  useEffect(() => {
    if (editorView === "status" && !statusItems.length) closeEditor("status");
  }, [closeEditor, editorView, statusItems.length]);
  const normalSourcesOpenerRef = useRef(null);
  useUiStatusReport(statusItems);
  const runStatusAction = useCallback(
    /** @param {string} action @param {string} [topic] */
    async (action, topic) => {
      if (action === "unpin-add" && placement)
        confirmPinnedAdd(placement, measurePlacementGeometry(workspaceState));
      else if (action === "firmware") firmwareControls?.openDetails();
      else if (action === "check-firmware") await firmwareControls?.check();
      else if (action === "update") openUpdateDetails();
      else if (action === "check-update") await updateControls.refreshUpdateCheck();
      else if (action === "settings") setSettingsOpen(true);
      else if (action === "channels" && sourceMode === "live") {
        setSourceChannelsExpanded(true);
        if (docked) await openDockMenu("device");
        else normalSourcesOpenerRef.current?.();
      } else if (
        action === "restart-configuration" &&
        configurationRestartStatus() === "required"
      ) {
        try {
          await reloadAfterProfileChange();
        } catch (error) {
          console.warn("Unable to restart after saving the configuration:", error);
        }
      } else if (action === "help") {
        const url = troubleshootingUrl(topic);
        if (url) {
          await openExternalUrl(url);
          return { url };
        }
      }
    },
    [
      docked,
      openDockMenu,
      openUpdateDetails,
      firmwareControls,
      placement,
      confirmPinnedAdd,
      workspaceState,
      setSettingsOpen,
      setSourceChannelsExpanded,
      sourceMode,
      updateControls,
    ]
  );
  useUiNavigationTarget("statusAction", {
    run: async (target, closeStatus) => {
      const item = statusItems.find(
        (candidate) =>
          statusHelpTarget(candidate) === target ||
          statusActionTarget(candidate) === target ||
          statusDismissTarget(candidate) === target
      );
      if (!item) throw createUiNavigationError("uiActionUnavailable", { target });
      if (target === statusDismissTarget(item)) {
        // ui.action returns an inspection in the same response. Commit before reading it.
        flushSync(() => dismissStatus(item.id, item.dismissKey));
        return {};
      }
      if (target === statusHelpTarget(item)) {
        if (docked) await closeStatus();
        return runStatusAction("help", item.helpTopic);
      }
      if (item.action === "update" && !updateControls.updateInfo?.update) {
        throw createUiNavigationError("uiActionUnavailable", { target });
      }
      if (item.action === "restart-configuration") {
        if (configurationRestartStatus() !== "required") {
          throw createUiNavigationError("uiActionUnavailable", { target });
        }
        return {
          afterResponse: async () => {
            await closeStatus();
            await runStatusAction(item.action);
          },
        };
      }
      await closeStatus();
      await runStatusAction(item.action);
      return { showUpdate: item.action === "update" };
    },
  });
  useUiNavigationTarget("externalHelp", {
    run: async (target) => {
      const urls = {
        "help:docs": DOCS_URL,
        "help:releases": updateControls.updateInfo?.releaseUrl || RELEASES_INDEX_URL,
        "help:sharesets": SHARESETS_URL,
        "help:dialogue-detector": dialogueVadEngineOption(dialogueVadEngine).url,
      };
      if (!Object.hasOwn(urls, target))
        throw createUiNavigationError("uiActionUnavailable", { target });
      const url = urls[target];
      await openExternalUrl(url);
      return { url };
    },
  });
  const statusAdapter = (phase) => ({
    canEstablish: () =>
      !statusFixture &&
      !notice &&
      !dockAccessoryVisibility.editorView &&
      !updateControls.details &&
      !firmwareControls?.state.details &&
      !firmwareControls?.state.failure &&
      !importActive,
    establish: async (fixtureId) => {
      setStatusFixture({ fixtureId, phase });
      if (docked && ["details", "speaker-layout"].includes(phase))
        dockAccessoryVisibility.openEditor("status");
      await new Promise((resolve) => setTimeout(resolve, 500));
    },
    matches: (id) => statusFixture?.fixtureId === id,
    reset: async (id) => {
      if (statusFixture?.fixtureId !== id) return;
      if (docked && dockAccessoryVisibility.editorView === "status")
        dockAccessoryVisibility.closeEditor("status");
      setStatusFixture(null);
      await new Promise((resolve) => setTimeout(resolve, 250));
    },
    surface: { kind: "status", target: { phase } },
  });
  useDevelopmentEventFixtureAdapter("status.layout", statusAdapter("layout"));
  useDevelopmentEventFixtureAdapter("status.summary", statusAdapter("summary"));
  useDevelopmentEventFixtureAdapter("status.details", statusAdapter("details"));
  useDevelopmentEventFixtureAdapter("status.speaker-layout", statusAdapter("speaker-layout"));
  useDevelopmentEventFixtureAdapter("status.capture-failed", statusAdapter("capture-failed"));
  useDevelopmentEventFixtureAdapter("status.update", statusAdapter("update"));
  useDevelopmentEventFixtureAdapter("status.update-ready", statusAdapter("update-ready"));
  useDevelopmentEventFixtureAdapter("status.update-failed", statusAdapter("update-failed"));
  useUiSurface({
    active:
      Boolean(statusFixture) &&
      (!docked ||
        !["details", "speaker-layout"].includes(statusFixture.phase) ||
        dockAccessoryVisibility.editorVisible),
    kind: "status",
    origin: "event",
    developmentFixture: STATUS_FIXTURE_NAMES[statusFixture?.phase.replaceAll("-", "")],
    lifetimeKey: statusFixture?.fixtureId,
    blocking: false,
    dismissible: false,
    supportedActions: [],
    choices: { none: "This fixture reports status. Its actions use named status targets." },
    target: { phase: statusFixture?.phase },
  });
  const activePreset = presets.list.find((preset) => preset.id === presets.activeId);
  const activePresetName = activePreset ? `${activePreset.name}${presets.dirty ? " *" : ""}` : null;
  const loudnessProfileName = loudnessProfile.document
    ? loudnessProfile.document.name || "Untitled"
    : null;
  const dockHeaderState = useMemo(
    () => ({
      interfaceSize,
      keyboard: { bindings: keyboardShortcuts, capturing: shortcutCapturing, canClear },
      visible: dockAccessoryVisibility.headerVisible,
      presentationId: dockAccessoryVisibility.headerPresentationId,
      sourceTransportState,
      footer: {
        sourceLabel: footerSourceLabel,
        loudnessProfileName,
        activePresetName,
      },
      clearDisabled: !canClear,
      notice,
      statusItems,
      update: JSON.parse(dockUpdateKey),
      edge: dockEdge,
      reserveSpace,
      editorView: dockAccessoryVisibility.editorView,
      // Configuration metadata is separate from the toolbar's open/closed presentation.
      activeCleanPreset: presets.activeId != null && !presets.dirty,
      loudnessProfileActive: loudnessProfile.active !== LOUDNESS_PROFILE_OFF,
    }),
    [
      interfaceSize,
      keyboardShortcuts,
      shortcutCapturing,
      footerSourceLabel,
      loudnessProfileName,
      activePresetName,
      dockAccessoryVisibility.editorView,
      dockAccessoryVisibility.headerVisible,
      dockAccessoryVisibility.headerPresentationId,
      dockEdge,
      dockUpdateKey,
      loudnessProfile.active,
      notice,
      statusItems,
      presets.activeId,
      presets.dirty,
      reserveSpace,
      canClear,
      sourceTransportState,
    ]
  );
  const dockEditorState = useMemo(
    () => ({
      interfaceSize,
      keyboard: { bindings: keyboardShortcuts, capturing: shortcutCapturing, canClear },
      view: dockAccessoryVisibility.editorView,
      session: editorSession,
      navigation: editorUiRequest,
      statusItems,
      statusClearDisabled,
      edge: dockEdge,
      reserveSpace,
      aboveFullScreen,
      hideAxesAndLabels: presentation.dock.hideAxesAndLabels,
      dockSurfaceOpacity: view.dockSurfaceOpacity,
      canResetDockView,
      dockViewResetArmed,
      device: {
        audioOutputs,
        defaultOutputReference,
        audioInputs,
        captureApplications,
        safeAudioDeviceId,
        sourceChannels,
        sourceMixes: sourceMixes?.supported
          ? {
              supported: true,
              list: sourceMixes.list,
              versions: Object.fromEntries(
                sourceMixes.list.map((mix) => [mix.id, JSON.stringify(mix)])
              ),
            }
          : null,
      },
      panels: dockLayout.panels,
      panelsById: dockLayout.panelsById,
      panelOrder: dockLayout.panelOrder,
      controlsByPanelId: dockLayout.controlsByPanelId,
      sharedFrequencyViewport: workspaceState.axisViewports.frequency,
      sharedTimeViewport: {
        ...workspaceState.axisViewports.time,
        maxWindowSec: liveHistoryWindowSec(historyRetentionSec, frozenHistorySec),
        totalSamples: historyTotalSamples,
      },
      isDefault: layoutIsDefault,
      vectorscopeOptions: vectorscopePairOptions,
      spectrumOptions: spectrumChannelOptions,
      channelCount,
      channelLabels: getPeakMeterChannelLabels(
        Math.max(2, channelCount),
        channelLabelRuntime?.peakLabelContext
      ),
      vectorscopeSettingsAvailable: true,
      presets: {
        list: presets.list.map(({ id, name }) => ({ id, name })),
        activeId: presets.activeId,
        dirty: presets.dirty,
        conflictToken: presets.conflictToken,
        blocked: presets.blocked,
      },
      // Names only: Dock lists and switches profiles, the rules stay with the main window.
      loudnessProfile: {
        active: loudnessProfile.active,
        profiles: loudnessProfile.profiles.map(({ id, name }) => ({ id, name })),
        draftBlocksLibraryActions: loudnessProfile.draftBlocksLibraryActions,
      },
    }),
    [
      interfaceSize,
      keyboardShortcuts,
      shortcutCapturing,
      canClear,
      statusItems,
      statusClearDisabled,
      reserveSpace,
      aboveFullScreen,
      presentation.dock.hideAxesAndLabels,
      view.dockSurfaceOpacity,
      editorSession,
      editorUiRequest,
      canResetDockView,
      dockViewResetArmed,
      audioOutputs,
      defaultOutputReference,
      audioInputs,
      captureApplications,
      safeAudioDeviceId,
      sourceChannels,
      sourceMixes?.supported,
      sourceMixes?.list,
      dockAccessoryVisibility.editorView,
      dockEdge,
      workspaceState.axisViewports.frequency,
      workspaceState.axisViewports.time,
      frozenHistorySec,
      historyRetentionSec,
      historyTotalSamples,
      dockLayout.controlsByPanelId,
      layoutIsDefault,
      dockLayout.panelOrder,
      dockLayout.panels,
      dockLayout.panelsById,
      channelCount,
      channelLabelRuntime,
      loudnessProfile.active,
      loudnessProfile.draftBlocksLibraryActions,
      loudnessProfile.profiles,
      presets.activeId,
      presets.blocked,
      presets.dirty,
      presets.conflictToken,
      presets.list,
      spectrumChannelOptions,
      vectorscopePairOptions,
    ]
  );
  const onDockAccessoryAction = useCallback(
    ({ surface, type, payload }) => {
      if (
        surface === "dock-editor" &&
        (type === "editor-registry" || type === "editor-ui-result")
      ) {
        receiveEditorNavigation(type, payload);
        return;
      }
      if (type === "ui-targets") {
        accessoryTargetsRef.current[surface] = Array.isArray(payload.targets)
          ? payload.targets.filter(
              (target) =>
                typeof target?.id === "string" && target.rect && typeof target.rect === "object"
            )
          : [];
        return;
      }
      if (type === "header-ready") {
        dockAccessoryVisibility.confirmHeaderReady(payload.presentationId);
        if (payload.anchors && typeof payload.anchors === "object") {
          headerAnchorsRef.current = Object.fromEntries(
            Object.entries(payload.anchors).filter(
              ([button, x]) => typeof button === "string" && Number.isFinite(x)
            )
          );
        }
      } else if (type === "source-primary") onSourceTransportAction(payload.actionKind);
      else if (type === "clear") clearAll();
      else if (
        type === "keyboard-shortcut" &&
        KEYBOARD_SHORTCUT_ACTIONS.some(({ id }) => id === payload.actionId)
      ) {
        dispatchShortcut?.(payload.actionId);
      } else if (type === "open-settings") {
        dockAccessoryVisibility.closeEditor();
        setSettingsOpen(true);
      } else if (
        surface === "dock-editor" &&
        type === "browse-sharesets" &&
        ((dockMenu === "presets" && payload.category === "presets") ||
          (dockMenu === "loudness-profile" && payload.category === "loudness"))
      ) {
        void openExternalUrl(`${SHARESETS_URL}${payload.category}/`);
      } else if (type === "open-update") openUpdateDetails();
      else if (type === "status-action") {
        dockAccessoryVisibility.closeEditor();
        void runStatusAction(payload.action, payload.topic);
      } else if (
        type === "status-dismiss" &&
        surface === "dock-editor" &&
        editorView === "status"
      ) {
        dismissStatus(payload.id, payload.key);
      } else if (type === "status-clear" && surface === "dock-editor" && editorView === "status") {
        clearStatusMeasurement(payload.key);
      } else if (type === "open-editor") {
        setHoveredDockPanelId(null);
        if (payload.view === "device") void refreshInventory();
        dockAccessoryVisibility.openEditor(payload.view, payload.anchorX);
      } else if (type === "close-editor") {
        if (payload.reason === "blur" && importActive) return;
        setHoveredDockPanelId(null);
        dockAccessoryVisibility.closeEditor(payload.view, payload.reason);
      } else if (type === "dismiss-toolbar") {
        setHoveredDockPanelId(null);
        dockAccessoryVisibility.dismiss();
      } else if (type === "resize-editor") dockAccessoryVisibility.resizeEditor(payload);
      else if (type === "set-hide-axes-labels" && typeof payload.value === "boolean") {
        setPanelPresentation({ ...presentation, dock: { hideAxesAndLabels: payload.value } });
      } else if (type === "set-dock-surface-opacity" && Number.isFinite(payload.value)) {
        setDockSurfaceOpacity(payload.value);
      } else if (
        surface === "dock-editor" &&
        dockMenu === "views" &&
        type === "arm-view-reset" &&
        payload.session === editorSession
      ) {
        setDockViewResetArmed(payload.armed === true);
      } else if (
        surface === "dock-editor" &&
        dockMenu === "views" &&
        type === "reset-dock-view" &&
        payload.session === editorSession
      ) {
        void resetDockView().catch((error) =>
          raiseNotice("error", "View Settings Reset Failed", String(error), { helpTopic: "dock" })
        );
      } else if (type === "select-device" && typeof payload.deviceId === "string") {
        void onSelectCaptureDevice(payload.deviceId);
        dockAccessoryVisibility.closeEditor("device");
      } else if (surface === "dock-editor" && type === "open-mix") {
        try {
          openDockMix(payload.mixId);
        } catch {
          raiseNotice("error", "Mix Unavailable", "Reopen Sources to see the current Mixes.");
        }
      } else if (
        surface === "dock-editor" &&
        type === "delete-mix" &&
        dockMenu === "sources" &&
        sourceMixes?.supported
      ) {
        const mix = sourceMixes.list.find(({ id }) => id === payload.mixId);
        if (mix && JSON.stringify(mix) === payload.version) {
          void sourceMixes.remove(mix);
        } else {
          raiseNotice("error", "Mix Unavailable", "Reopen Sources to see the current Mixes.");
        }
      } else if (type === "source-channels" && sourceMode === "live") {
        if (typeof payload.expanded === "boolean") {
          setSourceChannelsExpanded(payload.expanded);
        } else if (
          payload.deviceId === safeAudioDeviceId &&
          payload.channelCount === sourceChannels.channelCount &&
          !sourceChannels.locked
        ) {
          if (typeof payload.layoutId === "string") setChannelLayout(payload.layoutId);
          else if (typeof payload.role === "string")
            setChannelLabelToken(payload.index, payload.role);
          else if (payload.reset === true) resetChannelLabels();
        }
      } else if (type === "set-edge") void onDockChange(payload.edge);
      else if (type === "toggle-reserve-space") {
        clearNotice();
        void toggleReserveSpace().catch((error) =>
          raiseNotice(
            "error",
            isDockSaveFailure(error)
              ? "Reserve Space Not Saved"
              : reserveSpace
                ? "Screen Space Still Reserved"
                : "Screen Space Not Reserved",
            noticeErrorDetails(
              isDockSaveFailure(error)
                ? "The new setting is in effect. PLVS will use the last saved setting on restart."
                : reserveSpace
                  ? "Other windows still leave room for Dock. Try turning off Reserve Space again."
                  : "Dock remains an overlay. Try turning on Reserve Space again.",
              error
            ),
            { helpTopic: "dock" }
          )
        );
      } else if (type === "toggle-above-full-screen") {
        clearNotice();
        void toggleAboveFullScreen().catch((error) =>
          raiseNotice(
            "error",
            isDockSaveFailure(error)
              ? "Above Full Screen Not Saved"
              : "Above Full Screen Change Failed",
            noticeErrorDetails(
              isDockSaveFailure(error)
                ? "The new setting is in effect. PLVS will use the last saved setting on restart."
                : "Check the Above Full Screen switch in Views, then try the change again.",
              error
            ),
            { helpTopic: "dock" }
          )
        );
      } else if (type === "restore-window") {
        setHoveredDockPanelId(null);
        void exitDockRestoringAttributes();
      } else if (type === "toggle-module") dockLayout.toggle(payload.moduleId);
      else if (type === "add-module") {
        dockLayout.addPanel(payload.moduleId);
      } else if (type === "rename-module") {
        dockLayout.renamePanel(payload.panelId, payload.name);
      } else if (type === "remove-module") {
        dockLayout.removePanel(payload.panelId);
      } else if (type === "reorder-module") {
        if (Array.isArray(payload.panelOrder)) dockLayout.setPanelOrder(payload.panelOrder);
        else dockLayout.reorder(payload.from, payload.to);
      } else if (type === "reset-modules") {
        void resetDockLayout();
      } else if (type === "hover-module") {
        setHoveredDockPanelId(typeof payload.panelId === "string" ? payload.panelId : null);
      } else if (type === "open-module-settings") {
        dockAccessoryVisibility.openEditor(`module:${payload.panelId}`);
      } else if (type === "update-frequency-viewport") {
        if (
          ["spectrum", "spectrogram", "stereo-map"].includes(
            dockLayout.panelsById[payload.panelId]?.moduleId
          )
        )
          setAxisViewport("frequency", payload.viewport);
      } else if (type === "update-time-viewport") {
        if (
          dockLayout.panelsById[payload.panelId] &&
          ["loudness", "waveform", "spectrogram"].includes(
            dockLayout.panelsById[payload.panelId].moduleId
          )
        )
          setAxisViewport("time", payload.viewport);
      } else if (type === "update-module-controls") {
        dockLayout.setPanelControls(payload.panelId, payload.controls);
      } else if (type === "reset-module-controls") {
        dockLayout.resetPanelControls(payload.panelId);
      } else if (type === "apply-preset") {
        clearNotice();
        // The dock row greys these out, but the refusal still has to land somewhere: the strip is
        // a separate webview and its buttons can be a render behind this window's guard.
        void presets
          .apply(payload.presetId)
          .catch((error) =>
            reportSceneOperationError(
              raiseNotice,
              error,
              "Preset Apply Failed",
              "Some settings may already be in effect. Check the panel layout, window position and Dock mode before applying the preset again.",
              "preset"
            )
          );
      } else if (type === "save-preset") {
        void presets
          .save(payload.name)
          .catch((error) =>
            reportSceneOperationError(
              raiseNotice,
              error,
              "Preset Save Failed",
              "Check the Presets list before saving the current layout again.",
              "preset"
            )
          );
      } else if (type === "update-preset") {
        void presets
          .update(payload.presetId, payload.confirmation)
          .catch((error) =>
            reportSceneOperationError(
              raiseNotice,
              error,
              "Preset Update Failed",
              "Check the current layout, then select Update Preset again.",
              "preset"
            )
          );
      } else if (type === "rename-preset") presets.rename(payload.presetId, payload.name);
      // Dock's Loudness Profile list is a separate webview with its own settings cache, so it never
      // writes the store itself: the choice lands here, in the provider that owns the state.
      else if (type === "select-loudness-profile") {
        if (typeof payload.selection === "string") loudnessProfile.select(payload.selection);
      } else if (type === "create-loudness-profile" || type === "edit-loudness-profile") {
        if (type === "create-loudness-profile") loudnessProfile.beginCreate();
        else if (typeof payload.profileId === "string")
          loudnessProfile.beginEdit(payload.profileId);
        dockAccessoryVisibility.closeEditor("loudness-profile");
      } else if (type === "delete-loudness-profile") {
        loudnessProfile.removeProfile(payload.profileId);
      } else if (
        surface === "dock-editor" &&
        (type === "export-preset" || type === "export-loudness-profile")
      ) {
        const isPreset = type === "export-preset";
        const id = isPreset ? payload.presetId : payload.profileId;
        if (typeof id !== "string") return;
        closeDockEditor(isPreset ? "presets" : "loudness-profile");
        clearNotice();
        void exportDockLibraryItemRef
          .current?.(isPreset ? "presets" : "loudness", id)
          .then((outcome) => {
            if (outcome === "failed") {
              raiseNotice(
                "error",
                isPreset ? "Preset export failed" : "Loudness Profile export failed",
                undefined,
                {
                  requiresAttention: true,
                }
              );
            }
          });
      } else if (type === "reorder-loudness-profiles") {
        if (Array.isArray(payload.profileIds)) loudnessProfile.reorderProfiles(payload.profileIds);
      } else if (type === "delete-preset") presets.remove(payload.presetId);
      else if (type === "reorder-preset") presets.reorder(payload.presetIds);
    },
    [
      importActive,
      setSettingsOpen,
      setAxisViewport,
      presentation,
      setPanelPresentation,
      setDockSurfaceOpacity,
      setDockViewResetArmed,
      resetDockView,
      editorSession,
      receiveEditorNavigation,
      closeDockEditor,
      refreshInventory,
      onSelectCaptureDevice,
      dockMenu,
      openDockMix,
      sourceMixes,
      sourceMode,
      safeAudioDeviceId,
      sourceChannels,
      setSourceChannelsExpanded,
      setChannelLayout,
      setChannelLabelToken,
      resetChannelLabels,
      clearAll,
      clearNotice,
      dockAccessoryVisibility,
      dockLayout,
      exitDockRestoringAttributes,
      loudnessProfile,
      onDockChange,
      onSourceTransportAction,
      dispatchShortcut,
      presets,
      raiseNotice,
      reserveSpace,
      toggleReserveSpace,
      toggleAboveFullScreen,
      resetDockLayout,
      openUpdateDetails,
      runStatusAction,
      clearStatusMeasurement,
      dismissStatus,
      editorView,
    ]
  );
  useDockAccessoryBridge({
    active: docked,
    headerState: dockHeaderState,
    editorState: dockEditorState,
    onAction: onDockAccessoryAction,
    onFocus: dockAccessoryVisibility.onAccessoryFocus,
  });

  return (
    <DockAccessoriesContext.Provider
      value={{
        visibility: dockAccessoryVisibility,
        hoveredDockPanelId,
        visualRuntimeRef,
        setImportGeometry,
        setUpdateGeometry,
        setSettingsGeometry,
        onSettingsError: onDockAccessoryError,
        setSettingsTargets,
        exportDockLibraryItemRef,
        setImportActive,
        statusItems,
        runStatusAction,
        dismissStatus,
        clearStatusMeasurement,
        statusClearDisabled,
        normalSourcesOpenerRef,
        statusOpen: ["details", "speaker-layout"].includes(statusFixture?.phase),
        openDockMenu,
        getAccessoryTargets,
      }}
    >
      {children}
    </DockAccessoriesContext.Provider>
  );
}

export function useDockAccessories() {
  const accessories = useContext(DockAccessoriesContext);
  if (!accessories) {
    throw new Error("useDockAccessories must be used inside DockAccessoriesProvider");
  }
  return accessories;
}
