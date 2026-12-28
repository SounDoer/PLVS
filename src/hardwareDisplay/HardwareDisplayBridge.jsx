import { displayPeakControls } from "../lib/displayPeakControls.js";
import { displayFileName } from "../lib/fileSummaryPresentation.js";
import { useDisplayLabels } from "../runtime/useDisplayLabels.js";
import { displayTransport } from "../runtime/displayPresentation.js";
import { liveHistoryWindowSec } from "../math/historyMath.js";
import {
  createRowConfigRecovery,
  panelRowBoundary,
  retainDrawableStreams,
} from "./panels/rowEpoch.js";
import { useHardwareReader } from "./connection/useHardwareReader.js";
import { useFileViewInstruments } from "../runtime/useFileViewInstruments.js";
import { fileDisplayView } from "../runtime/displayReaderInputs.js";
import { liveDisplayView } from "../runtime/liveDisplayView.js";
import { subscribePanelHoldClear } from "../lib/panelHoldClear.js";
import { clearDeviceHold } from "./panels/holdClear.js";
import { useEffectEvent, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  getStatsViewport,
  scrollStatsFromDisplay,
  statsViewportVersion,
  subscribeStatsViewport,
} from "../lib/statsViewport.js";
import { useLoudnessProfile } from "../hooks/LoudnessProfileContext.jsx";
import { UI_PREFERENCES } from "../uiPreferences.js";
import { resolveEffectiveChannelControls } from "../analysis/effectiveChannels.js";
import { resolveAxisViewport } from "../workspace/axisViewports.js";
import { MODULE_CATALOG } from "../workspace/moduleCatalog.js";
import { getPanelControls } from "../workspace/panelControlInstances.js";
import { useWorkspaceStore } from "../workspace/WorkspaceContext.jsx";
import { deviceTimeExtent } from "./layout/axisTicks.js";
import {
  DEFAULT_DISPLAY,
  displayChannels,
  displayFromHello,
  displayWithAxes,
} from "./protocol/capabilities.js";
import { buildDeviceLayout, deviceFrameSizes, deviceLayoutSignature } from "./layout/layout.js";
import { isTauri } from "../ipc/env.js";
import {
  ownWorkspaceId,
  rememberDisplayModel,
  rememberDisplayTrial,
  switchToRememberedDisplay,
} from "./hardwareDisplayStore.js";
import { drivesHardwareDisplay, isSupportedDisplayModel } from "./hardwareDisplay.js";
import { useHardwareDisplaySetting } from "./useHardwareDisplay.js";
import { useCoordinatorRole } from "../lib/runtimeRole.js";
import { normalizePanelControls } from "../lib/panelControls.js";
import {
  getHardwareDisplayInfo,
  onHardwareDisplayEvent,
  createHardwareDisplaySender,
  startHardwareDisplay,
  stopHardwareDisplay,
} from "../ipc/hardwareDisplay.js";
import { HIST_SAMPLE_SEC } from "../hooks/useLoudnessHistory.js";
import { nearestTimestampIndex } from "../lib/snapshotResolve.js";
import { getPeakMeterChannelLabels } from "../math/peakMeterChannelLabels.js";
import { useAnalysisSession } from "../runtime/AnalysisSessionContext.jsx";
import { useFileDisplay } from "../runtime/DisplaySnapshotContext.jsx";
import { useMeterRuntime } from "../runtime/MeterRuntimeContext.jsx";
import { useSourceActions } from "../runtime/SourceActionsContext.jsx";
import {
  buildDeviceConfig,
  createHistoryDelivery,
  buildDeviceMeasure,
  buildDeviceState,
  buildDeviceStatsViewport,
  statsScrollTarget,
  buildDeviceHeader,
  planDeviceAction,
} from "./protocol/content.js";
import { buildDeviceSpectrogramRows, createSpectrogramStreams } from "./panels/spectrogram.js";
import { buildDeviceWaveformRows, createWaveformStreams } from "./panels/waveform.js";
import { buildDeviceSpectrum, createSpectrumPeaks } from "./panels/spectrum.js";
import { buildDeviceLevelMeter, levelMeterReadings } from "./panels/levelMeter.js";
import {
  buildDeviceStereoMap,
  buildDeviceStereoMapHold,
  createStereoMapHolds,
  restartStereoMapDelivery,
} from "./panels/stereoMap.js";
import { buildDeviceVectorscopeFrames, createPolarStates } from "./panels/vectorscope.js";
import {
  buildDeviceSpatialScope,
  buildDeviceSpatialScopeScene,
  createSpatialScopeScenes,
} from "./panels/spatialScope.js";
import {
  selectSpatialScopeRoleColors,
  selectSpectrogramCanvasTheme,
  selectStereoMapCanvasColors,
  selectWaveformCanvasColors,
} from "../theme/themeCanvasSelectors.js";
import { useResolvedTheme } from "../theme/useResolvedTheme.js";
import { useWindowChrome } from "../hooks/WindowChromeContext.jsx";
import { useAppSettings } from "../settings/SettingsContext.jsx";
import { normalizePanelPresentation } from "../lib/panelPresentation.js";
import { createThemeColorResolver } from "./protocol/themeColor.js";
import { deviceInterfaceSize, displayWithInterfaceSize } from "./layout/interfaceSize.js";
import {
  deviceSelectionPositions,
  fileDeviceTimeViewport,
  liveDeviceTimeViewport,
  liveTimeChanged,
} from "./panels/historyWindow.js";
import { dashboardDelivery, dashboardRows } from "./protocol/dashboard.js";
import { renderDeviceFileName } from "./protocol/fileNameImage.js";

/** Rounds below 60 Measures a second; the device redraws at about 30 fps anyway. */
const MIN_MEASURE_INTERVAL_MS = 14;
/** Heavy panels' frames (PanelData): about the display's useful redraw rate. */
const MIN_PANEL_DATA_INTERVAL_MS = 33;
const P4_STEREO_MAP_LINK_BYTES_PER_SEC = 300_000;
const P4_STEREO_MAP_LINK_BURST_BYTES = 16_000;
const P4_STEREO_MAP_INTERVAL_MS = 16;
/** How often a still display's readings are repeated. */
const STILL_REPEAT_MS = 1000;
/** Coalesces a divider drag or a burst of setting changes into one Config. */
const CONFIG_DELAY_MS = 250;

const moduleTitle = (moduleId) => MODULE_CATALOG[moduleId]?.title ?? moduleId;

/** A stable number per history object, so replacing it (a retention change) starts a generation. */
const historyIds = new WeakMap();
let nextHistoryId = 1;
function historyId(history) {
  if (!history || typeof history !== "object") return 0;
  if (!historyIds.has(history)) historyIds.set(history, nextHistoryId++);
  return historyIds.get(history);
}

/** Bumps whenever the Theme's CSS variables change; they are written on the root element. */
function useThemeVersion() {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return undefined;
    const observer = new MutationObserver(() => setVersion((v) => v + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);
  return version;
}

function devicePanelControls(now, panelId) {
  return displayPeakControls(
    getPanelControls(now.workspace, panelId),
    now.sourceMode,
    now.snapshotActive
  );
}

function deviceTimeViewport(now, panelId, moduleId) {
  const viewport = resolveAxisViewport(now.workspace, panelId, "time");
  if (now.sourceMode !== "file")
    return liveDeviceTimeViewport(
      moduleId,
      getPanelControls(now.workspace, panelId),
      viewport,
      now.histSourceList,
      now.waveformBlocks,
      now.historyRetentionSec
    );
  return fileDeviceTimeViewport(
    moduleId,
    getPanelControls(now.workspace, panelId),
    viewport,
    now.histSourceList,
    now.waveformBlocks
  );
}

/**
 * Experimental hardware display (PLVS-Hardware). Sends the chosen Workbench view
 * to the display and runs its Header buttons through the same transport functions
 * as the desktop Header. Inert unless the Hardware Display setting is on.
 */
export function HardwareDisplayBridge({
  presets = undefined,
  sourceLabel = null,
  showSummary = false,
} = {}) {
  const { running, sourceMode, liveLifecycle, preparingFileId, fileTaskBusy, liveClearTarget } =
    useMeterRuntime();
  const {
    onSourceTransportAction,
    clearAll,
    canClear,
    measurementResetEpoch: fileResetEpoch,
    fileSession,
    displayDialogueDetection,
    fileImport,
  } = useSourceActions();
  // Only the chosen Workbench can start the link.
  const { hardwareDisplay } = useHardwareDisplaySetting();
  const { displayId, trialId } = hardwareDisplay;
  const isMain = useCoordinatorRole();
  const workspaceId = ownWorkspaceId();
  const linkEnabled = drivesHardwareDisplay(hardwareDisplay, {
    ownWorkspaceId: workspaceId,
    isMain,
  });
  const { document: desktopProfile, profiles } = useLoudnessProfile();
  const analysis = useAnalysisSession();
  const { state: desktopWorkspace } = useWorkspaceStore();
  const { view: chromeView } = useWindowChrome();
  const {
    focusView,
    interfaceSize,
    historyRetentionSec: configuredHistorySec,
    channelLabelOverrides,
  } = useAppSettings();
  const overrides = analysis.channelLayoutLocked ? undefined : channelLabelOverrides;
  const desktop = useMemo(
    () => ({
      workspace: desktopWorkspace,
      profileDocument: desktopProfile,
      autoHideControls: focusView?.autoHideControls === true,
      panelPresentation: normalizePanelPresentation(chromeView?.panelPresentation, focusView),
      historyRetentionSec: configuredHistorySec,
      channelLabelOverrides: overrides,
    }),
    [
      desktopWorkspace,
      desktopProfile,
      chromeView?.panelPresentation,
      focusView,
      configuredHistorySec,
      overrides,
    ]
  );
  const [connection, setConnection] = useState(null);
  const view = useHardwareReader({
    connection,
    setting: hardwareDisplay,
    enabled: linkEnabled,
    desktop,
    presets,
    profiles,
  });
  // Publish the layout, axes, Profile and instruments from one accepted revision.
  // The USB panel builders resolve requested channels against File or Snapshot.
  const followsDesktop = view?.display.followDesktop ?? true;
  const workspace = view?.display.requestedWorkspace ?? desktopWorkspace;
  const profileDocument = view ? view.display.profileDocument : desktopProfile;
  const presentation = view?.display.panelPresentation ?? desktop.panelPresentation;
  const file = useFileDisplay();
  const ready = !!view && (sourceMode === "file" ? !!file : !!view.displayAudio);
  const {
    displayAudio,
    snapshotPlaybackMax,
    selectedSnapshotTimeMs,
    frozenHistorySec,
    histSourceList,
    channelCount: topologyChannelCount,
    targetTimestampMs,
    visualTimestampMs,
    waveformBlocks,
    visualWaveformHist,
    snapshotSpectrumByKey,
    resolveSpectrumSnapshotForKey,
    resolveVectorscopeSnapshotForKey,
    resolveStereoMapSnapshotForKey,
    peakLabelContext,
    spectrumChannelOptions,
    selectedOffset,
    measurementResetEpoch,
    intake,
    getElapsedMs,
  } = sourceMode === "file"
    ? fileDisplayView(file, analysis, fileResetEpoch)
    : liveDisplayView(view, overrides);
  const fileView = useFileViewInstruments(file, view?.display, analysis);
  const instruments = sourceMode === "file" ? fileView : view?.instruments;
  const themeVersion = useThemeVersion();
  // The Stereo Map's canvas colours, resolved as its panel resolves them.
  const stereoMapThemeColors = useResolvedTheme(selectStereoMapCanvasColors);
  const waveformThemeColors = useResolvedTheme(selectWaveformCanvasColors);
  // The Spectrogram's intensity palette, as its panel resolves it.
  const spectrogramTheme = useResolvedTheme(selectSpectrogramCanvasTheme);
  // Spatial Scope's Theme roles without a CSS variable, as its panel reads them.
  const spatialScopeRoleColors = useResolvedTheme(selectSpatialScopeRoleColors);

  // What the display reported of itself: its limits, geometry and what each module draws; and that
  // as it draws now, with the Workbench's Hide Axes & Labels (set with every Config).
  const helloDisplayRef = useRef(DEFAULT_DISPLAY);
  const displayRef = useRef(DEFAULT_DISPLAY);
  const enabledRef = useRef(false);
  const connectedRef = useRef(false);
  /** The USB serial number of the display connected, null while none is. */
  const connectedDisplayRef = useRef(/** @type {string | null} */ (null));
  const activeConnectionRef = useRef(null);
  const senderRef = useRef(null);
  const dashboardRef = useRef(null);
  const fileNameImageRef = useRef({ maxWidth: 0, name: null, fontPx: 0, id: 0, image: null });
  const receiveLinkEventRef = useRef(null);
  const listenerReady = useRef(null);
  const linkEventRevisionRef = useRef(0);
  const configRevisionRef = useRef(0);
  const rowRecoveryRef = useRef(createRowConfigRecovery());
  /** The layout in the Config last sent (`deviceLayoutSignature`). */
  const sentLayoutRef = useRef(/** @type {string | null} */ (null));
  const lastMeasureAtRef = useRef(0);
  const generationRef = useRef({ key: null, value: 1 });
  // Loudness history sent so far: of which generation, up to which row.
  const historySentRef = useRef(createHistoryDelivery());
  // Panels in the layout last sent, and when heavy panels last sent a frame.
  const layoutPanelsRef = useRef([]);
  /** @type {import("react").MutableRefObject<Map<number, { key: string, polarLayout: number }>>} */
  const vectorscopeLayoutsRef = useRef(new Map());
  const statsTouchRef = useRef(new Map());
  const statsRostersRef = useRef(new Map());
  /** @type {import("react").MutableRefObject<Map<number, number | undefined>>} Each history panel's time axis, in display pixels. */
  const timeExtentsRef = useRef(new Map());
  /** @type {import("react").MutableRefObject<Map<number, string>>} What each history panel's image on the display depends on. */
  const layoutKeysRef = useRef(new Map());
  /** @type {import("react").MutableRefObject<ReturnType<typeof setTimeout> | null>} */
  const panelDataTimerRef = useRef(null);
  const lastPanelDataAtRef = useRef(0);
  const lastStereoMapAtRef = useRef(0);
  const fastP4LinkRef = useRef(false);
  const spectrumPeaksRef = useRef(createSpectrumPeaks());
  // Spectrogram streams: recreated on every connection, so a fresh display gets a full backfill.
  const spectrogramStreamsRef = useRef(createSpectrogramStreams());
  const waveformStreamsRef = useRef(createWaveformStreams());
  const stereoMapHoldsRef = useRef(createStereoMapHolds());
  const spatialScopeScenesRef = useRef(createSpatialScopeScenes());
  const lastLevelMetersAtRef = useRef(0);
  /** @type {import("react").MutableRefObject<ReturnType<typeof setTimeout> | null>} */
  const levelMeterTimerRef = useRef(null);
  const polarStatesRef = useRef(null);
  if (polarStatesRef.current === null) polarStatesRef.current = createPolarStates();

  // A new generation whenever earlier readings stop being valid: Clear, a source change (decision
  // 6), or a new history object. The device drops Measures and History of any other, and forgets
  // its history. Entering, moving and leaving a Snapshot keep it: the frozen history holds the rows
  // the display already has, and every reading is simply replaced by the Snapshot's.
  const snapshotActive = selectedOffset >= 0;
  const liveHistoryIdRef = useRef(0);
  if (!snapshotActive || liveHistoryIdRef.current === 0) {
    liveHistoryIdRef.current = historyId(histSourceList);
  }
  const generationKey = `${measurementResetEpoch}|${sourceMode}|${liveHistoryIdRef.current}`;
  if (generationRef.current.key !== generationKey) {
    generationRef.current = {
      key: generationKey,
      value: generationRef.current.key === null ? 1 : generationRef.current.value + 1,
    };
  }
  const generation = generationRef.current.value;

  const channelCount = topologyChannelCount || displayAudio?.peakDb?.length;
  const channelLabels = getPeakMeterChannelLabels(channelCount || 2, peakLabelContext || {});

  // The Snapshot surface's colours; a File result keeps the live ones (AppShell's `data-history`).
  const historyColors = snapshotActive && sourceMode !== "file";
  // Where the Snapshot stands, in meter-history rows before the newest, as the panels place their
  // selection line (usePanelHistoryData).
  const selectedRow =
    snapshotActive && Number.isFinite(targetTimestampMs)
      ? nearestTimestampIndex(histSourceList, targetTimestampMs)
      : -1;
  const selectedHistSteps = !snapshotActive
    ? null
    : selectedRow >= 0
      ? histSourceList.length - 1 - selectedRow
      : Math.max(0, Math.round(selectedOffset / HIST_SAMPLE_SEC));

  const historyRetentionSec = liveHistoryWindowSec(configuredHistorySec, frozenHistorySec);
  const axes = !presentation.workspace.hideAxesAndLabels;
  const headerPositionMs = snapshotActive && sourceMode === "file" ? targetTimestampMs : null;
  const importing = fileImport.importBusy;
  const labels = useDisplayLabels(view?.display, presets, sourceLabel, showSummary);
  const sentDashboardKey = useRef(null);
  const dashboardKey = useMemo(() => JSON.stringify(labels), [labels]);
  const fileName = sourceMode === "file" ? displayFileName(fileSession) : null;
  const header = useMemo(
    () =>
      buildDeviceHeader({
        sourceMode,
        liveLifecycle,
        canClear,
        fileSession,
        preparingFileId,
        importing,
        positionMs: headerPositionMs,
      }),
    [sourceMode, liveLifecycle, canClear, fileSession, preparingFileId, importing, headerPositionMs]
  );
  const headerKey = useMemo(() => JSON.stringify(header), [header]);

  // Latest values for the event listener, which outlives renders.
  const latest = useRef(null);
  latest.current = {
    followsDesktop,
    axes,
    interfaceSize,
    generation,
    displayAudio,
    displayDialogueDetection,
    snapshotPlaybackMax,
    connection,
    ready,
    intake,
    instruments,
    histSourceList,
    // What the panels resolve their channels against (useEffectiveChannelControls).
    stereoMapThemeColors,
    spatialScopeRoleColors,
    waveformThemeColors: historyColors
      ? {
          ...waveformThemeColors,
          frequencyLow: waveformThemeColors?.frequencyLowHistory,
          frequencyMid: waveformThemeColors?.frequencyMidHistory,
          frequencyHigh: waveformThemeColors?.frequencyHighHistory,
          frequencyNeutral: waveformThemeColors?.frequencyNeutralHistory,
        }
      : waveformThemeColors,
    spectrogramPaletteStops:
      (historyColors
        ? spectrogramTheme?.intensityStopsHistory
        : spectrogramTheme?.intensityStops) ?? null,
    spectrogramInks: {
      lines: historyColors ? spectrogramTheme?.inkHistory : spectrogramTheme?.ink,
      surface: historyColors ? spectrogramTheme?.surfaceInkHistory : spectrogramTheme?.surfaceInk,
      grid: spectrogramTheme?.grid,
      axisLabel: spectrogramTheme?.axisLabel,
    },
    selectionColors: {
      spectrogram: spectrogramTheme?.selection ?? null,
      waveform: waveformThemeColors?.selection ?? null,
    },
    historyColors,
    selectedHistSteps,
    targetTimestampMs,
    waveformBlocks,
    historyRetentionSec,
    visualWaveformHist,
    // Frequency Bands use the same visual checkpoint as the panel.
    visualTimestampMs: visualTimestampMs ?? targetTimestampMs,
    // Set while a Snapshot is shown: the retained rows the panels draw.
    snapshotSpectrumByKey,
    resolveSpectrumSnapshot: snapshotActive ? resolveSpectrumSnapshotForKey : null,
    resolveVectorscopeSnapshot: snapshotActive ? resolveVectorscopeSnapshotForKey : null,
    resolveStereoMapSnapshot: snapshotActive ? resolveStereoMapSnapshotForKey : null,
    channelTopology: {
      channelCount: topologyChannelCount,
      spectrumChannelOptions,
      peakLabelContext,
    },
    profileDocument,
    channelLabels,
    workspace,
    running,
    sourceMode,
    liveLifecycle,
    snapshotActive,
    canClear,
    header,
    labels,
    dashboardKey,
    transport: () =>
      displayTransport(
        {
          sourceMode,
          liveLifecycle,
          canClear,
          selectedOffset,
          selectedSnapshotTimeMs,
          targetTimestampMs,
          elapsedMs: getElapsedMs(),
          readState: view?.snapshot?.readState,
          fileSession,
          preparingFileId,
          importing,
          fileTaskBusy,
        },
        true
      ),
    fileName,
    onSourceTransportAction,
    liveClearTarget,
    clearAll,
  };

  // Content is built only while a display is connected: with the link off (the normal case)
  // the bridge does no work per frame.
  const connected = () =>
    enabledRef.current &&
    connectedRef.current &&
    latest.current.connection?.sender === senderRef.current;
  const live = () => connected() && latest.current.ready;
  const send = (message) => {
    const sender = senderRef.current;
    if (message.type === "panelRows")
      rowRecoveryRef.current.sent(message, configRevisionRef.current);
    void sender?.(message).catch(() => {
      if (sender !== senderRef.current || !live()) return;
      if (message.polarEpoch != null) {
        polarStatesRef.current.reject(message.panel, message.polarEpoch);
      }
      if (message.type !== "panelRows") return;
      // Producers advance their cursors while building a row. Rebuild the
      // affected window on the next update after an IPC failure.
      spectrogramStreamsRef.current.restart(message.panel);
      waveformStreamsRef.current.restart(message.panel);
    });
  };

  const sendStatsViewports = () => {
    if (!live() || !latest.current.followsDesktop) return;
    for (const { id, panelId, moduleId } of layoutPanelsRef.current) {
      if (moduleId !== "stats") continue;
      const message = buildDeviceStatsViewport({
        generation: latest.current.generation,
        revision: configRevisionRef.current,
        panel: id,
        metrics: statsRostersRef.current.get(id) ?? [],
        viewport: getStatsViewport(panelId),
        statsTouch: statsTouchRef.current.get(id) ?? 0,
      });
      if (message) send(message);
    }
  };

  // Proportions are computed in the current window's pixel space, where pinned panels live.
  const resolveLayout = (now) => {
    const remPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    return buildDeviceLayout({
      state: now.workspace,
      width: window.innerWidth,
      height: window.innerHeight,
      dividerPx: UI_PREFERENCES.spaceRem[1] * remPx,
      limits: displayRef.current.limits,
      modulePanels: displayRef.current.modulePanels,
      moduleTitle,
    });
  };

  // Keep row producers on the exact viewport announced in Config, even during a control debounce.
  const configuredTimes = useRef(new Map());
  // During the layout debounce, encode new samples with the controls the
  // receiver still has. Only sendConfig advances both to the new settings.
  const rowWorkspace = useRef(workspace);
  const rowChannels = useRef(channelLabels.length);
  const buildRows = ({ id, panelId, moduleId }, now) => {
    if (now.channelLabels.length !== rowChannels.current) return [];
    if (moduleId === "spectrogram") {
      return buildDeviceSpectrogramRows({
        generation: now.generation,
        panel: id,
        effectivePanelControls: resolveEffectiveChannelControls(
          "spectrogram",
          getPanelControls(rowWorkspace.current, panelId),
          now.channelTopology
        ).controls,
        timeViewport: configuredTimes.current.get(panelId)?.time,
        frequencyViewport: resolveAxisViewport(rowWorkspace.current, panelId, "frequency"),
        // The panel's 40 ms rows, as the panel reads them (getSpectrogramSnapsForKey).
        getHistory: (key) =>
          now.snapshotActive
            ? now.snapshotSpectrumByKey?.[key]
            : now.intake?.getSpectrogramSnapsForKey?.(key),
        // The meter history whose rows end the window when scrolled back.
        masterHistory: now.histSourceList,
        paletteStops: now.spectrogramPaletteStops,
        streams: spectrogramStreamsRef.current,
        layoutKey: layoutKeysRef.current.get(id),
        timeExtent: timeExtentsRef.current.get(id),
      });
    }
    if (moduleId === "waveform") {
      // Use the same capture-time envelope as the desktop. File analysis supplies checkpoints.
      return buildDeviceWaveformRows({
        generation: now.generation,
        panel: id,
        panelControls: getPanelControls(rowWorkspace.current, panelId),
        timeViewport: configuredTimes.current.get(panelId)?.time,
        history: now.histSourceList,
        waveformBlocks: now.waveformBlocks,
        channelCount: now.channelLabels.length,
        maxChannels: displayChannels(displayRef.current, "waveform"),
        // The 40 ms history behind Frequency Color and Centroid, as the panel reads it.
        visualHistory: now.visualWaveformHist,
        themeColors: now.waveformThemeColors,
        streams: waveformStreamsRef.current,
        layoutKey: layoutKeysRef.current.get(id),
        timeExtent: timeExtentsRef.current.get(id),
      });
    }
    return [];
  };

  const sendConfig = (reconnecting = false) => {
    if (!live()) return;
    const now = latest.current;
    configRevisionRef.current += 1;
    statsTouchRef.current.clear();
    const sizes = deviceInterfaceSize(now.interfaceSize, helloDisplayRef.current);
    const rowsSpec = dashboardRows(now.interfaceSize, now.sourceMode === "file", now.labels);
    displayRef.current = displayWithAxes(
      displayWithInterfaceSize(helloDisplayRef.current, now.interfaceSize, rowsSpec),
      now.axes
    );
    const layout = resolveLayout(now);
    sentLayoutRef.current = deviceLayoutSignature(layout);
    // The panels that take content: not those the display cannot draw.
    layoutPanelsRef.current =
      "error" in layout ? [] : layout.panels.filter((panel) => !panel.message);
    const frameSizes =
      "error" in layout ? new Map() : deviceFrameSizes(layout.layout, displayRef.current);
    configuredTimes.current.clear();
    const config = buildDeviceConfig({
      revision: configRevisionRef.current,
      resolveColor: createThemeColorResolver(),
      channelLabels: now.channelLabels,
      channelTopology: now.channelTopology,
      layout,
      getControls: (panelId) => devicePanelControls(now, panelId),
      getTimeViewport: (panelId, moduleId) => {
        const time = deviceTimeViewport(now, panelId, moduleId);
        configuredTimes.current.set(panelId, {
          moduleId,
          time,
          requested: resolveAxisViewport(now.workspace, panelId, "time"),
        });
        return time;
      },
      getFrequencyViewport: (panelId) => resolveAxisViewport(now.workspace, panelId, "frequency"),
      profileDocument: now.profileDocument,
      spectrogramInks: now.spectrogramInks,
      frameSizes,
      display: displayRef.current,
      // Stereo Map's grid colour is a canvas role with no CSS variable.
      stereoMapGridColor: now.stereoMapThemeColors?.grid ?? null,
      stereoMapHoldColor: now.stereoMapThemeColors?.primary ?? null,
      waveformCentroidColor: now.waveformThemeColors?.centroid ?? null,
      spatialScopeRoleColors: now.spatialScopeRoleColors,
      snapshot: now.snapshotActive,
      historyColors: now.historyColors,
      selectionColors: now.selectionColors,
      axes: now.axes,
      interfaceSizes: displayRef.current.followsInterfaceSize ? sizes : null,
    });
    const previousVectorscopes = vectorscopeLayoutsRef.current;
    const vectorscopes = new Map();
    /** @type {[number, number][]} */
    const polarLayouts = [];
    let vectorscopeChanged = false;
    for (const { id, module, controls } of config.panels) {
      if (module !== "vectorscope" || !controls.mode) continue;
      const panelId = layoutPanelsRef.current.find((panel) => panel.id === id)?.panelId;
      const key = `${panelId}:${controls.mode}`;
      const previous = previousVectorscopes.get(id);
      if (previous?.key !== key || (reconnecting && controls.mode === "polarSample")) {
        polarStatesRef.current.drop(id);
        vectorscopeChanged = true;
      }
      const polarLayout =
        !reconnecting && previous?.key === key ? previous.polarLayout : config.revision;
      vectorscopes.set(id, { key, polarLayout });
      if (controls.mode === "polarSample") polarLayouts.push([id, polarLayout]);
    }
    vectorscopeLayoutsRef.current = vectorscopes;
    layoutKeysRef.current = new Map(
      config.panels.map(({ id, controls }) => {
        const size = frameSizes.get(id);
        const panelId = layoutPanelsRef.current.find((panel) => panel.id === id)?.panelId;
        // The display keeps a Spectrogram's image or 3D rows, and Waveform buckets, across Configs
        // that leave these as they are.
        return /** @type {[number, string]} */ ([
          id,
          [
            panelId,
            size?.width,
            size?.height,
            controls.orientation,
            controls.mode,
            displayRef.current.followsInterfaceSize ? now.interfaceSize : null,
          ].join(","),
        ]);
      })
    );
    retainDrawableStreams(
      layoutPanelsRef.current,
      spectrogramStreamsRef.current,
      waveformStreamsRef.current
    );
    statsRostersRef.current = new Map(
      config.panels
        .filter(({ module }) => module === "stats")
        .map(({ id, controls }) => [id, controls.metrics])
    );
    timeExtentsRef.current = new Map(
      config.panels.map(
        ({ id, module, controls }) =>
          /** @type {[number, number | undefined]} */ ([
            id,
            deviceTimeExtent(module, controls, frameSizes.get(id), displayRef.current),
          ])
      )
    );
    // Resolve the actual encoding and viewport before retaining epochs. A
    // format change can replace a stream without changing the slot or module.
    rowWorkspace.current = now.workspace;
    rowChannels.current = now.channelLabels.length;
    const rows = layoutPanelsRef.current.flatMap((panel) => buildRows(panel, now));
    const rowBoundary = panelRowBoundary(spectrogramStreamsRef.current, waveformStreamsRef.current);
    sentDashboardKey.current = now.dashboardKey;
    const dashboard = dashboardRef.current.config(
      config.revision,
      displayRef.current,
      now.interfaceSize,
      rowsSpec,
      now.labels
    );
    send({ ...config, ...dashboard, polarLayouts, rowBoundary });
    const { fontPx } = fileNameImageRef.current;
    if (
      reconnecting ||
      now.snapshotActive ||
      (displayRef.current.followsInterfaceSize && now.fileName && fontPx && fontPx !== sizes[2])
    ) {
      sendState();
    }
    sendStatsViewports();
    for (const message of rows) send(message);
    // A control may have changed a readout or marker with nothing playing to send it.
    updateLevelMeters({ immediately: true });
    if (reconnecting || now.snapshotActive || !now.running || vectorscopeChanged)
      sendPanelData({ immediately: true, rowsSent: true });
  };

  const sendState = ({ resendFileNameImage = false } = {}) => {
    if (!live()) return;
    const now = latest.current;
    const transport = now.transport();
    const imageState = fileNameImageRef.current;
    let header = now.header;
    if (displayRef.current.dashboard) {
      header = {
        ...header,
        name: "",
        status: transport.state.statusLabel,
        value: "",
        busy: transport.busy,
        canClear: transport.canClear,
      };
    } else if (imageState.maxWidth && now.fileName) {
      const fontPx = displayRef.current.followsInterfaceSize
        ? deviceInterfaceSize(now.interfaceSize, displayRef.current)[2]
        : 16;
      if (imageState.name !== now.fileName || imageState.fontPx !== fontPx) {
        imageState.name = now.fileName;
        imageState.fontPx = fontPx;
        const image = renderDeviceFileName(now.fileName, imageState.maxWidth, fontPx);
        imageState.image = image;
        if (image) {
          imageState.id = (imageState.id % 0xffffffff) + 1;
          header = { ...header, nameImageId: imageState.id, nameImage: image };
        }
      } else if (imageState.image) {
        header = {
          ...header,
          nameImageId: imageState.id,
          ...(resendFileNameImage && { nameImage: imageState.image }),
        };
      }
    } else {
      imageState.name = null;
      imageState.image = null;
    }
    send(
      buildDeviceState({
        generation: now.generation,
        running: now.running,
        elapsedMs: transport.elapsedMs,
        snapshotMs: transport.snapshotMs,
        pendingSnapshot:
          !!displayRef.current.dashboard && now.snapshotActive && transport.snapshotMs == null,
        selectionPositions: deviceSelectionPositions(
          now,
          layoutPanelsRef.current,
          configuredTimes.current,
          configRevisionRef.current
        ),
        header,
      })
    );
  };

  const sendMeasure = () => {
    if (!live()) return;
    const now = latest.current;
    lastMeasureAtRef.current = performance.now();
    send(
      buildDeviceMeasure({
        approximateStats: displayRef.current.approximateStats,
        generation: now.generation,
        dialogueOff: now.displayDialogueDetection === false,
        displayAudio: now.displayAudio,
        profileDocument: now.profileDocument,
        maxChannels: displayRef.current.limits.maxChannels,
      })
    );
  };

  // History rows not sent yet: everything retained after a connect or a new generation, then each
  // new row. Sent after State, whose generation the display checks History against; the link
  // splits and paces large backfills.
  const sendHistory = () => {
    if (!live()) return;
    const now = latest.current;
    const sender = senderRef.current;
    if (sender) void historySentRef.current.send(now.generation, now.histSourceList, sender);
  };

  // Live advances Playback Max. Snapshot reads the same frozen prefix as the desktop.
  const updateLevelMeters = ({ immediately = false } = {}) => {
    if (!live()) return;
    const now = latest.current;
    const meters = layoutPanelsRef.current
      .filter(({ moduleId }) => moduleId === "levelMeter")
      .map(({ id, panelId }) => {
        const panelControls = getPanelControls(now.workspace, panelId);
        const readings = levelMeterReadings({
          panelControls,
          displayAudio: now.displayAudio,
          peakLabelContext: now.channelTopology.peakLabelContext,
          snapshotPlaybackMax: now.snapshotPlaybackMax,
          livePlayback: now.instruments?.livePanelPeaks?.playbackMax,
        });
        return { id, panelId, panelControls, readings };
      });
    if (meters.length === 0) return;
    if (levelMeterTimerRef.current !== null) clearTimeout(levelMeterTimerRef.current);
    levelMeterTimerRef.current = null;
    const wait = lastLevelMetersAtRef.current + MIN_PANEL_DATA_INTERVAL_MS - performance.now();
    if (!immediately && wait > 0) {
      levelMeterTimerRef.current = setTimeout(() => updateLevelMeters({ immediately: true }), wait);
      return;
    }
    lastLevelMetersAtRef.current = performance.now();
    for (const { id, panelId, panelControls, readings } of meters) {
      const decayAgeMs = [];
      send(
        buildDeviceLevelMeter({
          generation: now.generation,
          panel: id,
          panelControls,
          display: displayRef.current,
          envelope:
            now.snapshotActive || now.sourceMode === "file"
              ? []
              : now.instruments.peakRuntime.checkpoint(panelId, decayAgeMs),
          decayAgeMs,
          displayAudio: now.displayAudio,
          profileDocument: now.profileDocument,
          readings,
        })
      );
    }
  };

  // Snapshot seeks and File catch-up can publish inside the frame interval.
  // Deliver the final update even when no more audio frames follow.
  const sendPanelData = ({ immediately = false, rowsSent = false } = {}) => {
    if (!live()) return;
    const now = latest.current;
    const at = performance.now();
    const wait = lastPanelDataAtRef.current + MIN_PANEL_DATA_INTERVAL_MS - at;
    if (panelDataTimerRef.current !== null) clearTimeout(panelDataTimerRef.current);
    panelDataTimerRef.current = null;
    const sending = immediately || wait <= 0;
    if (sending) lastPanelDataAtRef.current = at;
    else if (now.snapshotActive || now.sourceMode === "file") {
      panelDataTimerRef.current = setTimeout(() => sendPanelData({ immediately: true }), wait);
    }
    // P4 draws more often than the shared panel cadence. Pace its live Stereo Map
    // independently so other panels and history rows keep their link budget.
    const fastStereoMap = fastP4LinkRef.current && now.running && !now.snapshotActive;
    const fastWaveform =
      fastP4LinkRef.current && now.running && now.sourceMode === "live" && !now.snapshotActive;
    const sendingStereoMap =
      sending || (fastStereoMap && at - lastStereoMapAtRef.current >= P4_STEREO_MAP_INTERVAL_MS);
    if (sendingStereoMap) lastStereoMapAtRef.current = at;
    for (const { id, panelId, moduleId } of layoutPanelsRef.current) {
      if (moduleId === "stereo-map") {
        if (!sendingStereoMap) continue;
      } else if (!sending && !(moduleId === "waveform" && fastWaveform)) {
        continue;
      }
      if (moduleId === "waveform" || moduleId === "spectrogram") {
        if (!rowsSent && senderRef.current?.hasRowCapacity(id))
          for (const message of buildRows({ id, panelId, moduleId }, now)) send(message);
        continue;
      }
      if (moduleId === "vectorscope") {
        const effective = resolveEffectiveChannelControls(
          "vectorscope",
          devicePanelControls(now, panelId),
          now.channelTopology
        ).controls;
        const mode = normalizePanelControls(effective).vectorscopeMode;
        const layout = vectorscopeLayoutsRef.current.get(id);
        if (layout?.key !== `${panelId}:${mode}`) {
          polarStatesRef.current.drop(id);
          continue;
        }
        if (mode === "polarSample" && !senderRef.current?.hasRowCapacity(id)) continue;
        const messages = buildDeviceVectorscopeFrames({
          generation: now.generation,
          panel: id,
          panelId,
          effectivePanelControls: effective,
          vectorscopeResultsByKey: now.displayAudio?.vectorscopeResultsByKey,
          peakDb: now.displayAudio?.peakDb,
          channelLabels: now.channelLabels,
          fileCorrelations: now.intake?.fileCorrelations,
          // The panel's 40 ms history rows, as the panel reads them (getVectorscopeHistoryForKey).
          getHistory: (key) => now.intake?.getVisualVectorscopeHistByKey?.(key),
          polarStates: polarStatesRef.current,
          livePanelPeaks: now.instruments?.livePanelPeaks,
          resolveSnapshot: now.resolveVectorscopeSnapshot,
        });
        for (const message of messages) {
          send(mode === "polarSample" ? { ...message, polarLayout: layout.polarLayout } : message);
        }
        continue;
      }
      if (moduleId === "stereo-map") {
        const input = {
          generation: now.generation,
          panel: id,
          effectivePanelControls: resolveEffectiveChannelControls(
            "stereo-map",
            devicePanelControls(now, panelId),
            now.channelTopology
          ).controls,
          frequencyViewport: resolveAxisViewport(now.workspace, panelId, "frequency"),
          stereoMapResultsByKey: now.displayAudio?.stereoMapResultsByKey,
          resolveSnapshot: now.resolveStereoMapSnapshot,
        };
        if (sending) {
          const hold = buildDeviceStereoMapHold({
            themeColors: now.stereoMapThemeColors,
            panelId,
            ...input,
            // The panel's 40 ms history, which keeps its Max Hold (getStereoMapHistoryForKey).
            holds: stereoMapHoldsRef.current,
            livePanelPeaks: now.instruments?.livePanelPeaks,
            nowMs: at,
          });
          if (hold) send(hold);
        }
        const message = buildDeviceStereoMap({
          ...input,
          themeColors: now.stereoMapThemeColors,
          channelCount: now.channelTopology.channelCount,
        });
        if (message) send(sending ? message : { ...message, extraFrame: true });
        continue;
      }
      if (moduleId === "spatial-scope") {
        const input = {
          showAxes: now.axes,
          generation: now.generation,
          panel: id,
          panelControls: getPanelControls(now.workspace, panelId),
          rmsDb: now.displayAudio?.rmsDb,
          peakLabelContext: now.channelTopology.peakLabelContext,
          display: displayRef.current,
        };
        const scene = buildDeviceSpatialScopeScene({
          ...input,
          scenes: spatialScopeScenesRef.current,
          nowMs: at,
        });
        if (scene) send(scene);
        send(
          buildDeviceSpatialScope({
            ...input,
            liveElapsedMs:
              now.sourceMode === "live" && now.running && !now.snapshotActive
                ? now.displayAudio?.frameElapsedMs
                : null,
            visualWaveformHist: now.visualWaveformHist,
            selectedMediaTimestampMs: now.visualTimestampMs,
          })
        );
        continue;
      }
      if (moduleId !== "spectrum") continue;
      const message = buildDeviceSpectrum({
        generation: now.generation,
        panel: id,
        panelId,
        effectivePanelControls: resolveEffectiveChannelControls(
          "spectrum",
          devicePanelControls(now, panelId),
          now.channelTopology
        ).controls,
        frequencyViewport: resolveAxisViewport(now.workspace, panelId, "frequency"),
        spectrumResultsByKey: now.displayAudio?.spectrumResultsByKey,
        liveSpectrumHolds: now.instruments?.liveSpectrumHolds,
        livePanelPeaks: now.instruments?.livePanelPeaks,
        peaks: spectrumPeaksRef.current,
        resolveSnapshot: now.resolveSpectrumSnapshot,
      });
      if (message) send(message);
    }
  };

  const runAction = async ({ request, action }) => {
    const now = latest.current;
    const sender = senderRef.current;
    const plan = planDeviceAction(action, now);
    let outcome = 0;
    let message = null;
    if ("refuse" in plan) {
      outcome = 1;
      message = plan.refuse;
    } else {
      try {
        if (plan.run === "clear") {
          // Source selection can precede the File render. clearAll targets that selection.
          if (now.liveClearTarget().selection.mode !== "live" || (await now.clearAll()) !== true) {
            outcome = 1;
            message = "Clear refused";
          }
        } else await now.onSourceTransportAction(plan.run);
      } catch (error) {
        outcome = 2;
        message = error instanceof Error ? error.message.slice(0, 40) : "Failed";
      }
    }
    // Request numbers are scoped to the connection that initiated the action.
    if (connected() && sender === senderRef.current)
      send({ type: "actionResult", request, outcome, message });
  };

  // Link events, heard for as long as the bridge is mounted; they arrive only while the link runs.
  useEffect(() => {
    let disposed = false;
    let unlisten = null;
    const restartRows = (panels) => {
      for (const panel of panels) {
        spectrogramStreamsRef.current.restart(panel);
        waveformStreamsRef.current.restart(panel);
      }
      if (panels.length) sendPanelData({ immediately: true });
    };
    const receive = async (event) => {
      if (!enabledRef.current) return;
      if (event.state === "connected") {
        const observed = ++linkEventRevisionRef.current;
        const remembered = event.trialId
          ? await rememberDisplayTrial(event.trialId, event.connectionId)
          : rememberDisplayModel(event.hello);
        if (
          !remembered ||
          disposed ||
          !enabledRef.current ||
          observed !== linkEventRevisionRef.current
        )
          return;
        if (activeConnectionRef.current === event.connectionId && connectedRef.current) return;
        activeConnectionRef.current = event.connectionId;
        connectedRef.current = true;
        const sender = createHardwareDisplaySender(
          event.connectionId,
          () => connected() && senderRef.current === sender
        );
        senderRef.current = sender;
        connectedDisplayRef.current = event.hello.deviceId;
        fastP4LinkRef.current =
          isSupportedDisplayModel(event.hello.model) &&
          event.hello.link?.[0] >= P4_STEREO_MAP_LINK_BYTES_PER_SEC &&
          event.hello.link?.[1] >= P4_STEREO_MAP_LINK_BURST_BYTES;
        lastStereoMapAtRef.current = 0;
        // The display reports its own sizes and limits; PLVS does not assume this test board's.
        dashboardRef.current = dashboardDelivery();
        helloDisplayRef.current = displayFromHello(event.hello);
        fileNameImageRef.current = {
          maxWidth: event.hello.fileNameImageWidth ?? 0,
          name: null,
          fontPx: 0,
          id: 0,
          image: null,
        };
        // The new reader and sender both start with fresh delivery cursors.
        rowRecoveryRef.current = createRowConfigRecovery();
        historySentRef.current = createHistoryDelivery(
          (generation, history) =>
            live() &&
            senderRef.current === sender &&
            latest.current.generation === generation &&
            latest.current.histSourceList === history
        );
        spectrogramStreamsRef.current = createSpectrogramStreams();
        waveformStreamsRef.current = createWaveformStreams();
        restartStereoMapDelivery(stereoMapHoldsRef.current);
        spatialScopeScenesRef.current = createSpatialScopeScenes();
        setConnection({ sender, displayId: event.hello.deviceId });
      } else if (
        ["disconnected", "searching", "opened", "incompatible", "stopped"].includes(event.state)
      ) {
        const observed = ++linkEventRevisionRef.current;
        connectedRef.current = false;
        setConnection(null);
        connectedDisplayRef.current = null;
        if (event.state === "searching" && event.code === "notFound" && event.replacement) {
          await switchToRememberedDisplay(
            event.replacement,
            () => !disposed && enabledRef.current && observed === linkEventRevisionRef.current
          );
        }
      } else if (event.state === "statsScroll" && live() && latest.current.followsDesktop) {
        const panelId = statsScrollTarget(
          event,
          activeConnectionRef.current,
          configRevisionRef.current,
          layoutPanelsRef.current,
          statsRostersRef.current,
          getStatsViewport
        );
        if (panelId == null || event.serial <= (statsTouchRef.current.get(event.panel) ?? 0))
          return;
        statsTouchRef.current.set(event.panel, event.serial);
        const before = statsViewportVersion();
        scrollStatsFromDisplay(panelId, event.progress);
        // Changed viewports publish via the store subscription. An unchanged position still needs an echo.
        if (before === statsViewportVersion()) sendStatsViewports();
      } else if (
        event.state === "action" &&
        connected() &&
        event.connectionId === activeConnectionRef.current
      ) {
        void runAction(event.action);
      } else if (
        event.state === "deviceStatus" &&
        live() &&
        event.connectionId === activeConnectionRef.current
      ) {
        dashboardRef.current.confirm(event.status.configRevision);
        const replay = rowRecoveryRef.current.confirm(
          event.status.configRevision,
          configRevisionRef.current
        );
        if (replay.length)
          restartRows(
            layoutPanelsRef.current
              .filter(
                ({ id, moduleId }) =>
                  replay.includes(id) && (moduleId === "waveform" || moduleId === "spectrogram")
              )
              .map(({ id }) => id)
          );
        // The display reports the image it actually cached. A damaged State can leave
        // its text fallback in place until the next status report requests a retry.
        const { id, image } = fileNameImageRef.current;
        const cachedId = event.status.fileNameImageId;
        if (image && cachedId != null && cachedId !== id) {
          sendState({ resendFileNameImage: true });
        }
      } else if (
        event.state === "rowsDropped" &&
        live() &&
        event.connectionId === activeConnectionRef.current
      ) {
        // The display fell behind these panels' rows and the link dropped them: send each
        // panel's window again rather than leave a gap.
        restartRows(event.panels);
      }
    };
    const handleEvent = (event) => {
      if (!disposed) void receive(event).catch(() => {});
    };
    receiveLinkEventRef.current = handleEvent;
    const listenToLink = async () => {
      const stop = await onHardwareDisplayEvent(handleEvent);
      if (disposed) stop();
      else unlisten = stop;
      return !disposed;
    };
    // An experiment must never disturb the app: a failure leaves the display without content.
    listenerReady.current = listenToLink().catch(() => false);
    return () => {
      disposed = true;
      receiveLinkEventRef.current = null;
      unlisten?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount; handlers read `latest`.
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    // Invalidate pending discovery even if the same serial is selected again after Off.
    linkEventRevisionRef.current++;
    if (!linkEnabled) {
      enabledRef.current = false;
      connectedRef.current = false;
      setConnection(null);
      connectedDisplayRef.current = null;
      if (levelMeterTimerRef.current !== null) clearTimeout(levelMeterTimerRef.current);
      if (panelDataTimerRef.current !== null) clearTimeout(panelDataTimerRef.current);
      void stopHardwareDisplay().catch(() => {});
      return;
    }
    enabledRef.current = true;
    if (displayId !== connectedDisplayRef.current) {
      connectedRef.current = false;
      setConnection(null);
    }
    let cancelled = false;
    // A Strict Mode mount can retire before its native listener is ready.
    // Do not open a port or emit startup events for that abandoned mount.
    listenerReady.current
      .then(async (listening) => {
        if (!listening || cancelled) return;
        await startHardwareDisplay(displayId);
        if (cancelled || !displayId || connectedRef.current) return;
        // The current Hello can precede the preference refresh after adoption or reconnect.
        const observed = linkEventRevisionRef.current;
        const { status } = (await getHardwareDisplayInfo().catch(() => null)) ?? {};
        if (
          !cancelled &&
          observed === linkEventRevisionRef.current &&
          status?.state === "connected" &&
          !status.trialId &&
          status.hello?.deviceId === displayId
        ) {
          receiveLinkEventRef.current?.(status);
        }
      })
      .catch(() => {
        if (!cancelled) {
          enabledRef.current = false;
          connectedRef.current = false;
          setConnection(null);
        }
      });
    return () => {
      cancelled = true;
    };
    // The explicit switch starts a trial. A new desired attempt only reconciles an old worker.
  }, [linkEnabled, displayId, trialId]);
  useEffect(
    () => () => {
      enabledRef.current = false;
      connectedRef.current = false;
      if (levelMeterTimerRef.current !== null) clearTimeout(levelMeterTimerRef.current);
      if (panelDataTimerRef.current !== null) clearTimeout(panelDataTimerRef.current);
      if (isTauri()) void stopHardwareDisplay().catch(() => {});
    },
    []
  );

  const initialized = useRef(null);
  // A Preset switch can reuse USB slots and panel IDs. Install its Config before
  // any data for the new view, including while stopped or reviewing a File.
  const independentWorkspace = followsDesktop ? null : workspace;
  const independentProfile = followsDesktop ? null : profileDocument;
  // A Hello can arrive before the initial history or a frozen page. Never
  // seed the new connection with a previous reader's data.
  useEffect(() => {
    if (!connection) initialized.current = null;
    if (!live()) return;
    if (
      initialized.current?.sender === connection.sender &&
      initialized.current.sourceMode === sourceMode &&
      initialized.current.independentWorkspace === independentWorkspace &&
      initialized.current.independentProfile === independentProfile
    )
      return;
    initialized.current = {
      sender: connection.sender,
      sourceMode,
      independentWorkspace,
      independentProfile,
    };
    sendConfig(true);
    sendMeasure();
    sendHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- senders read latest.
  }, [connection, ready, sourceMode, independentWorkspace, independentProfile]);

  // Changes in labels and permanent rows must reach a stopped display too.
  // Cursor and progress updates affect only State.
  useEffect(() => {
    if (live() && helloDisplayRef.current.dashboard && sentDashboardKey.current !== dashboardKey) {
      sendConfig();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sendConfig reads latest.
  }, [connection, ready, dashboardKey]);

  // State on every change that the Header shows; the device runs the clock between States.
  const snapshotMs = snapshotActive ? selectedSnapshotTimeMs : null;
  // The device extrapolates between States. An attachment can publish its
  // configuration before the first timestamp, or recover a stopped tail later.
  const clockAnchor =
    sourceMode === "file"
      ? null
      : running
        ? view?.measurementTimeMs != null
        : view?.measurementTimeMs;
  useEffect(() => {
    sendState();
    sendStatsViewports();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sendState` reads `latest`.
  }, [
    generation,
    running,
    clockAnchor,
    snapshotMs,
    selectedHistSteps,
    targetTimestampMs,
    headerKey,
    snapshotActive,
    fileTaskBusy,
    view?.snapshot?.readState,
    fileName,
  ]);

  const statsVersion = useSyncExternalStore(subscribeStatsViewport, statsViewportVersion);
  useEffect(() => {
    sendStatsViewports();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the sender reads the current Config.
  }, [statsVersion]);
  useEffect(() => {
    // PanelData is droppable. Retry the most recent viewport even while the desktop list is still.
    const timer = setInterval(() => {
      sendStatsViewports();
      // Capture can stall while still marked running. Recover the last
      // history and any rejected row window even if no new frame arrives.
      sendHistory();
      if (
        !latest.current.running ||
        latest.current.snapshotActive ||
        performance.now() - lastMeasureAtRef.current >= STILL_REPEAT_MS
      ) {
        sendPanelData({ immediately: true });
        updateLevelMeters({ immediately: true });
        sendMeasure();
      }
    }, STILL_REPEAT_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the sender reads the current Config.
  }, []);

  // Configuration when what it is built from changes: layout, panel settings, Theme, Profile or
  // channel labels. A drag or a burst of edits becomes one Config.
  const labelsKey = channelLabels.join("|");
  // The first real sample replaces the nominal clock used for an empty list.
  const hasLiveHistory = sourceMode === "live" && !!histSourceList?.length;
  const hasLiveBlocks = sourceMode === "live" && !!waveformBlocks?.length;
  const fileTimeline = sourceMode === "file" ? histSourceList : null;
  const fileTimelineLength = fileTimeline?.length;
  const fileWaveformStart = fileTimeline ? waveformBlocks?.firstMs : null;
  const fileWaveformEnd = fileTimeline ? waveformBlocks?.latestMs : null;
  useEffect(() => {
    // Observe mode changes even when they are shorter than the Config debounce or while stopped.
    for (const { id, panelId, moduleId } of layoutPanelsRef.current) {
      if (moduleId !== "vectorscope") continue;
      const mode = normalizePanelControls(getPanelControls(workspace, panelId)).vectorscopeMode;
      if (vectorscopeLayoutsRef.current.get(id)?.key !== `${panelId}:${mode}`) {
        polarStatesRef.current.drop(id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only panel controls can change the mode.
  }, [workspace.panelControlsById]);
  useEffect(() => {
    if (!live()) return undefined;
    const timer = setTimeout(sendConfig, CONFIG_DELAY_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sendConfig` reads `latest`.
  }, [
    ready,
    workspace.tree,
    workspace.panelsById,
    workspace.panelControlsById,
    workspace.pinnedPanelsById,
    workspace.fullscreenId,
    workspace.axisViewports,
    interfaceSize,
    snapshotActive,
    sourceMode,
    fileTimeline,
    hasLiveHistory,
    hasLiveBlocks,
    historyRetentionSec,
    themeVersion,
    chromeView?.surfaceOpacity,
    profileDocument,
    labelsKey,
    topologyChannelCount,
    axes,
  ]);

  // Growing File history must not keep postponing an edited panel's Config.
  // After the last append, settle the time axes unless another Config already
  // included this extent.
  useEffect(() => {
    if (!fileTimeline || !live()) return;
    const revision = configRevisionRef.current;
    const timer = setTimeout(() => {
      if (configRevisionRef.current === revision) sendConfig();
    }, CONFIG_DELAY_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sendConfig reads latest.
  }, [fileTimeline, fileTimelineLength, fileWaveformStart, fileWaveformEnd]);

  // A window resize changes no workspace state, but it moves the share of a pinned panel. Once the
  // resize settles, send a Config if the display's layout is no longer the one last sent.
  useEffect(() => {
    let timer = null;
    const settle = () => {
      timer = null;
      if (!live()) return;
      if (deviceLayoutSignature(resolveLayout(latest.current)) !== sentLayoutRef.current)
        sendConfig();
    };
    const onResize = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(settle, CONFIG_DELAY_MS);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (timer !== null) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the senders read `latest` and refs.
  }, []);

  const clearPanelHold = useEffectEvent((panelId) => {
    // The Workbench already cleared its panel. Refresh the wire caches
    // immediately, even when stopped, without changing any reader's trackers.
    if (!followsDesktop) return;
    if (sourceMode === "live" && !snapshotActive) updateLevelMeters({ immediately: true });
    clearDeviceHold(panelId, layoutPanelsRef.current, stereoMapHoldsRef.current, sendPanelData);
  });
  useEffect(() => subscribePanelHoldClear((id) => clearPanelHold(id)), []);

  // One Measure per displayed frame, at most about 60 a second, and any new history rows.
  useEffect(() => {
    // Only scrolled windows can move as retained rows arrive without a workspace edit.
    if (live() && sourceMode !== "file") {
      for (const [panelId, { moduleId, time, requested }] of configuredTimes.current) {
        if (!(requested?.offsetSec > 0) || time.fileWindow) continue;
        const effective = deviceTimeViewport(latest.current, panelId, moduleId);
        if (liveTimeChanged(time, effective)) {
          sendConfig();
          break;
        }
      }
    }
    sendHistory();
    sendPanelData();
    updateLevelMeters();
    if (!live()) return;
    const remaining = lastMeasureAtRef.current + MIN_MEASURE_INTERVAL_MS - performance.now();
    if (remaining <= 0) {
      sendMeasure();
      return;
    }
    // The last change in a burst may be a seek or Return to Live. Deliver it
    // within one frame budget instead of waiting for the one-second retry.
    const timer = setTimeout(sendMeasure, remaining);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sendMeasure` reads `latest`.
  }, [
    connection,
    fileView,
    displayAudio,
    displayDialogueDetection,
    generation,
    snapshotActive,
    targetTimestampMs,
    visualTimestampMs,
  ]);

  return null;
}
