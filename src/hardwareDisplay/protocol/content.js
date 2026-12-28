import { HISTORY_COLOR_ALIASES } from "../../theme/themeFallbackCssV2.js";
import { displayLiveControls } from "../../runtime/displayPresentation.js";
import { displayFileName } from "../../lib/fileSummaryPresentation.js";
import { historyTimestampAt } from "../../lib/historyTimestamps.js";
import { resolveEffectiveChannelControls } from "../../analysis/effectiveChannels.js";
/**
 * What PLVS sends to the hardware display (device protocol draft 1). Pure builders, so the
 * mapping from PLVS state to device content is tested without a device or a running engine.
 *
 * Decision 1 of the hardware project: PLVS prepares every value that carries meaning (stats,
 * derived dynamics, Profile statuses, bar colours); the device only lays them out and animates.
 * These builders therefore call the same functions the desktop panels use.
 */
import { PEAK_RELEASE } from "../../lib/levelMeterPeak.js";
import { readLevelMeterChoices } from "../../lib/levelMeterReadouts.js";
import {
  DIALOGUE_STAT_IDS,
  isStatReadingVisible,
  limitedStats,
  statDecimals,
  statReadingValue,
  STATS_CANONICAL_ORDER,
} from "../../lib/statsCatalog.js";
import { watchedMetricIds } from "../../lib/loudnessProfileCatalog.js";
import { displayStats } from "../../lib/loudnessProfileEvaluate.js";
import { loudnessTraceGradientStops } from "../../lib/loudnessTraceColor.js";
import { levelMeterFillStops } from "../../lib/levelMeterColors.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../../lib/panelControls.js";
import { formatClock } from "../../hooks/useSessionTimer.js";
import { deviceAxisTicks, deviceGrid, deviceTimeTicks } from "../layout/axisTicks.js";
import { chartChannelName } from "../../lib/chartChannelName.js";
import { DEFAULT_DISPLAY } from "./capabilities.js";
import { deviceHistoryWindow } from "../panels/historyWindow.js";
import { spatialScopeDeviceControls } from "../panels/spatialScope.js";
import { spectrogramDeviceControls } from "../panels/spectrogram.js";
import { spectrumDeviceControls } from "../panels/spectrum.js";
import { stereoMapDeviceControls } from "../panels/stereoMap.js";
import { vectorscopeDeviceControls } from "../panels/vectorscope.js";
import { waveformDeviceControls } from "../panels/waveform.js";

/** Fixed stat ids (protocol draft, section 4); new stats take new numbers. */
export const STAT_IDS = Object.freeze({
  momentary: 1,
  shortTerm: 2,
  integrated: 3,
  momentaryMax: 4,
  shortTermMax: 5,
  lra: 6,
  psr: 7,
  plr: 8,
  dialogueCoverage: 9,
  dialogueIntegrated: 10,
  dialogueRange: 11,
  loudnessToDialogueRatio: 12,
  truePeak: 13,
  correlation: 14,
  sideToMid: 15,
});

const STATUS_CODES = Object.freeze({ pending: 0, ok: 1, warn: 2, fail: 3 });

/**
 * Device colour roles and the desktop CSS colour each takes. Status colours follow the Stats
 * value colours (`loudnessStatusValueClass`): ok stays at the foreground colour.
 */
export const THEME_ROLE_COLORS = Object.freeze({
  background: "var(--background)",
  panel: "var(--ui-surface-panel)",
  text: "var(--foreground)",
  mutedText: "var(--muted-foreground)",
  annotation: "var(--ui-text-annotation)",
  accent: "var(--primary)",
  accentText: "var(--primary-foreground)",
  activityLive: "var(--ui-activity-live)",
  activitySnapshot: "var(--ui-activity-snapshot)",
  statusOk: "var(--foreground)",
  statusWarn: "var(--ui-stats-warning-value)",
  statusFail: "var(--ui-stats-critical-value)",
  feedbackSuccess: "var(--ui-feedback-success)",
  feedbackWarning: "var(--ui-feedback-warning)",
  feedbackDanger: "var(--ui-feedback-danger)",
  headerSurface: "var(--ui-surface-panel)",
  headerStartPressed: "var(--ui-primary-hover)",
  headerLive: "var(--ui-live-active)",
  headerLivePressed: "var(--ui-live-hover)",
  headerSnapshot: "var(--ui-snapshot-active)",
  headerSnapshotPressed: "var(--ui-snapshot-hover)",
  headerClearPressed: "var(--ui-neutral-hover)",
});

export function historyColorResolver(resolveColor) {
  return (css) =>
    resolveColor(css.replace(/--[\w-]+/g, (token) => HISTORY_COLOR_ALIASES[token] ?? token));
}

function reading(value) {
  return Number.isFinite(value) ? value : null;
}

/** Modules the display draws. Others keep their place and show as not available yet. */
export const DEVICE_MODULES = Object.freeze(
  new Set([
    "levelMeter",
    "stats",
    "loudness",
    "spectrum",
    "stereo-map",
    "vectorscope",
    "spectrogram",
    "waveform",
    "spatial-scope",
  ])
);

/**
 * A Level Meter panel's controls for the display, prepared from its PLVS controls: the active
 * mode's range, the bar colours exactly as the desktop draws them, and the text colours of its
 * readouts and scale marker.
 * @param {object} panelControls
 * @param {object | null} profileDocument
 * @param {(css: string) => number} resolveColor
 */
export function levelMeterDeviceControls(panelControls, profileDocument, resolveColor) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const mode = controls.levelMeterMode;
  const loudness = mode === "momentary" || mode === "shortTerm";
  const range = loudness
    ? { min: controls.loudnessYMinDb, max: controls.loudnessYMaxDb }
    : { min: controls.levelMeterYMinDb, max: controls.levelMeterYMaxDb };
  const fill = levelMeterFillStops({
    mode,
    controls,
    profileDocument,
    viewMin: range.min,
    viewMax: range.max,
  });
  const { readout, axisMarker } = readLevelMeterChoices(controls);
  return {
    orientation: controls.levelMeterOrientation,
    ...(mode === "peak"
      ? {
          releaseDb: PEAK_RELEASE[controls.levelMeterRelease],
          holdNeutral: Boolean(profileDocument),
        }
      : {}),
    mode,
    range,
    fillKind: fill.kind,
    fill: fill.stops.map(({ db, color }) => ({
      db: Number.isFinite(db) ? db : null,
      color: resolveColor(color),
    })),
    readoutColor: resolveColor("var(--ui-text-annotation)"),
    // By deviceLevelMeter's `markerColor`: accent, neutral, warning, critical.
    markerColors: [
      "var(--primary)",
      "var(--foreground)",
      "var(--ui-level-warning)",
      "var(--ui-level-critical)",
    ].map(resolveColor),
    playbackMax: readout === "playbackMax",
    floatingValue: axisMarker === "readout",
    tpMaxMarker: axisMarker === "truePeakMax",
  };
}

/** A Stats panel's visible metrics, in its order, as stat ids. */
export function statsDeviceControls(panelControls, profileDocument = null) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const visible = new Set(controls.statsVisibleIds ?? []);
  const order = Array.isArray(controls.statsOrder) ? controls.statsOrder : STATS_CANONICAL_ORDER;
  const watched = new Set(watchedMetricIds(profileDocument));
  const selected = order.filter((id) => visible.has(id) && STAT_IDS[id]);
  return {
    metrics: selected.map((id) => STAT_IDS[id]),
    columns: null,
    watched: selected.filter((id) => watched.has(id)).map((id) => STAT_IDS[id]),
  };
}

function matchesStatsOrder(metrics, viewport) {
  return (
    viewport &&
    metrics.length === viewport.ids.length &&
    metrics.every((id, index) => id === STAT_IDS[viewport.ids[index]])
  );
}

export function statsScrollTarget(event, connectionId, revision, panels, rosters, getViewport) {
  if (event.connectionId !== connectionId || event.revision !== revision) return null;
  const panel = panels.find(({ id, moduleId }) => id === event.panel && moduleId === "stats");
  const metrics = rosters.get(event.panel);
  return panel && metrics?.length && matchesStatsOrder(metrics, getViewport(panel.panelId))
    ? panel.panelId
    : null;
}

/** The scroll progress belongs to the Config's metric order. Older firmware still uses the row window. */
export function buildDeviceStatsViewport({
  generation,
  revision,
  panel,
  metrics,
  viewport,
  statsTouch = 0,
}) {
  if (!matchesStatsOrder(metrics, viewport)) {
    return null;
  }
  const { first, count, progress, extent } = viewport;
  return {
    type: "panelData",
    generation,
    panel,
    data: { statsViewport: [revision, first, count, progress, extent], statsTouch },
    curves: {},
  };
}

// Encode only colour changes. Above/below rules give each severity at most two boundaries.
function traceBands(profileDocument, metricId, range, normalColor, resolveColor) {
  const rules = profileDocument?.rules?.filter((rule) => rule.metricId === metricId);
  const stops = loudnessTraceGradientStops(rules, range, normalColor);
  if (!stops) return null;
  const bands = [];
  for (let i = 0; i < stops.length; i += 2) {
    const { offset, color } = stops[i];
    const rgb = resolveColor(color);
    if (bands.at(-1)?.[1] !== rgb) bands.push([offset, rgb]);
  }
  return bands;
}

/**
 * A Loudness panel's controls for the display: what its history chart shows, with the window the
 * desktop panel actually renders (its linked time viewport when linked) and the colours its Theme
 * gives the traces, the Snapshot variants while a Snapshot is shown.
 * @param {object} panelControls
 * @param {Record<string, any> | null} timeViewport from `resolveAxisViewport(state, id, "time")`
 * @param {number | null} referenceLufs the active Loudness Profile's reference; null when Off
 * @param {(css: string) => number} resolveColor
 * @param {boolean} snapshot
 * @param {Record<string, any> | null} profileDocument
 */
export function loudnessDeviceControls(
  panelControls,
  timeViewport,
  referenceLufs,
  resolveColor,
  snapshot = false,
  profileDocument = null
) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const suffix = snapshot ? "-snap" : "";
  const range = { min: controls.loudnessYMinDb, max: controls.loudnessYMaxDb };
  const momentary = `var(--ui-loudness-momentary${suffix})`;
  const shortTerm = `var(--ui-loudness-shortterm${suffix})`;
  const momentaryBands = traceBands(profileDocument, "momentary", range, momentary, resolveColor);
  const shortTermBands = traceBands(profileDocument, "shortTerm", range, shortTerm, resolveColor);
  const mediaRange = timeViewport?.fileWindow?.mediaRange;
  const { windowSec, offsetSec, timeTicks } = deviceHistoryWindow(panelControls, timeViewport);
  return {
    orientation: controls.loudnessOrientation,
    range,
    ...(momentaryBands && { momentaryBands }),
    ...(shortTermBands && { shortTermBands }),
    layers: [...(controls.loudnessHistoryVisibleLayerIds ?? [])],
    windowSec,
    ...(mediaRange && {
      fileSpanMs: Math.max(1, Math.round((mediaRange.endSec - mediaRange.startSec) * 1000)),
    }),
    // How far the desktop is scrolled back from the live end; the display ends its window there.
    offsetSec,
    timeTicks,
    reference: Number.isFinite(referenceLufs) ? referenceLufs : null,
    colors: {
      momentary: resolveColor(momentary),
      shortTerm: resolveColor(shortTerm),
      reference: resolveColor("var(--ui-loudness-reference)"),
    },
  };
}

/**
 * Config for the display from a translated layout (`buildDeviceLayout`). Each panel carries its
 * own PLVS controls; panels of modules the display does not draw carry only their title. A layout
 * the display cannot show is sent as `layoutError` with no panels.
 * @param {{
 *   revision: number,
 *   resolveColor: (css: string) => number,
 *   channelLabels: string[],
 *   channelTopology?: import("../../analysis/effectiveChannels.js").ChannelTopology,
 *   layout: { layout: object, panels: { id: number, panelId: string, moduleId: string, title: string, message?: string }[] } | { error: string },
 *   getControls: (panelId: string) => object,
 *   getTimeViewport?: (panelId: string, moduleId: string) => Record<string, any> | null,
 *   getFrequencyViewport?: (panelId: string) => Record<string, any> | null,
 *   profileDocument?: Record<string, any> | null,
 *   spectrogramInks?: { lines?: string, surface?: string, grid?: string, axisLabel?: string } | null,
 *   frameSizes?: Map<number, { width: number, height: number }> | null,
 *   display?: import("./capabilities.js").DeviceDisplay,
 *   stereoMapGridColor?: string | null,
 *   stereoMapHoldColor?: string | null,
 *   waveformCentroidColor?: string | null,
 *   spatialScopeRoleColors?: { secondaryData?: string | null, grid?: string | null } | null,
 *   snapshot?: boolean,
 *   historyColors?: boolean,
 *   selectionColors?: { spectrogram?: string | null, waveform?: string | null },
 *   notice?: string | null,
 *   axes?: boolean,
 *   interfaceSizes?: readonly number[] | null,
 * }} input `axes` false while the Workbench hides axes and labels
 */
export function buildDeviceConfig({
  revision,
  resolveColor: resolveLive,
  channelLabels,
  channelTopology,
  layout,
  getControls,
  getTimeViewport = () => null,
  getFrequencyViewport = () => null,
  profileDocument = null,
  spectrogramInks = null,
  frameSizes = null,
  display = DEFAULT_DISPLAY,
  stereoMapGridColor = null,
  stereoMapHoldColor = null,
  waveformCentroidColor = null,
  spatialScopeRoleColors = null,
  snapshot = false,
  historyColors = false,
  selectionColors = {},
  notice = null,
  axes = true,
  interfaceSizes = null,
}) {
  const resolveColor = historyColors ? historyColorResolver(resolveLive) : resolveLive;
  const theme = Object.fromEntries(
    Object.entries(THEME_ROLE_COLORS).map(([role, css]) => [role, resolveColor(css)])
  );
  if (display.dashboard) {
    for (const [role, token] of Object.entries({
      readySurface: "--secondary",
      readyBorder: "--border",
      liveSurface: "--ui-live-surface",
      liveBorder: "--ui-live-border",
      snapshotSurface: "--ui-snapshot-surface",
      snapshotBorder: "--ui-snapshot-border",
    }))
      theme[role] = resolveColor(`var(${token})`);
  }
  const base = {
    type: "config",
    revision,
    theme,
    // The names the desktop charts show: a numbered channel as its number.
    channels: channelLabels.slice(0, display.limits.maxChannels).map(chartChannelName),
    notice,
    axes,
    ...(interfaceSizes && { interfaceSizes }),
    ...(axes &&
      interfaceSizes &&
      display.acceptsChartStart && { chartStart: display.insets.chart[0] }),
  };
  if ("error" in layout) {
    return { ...base, layout: null, panels: [], layoutError: layout.error };
  }
  const panels = layout.panels.map(({ id, panelId, moduleId, title, message }) => {
    // Nothing is sent for a panel the display cannot draw but why.
    if (message) return { id, module: moduleId, title, message, controls: {} };
    const stored = getControls(panelId);
    const panelControls =
      moduleId === "stereo-map"
        ? resolveEffectiveChannelControls(moduleId, stored, channelTopology).controls
        : stored;
    const historyPanel = ["loudness", "spectrogram", "waveform"].includes(moduleId);
    const timeViewport = historyPanel ? getTimeViewport(panelId, moduleId) : null;
    let controls = {};
    if (moduleId === "levelMeter") {
      controls = levelMeterDeviceControls(panelControls, profileDocument, resolveColor);
    } else if (moduleId === "stats") {
      controls = statsDeviceControls(panelControls, profileDocument);
    } else if (moduleId === "loudness") {
      controls = loudnessDeviceControls(
        panelControls,
        timeViewport,
        profileDocument?.referenceLufs ?? null,
        resolveColor,
        snapshot,
        profileDocument
      );
    } else if (moduleId === "spectrogram") {
      controls = spectrogramDeviceControls(
        panelControls,
        timeViewport,
        getFrequencyViewport(panelId),
        resolveColor,
        spectrogramInks
      );
    } else if (moduleId === "waveform") {
      controls = waveformDeviceControls(
        panelControls,
        timeViewport,
        resolveColor,
        snapshot,
        waveformCentroidColor
      );
    } else if (moduleId === "vectorscope") {
      controls = vectorscopeDeviceControls(panelControls, resolveColor, snapshot);
    } else if (moduleId === "stereo-map") {
      controls = stereoMapDeviceControls(
        panelControls,
        getFrequencyViewport(panelId),
        resolveColor,
        stereoMapHoldColor
      );
    } else if (moduleId === "spatial-scope") {
      controls = spatialScopeDeviceControls(resolveColor, snapshot, spatialScopeRoleColors);
    } else if (moduleId === "spectrum") {
      controls = spectrumDeviceControls(
        panelControls,
        getFrequencyViewport(panelId),
        resolveColor,
        snapshot
      );
    }
    if (historyPanel) {
      Object.assign(
        controls,
        deviceTimeTicks(
          moduleId,
          controls,
          timeViewport,
          frameSizes?.get(id),
          display,
          interfaceSizes?.[0] ?? 12
        )
      );
      const selection = resolveColor(selectionColors[moduleId] ?? "var(--ui-loudness-selection)");
      controls = { ...controls, colors: { ...(controls.colors ?? {}), selection } };
    }
    // Use the same range and grid setting, laid out for the plot on this display.
    controls = {
      ...controls,
      ...deviceAxisTicks(
        moduleId,
        controls,
        frameSizes?.get(id),
        panelControls,
        channelLabels,
        display
      ),
    };
    const { grid } = deviceGrid(moduleId, controls, panelControls);
    if (grid) {
      const gridColor = resolveColor(
        moduleId === "loudness"
          ? "var(--ui-loudness-grid)"
          : moduleId === "spectrum"
            ? "var(--ui-spectrum-grid)"
            : (stereoMapGridColor ?? "var(--ui-spectrum-grid)")
      );
      controls = { ...controls, grid, colors: { ...(controls.colors ?? {}), grid: gridColor } };
    }
    return { id, module: moduleId, title, controls };
  });
  return { ...base, layout: layout.layout, panels, layoutError: null };
}

/** @typedef {{ file: boolean, name: string, namePlaceholder: boolean, status: string, value: string, busy: boolean, canClear: boolean, warning: boolean }} DeviceHeader */

/**
 * @param {{ sourceMode: string, liveLifecycle: string, canClear: boolean,
 *   fileSession?: import("../../lib/fileAnalysisSessionRegistry.js").FileSessionView | null,
 *   preparingFileId?: string | null, importing?: boolean, positionMs?: number | null }} input
 * @returns {DeviceHeader}
 */
export function buildDeviceHeader({
  sourceMode,
  liveLifecycle,
  canClear,
  fileSession,
  preparingFileId,
  importing,
  positionMs,
}) {
  const header = {
    file: sourceMode === "file",
    name: "",
    namePlaceholder: false,
    status: "",
    value: "",
    busy: false,
    canClear: false,
    warning: false,
  };
  if (!header.file) {
    header.busy = liveLifecycle === "starting" || liveLifecycle === "stopping";
    header.canClear = Boolean(canClear);
    return header;
  }

  const selected = displayFileName(fileSession);
  if (selected) {
    const chars = Array.from(selected, (char) => (char < " " || char === "\u007f" ? " " : char));
    // The firmware also fits the name by pixel width. Keep this field within 224 UTF-8 bytes.
    header.name =
      chars.length > 55
        ? `${chars.slice(0, 27).join("")}…${chars.slice(-27).join("")}`
        : chars.join("");
  } else if (!importing) {
    header.name = "No File Selected";
    header.namePlaceholder = true;
  }
  const duration = fileSession?.summary?.durationMs;
  if (typeof positionMs === "number" && Number.isFinite(positionMs)) {
    header.value = formatClock(Math.max(0, positionMs));
    if (Number.isFinite(duration)) header.value += ` / ${formatClock(duration)}`;
  } else if ((!selected && importing) || (preparingFileId && preparingFileId === fileSession?.id)) {
    header.status = "Opening…";
  } else if (fileSession?.state === "analyzing") {
    header.status = fileSession.successfulResult ? "Reanalyzing" : "Analyzing";
    const estimate = fileSession.attempt?.metadata?.durationMs ?? fileSession.metadata?.durationMs;
    if (
      Number.isFinite(estimate) &&
      typeof fileSession.progress === "number" &&
      Number.isFinite(fileSession.progress)
    ) {
      header.value = `${Math.round(Math.max(0, Math.min(1, fileSession.progress)) * 100)}%`;
    } else {
      header.status += "…";
    }
  } else if (fileSession?.state === "error") {
    header.status = "Analysis Failed";
    header.warning = true;
  } else if (fileSession?.state === "complete") {
    header.status = Number.isFinite(duration) ? "Duration" : "Complete";
    if (Number.isFinite(duration)) header.value = formatClock(duration);
  } else if (fileSession?.state === "canceled") {
    header.status = "Canceled";
  }
  return header;
}

/**
 * @param {{ generation: number, running: boolean, elapsedMs: number, snapshotMs?: number | null, pendingSnapshot?: boolean, selectionPositions?: number[][], header?: DeviceHeader }} input
 */
export function buildDeviceState({
  generation,
  running,
  elapsedMs,
  snapshotMs = null,
  pendingSnapshot = false,
  selectionPositions = [],
  header,
}) {
  const snapshot = Number.isFinite(snapshotMs);
  return {
    type: "state",
    generation,
    running: Boolean(running),
    elapsedMs: Math.max(0, Math.round(elapsedMs || 0)),
    view: snapshot || pendingSnapshot ? 1 : 0,
    snapshotMs: snapshot ? Math.max(0, Math.round(snapshotMs)) : null,
    ...(snapshot && selectionPositions.length ? { selectionPositions } : {}),
    ...(header ? { header } : {}),
  };
}

function channelSeries(displayAudio, field, fallback, maxChannels) {
  const values = Array.isArray(displayAudio?.[field]) ? displayAudio[field] : null;
  return values && values.length > 0
    ? values.slice(0, maxChannels).map(reading)
    : fallback.slice(0, maxChannels);
}

// The board formats a float32 and caches its scaled, rounded integer. Keep the
// raw signal for meter bars unless either step can land on a rounding boundary.
function deviceStatReading(metricId, value) {
  const scale = 10 ** statDecimals(metricId);
  const shown = statReadingValue(metricId, value);
  const scaled = Math.fround(Math.fround(value) * scale);
  return Math.abs(scaled - Math.round(shown * scale)) >= 0.5 ? shown : value;
}

/**
 * Readings and Profile statuses for one frame of what PLVS displays.
 * @param {{ generation: number, displayAudio: Record<string, any> | null, dialogueOff?: boolean, approximateStats?: boolean, profileDocument?: object | null, maxChannels?: number }} input
 *   `maxChannels`: the channels the display reported it draws, as the config's channel names are cut.
 */
export function buildDeviceMeasure({
  generation,
  dialogueOff = false,
  approximateStats = false,
  displayAudio,
  profileDocument = null,
  maxChannels = DEFAULT_DISPLAY.limits.maxChannels,
}) {
  const { values, statuses } = displayStats(profileDocument, displayAudio, !dialogueOff);
  const limited = limitedStats(displayAudio);
  const stats = {};
  let hiddenStats = 0;
  let estimates = 0;
  for (const [metricId, id] of Object.entries(STAT_IDS)) {
    const value = reading(values[metricId]);
    // Never send an uncertain number unless the display can identify it as such.
    const estimated = limited.has(metricId);
    if (estimated && approximateStats) estimates |= 1 << id;
    stats[id] =
      value === null || (estimated && !approximateStats)
        ? null
        : deviceStatReading(metricId, value);
    if (value !== null && !isStatReadingVisible(metricId, value, displayAudio)) {
      hiddenStats |= 1 << id;
    }
  }
  const status = {};

  for (const [metricId, value] of Object.entries(statuses)) {
    if (dialogueOff && DIALOGUE_STAT_IDS.has(metricId)) continue;
    if (STAT_IDS[metricId] && value in STATUS_CODES)
      status[STAT_IDS[metricId]] = STATUS_CODES[value];
  }
  // Stereo sources without per-channel peaks fall back to the L/R sample peaks, as the desktop
  // Level Meter does (getPeakChannels).
  const peak = channelSeries(
    displayAudio,
    "peakDb",
    [reading(displayAudio?.sampleL), reading(displayAudio?.sampleR)],
    maxChannels
  );
  return {
    type: "measure",
    generation,
    peak,
    rms: channelSeries(displayAudio, "rmsDb", [], maxChannels),
    stats,
    ...(hiddenStats ? { hiddenStats } : {}),
    ...(estimates ? { approximateStats: estimates } : {}),
    status,
    dialogueActive: !dialogueOff && Boolean(displayAudio?.dialogueActiveNow),
    ...(dialogueOff ? { dialogueOff: true } : {}),
  };
}

// Six regular or ten irregular USB chunks. Bound the synchronous read and
// serialization before IPC, even when the device needs hours of history.
const HISTORY_BATCH_ROWS = 4800;

/**
 * Allow only one outstanding batch per generation. A rejected prefix must be
 * rebuilt before any suffix can reach the display. A reconnect gets a new cursor.
 * @param {(generation: number, history: object) => boolean} [isCurrent]
 */
export function createHistoryDelivery(isCurrent = () => true) {
  let cursor = { generation: 0, next: 0, busy: false, pending: null };
  return {
    async send(generation, history, enqueue) {
      if (cursor.generation !== generation)
        cursor = { generation, next: 0, busy: false, pending: null };
      const current = cursor;
      // Keep only the newest requested view while the prefix is in flight.
      current.pending = history;
      if (current.busy) return;
      current.busy = true;
      try {
        while (cursor === current && current.pending) {
          if (!isCurrent(generation, current.pending)) break;
          const batch = buildDeviceHistory({
            generation,
            history: current.pending,
            fromSequence: current.next,
          });
          if (!batch) break;
          // Each native enqueue yields to the host. A new request can replace
          // the remaining source while we wait, including on entry to Snapshot.
          if (!batch.more) current.pending = null;
          await enqueue(batch.message);
          current.next = batch.nextSequence;
        }
      } catch {
        // Retry from the last acknowledgement on the next frame or heartbeat.
      } finally {
        current.pending = null;
        current.busy = false;
      }
    },
  };
}

/**
 * One bounded batch of unsent loudness history, or null when there is none.
 * Rows are numbered by the history's lifetime sequence (`retainedStartSequence`), which keeps
 * counting as rows expire. Timestamps position the samples independently of ring storage.
 * @param {{ generation: number, history: { length: number, retainedStartSequence?: number,
 *   timestampAt?: (index: number) => number, valueAt: (index: number, key: string) => number } | null, fromSequence: number }} input
 * @returns {{ message: object, nextSequence: number, more: boolean } | null}
 */
export function buildDeviceHistory({ generation, history, fromSequence }) {
  if (!history || !(history.length > 0)) return null;
  const first = history.retainedStartSequence ?? 0;
  const retainedEnd = first + history.length;
  const start = Math.max(fromSequence, first);
  if (start >= retainedEnd) return null;
  const end = Math.min(retainedEnd, start + HISTORY_BATCH_ROWS);
  const momentary = [];
  const shortTerm = [];
  const times = [];
  for (let sequence = start; sequence < end; sequence++) {
    const ms = historyTimestampAt(history, sequence - first);
    if (ms != null && ms >= 0) times.push(Math.round(ms));
    momentary.push(reading(history.valueAt(sequence - first, "m")));
    shortTerm.push(reading(history.valueAt(sequence - first, "st")));
  }
  return {
    message: {
      type: "history",
      generation,
      start,
      momentary,
      shortTerm,
      ...(times.length === momentary.length ? { times } : {}),
    },
    nextSequence: end,
    more: end < retainedEnd,
  };
}

/**
 * The device's answer to an action, after PLVS's own transport rules: each request does only
 * what its button means in the current state, and anything else is refused with a reason.
 * @param {string | null} action `liveStart`, `liveStop`, `liveClear`, `snapshotClear`
 * @param {{ sourceMode: string, liveLifecycle: string, snapshotActive: boolean, canClear: boolean }} state
 * @returns {{ run: "startLive" | "stopLive" | "returnToLive" | "clear" } | { refuse: string }}
 */
export function planDeviceAction(action, state) {
  if (state.sourceMode !== "live") return { refuse: "PLVS is showing a file" };
  if (action === "liveClear" && !state.canClear) return { refuse: "Nothing to clear" };
  const { primary, busy, canClear } = displayLiveControls(state, true);
  if (busy) return { refuse: "PLVS is changing state" };
  if (action === "snapshotClear") {
    return primary === "returnToLive" ? { run: "returnToLive" } : { refuse: "Already live" };
  }
  if (action === "liveClear" && canClear) return { run: "clear" };
  if (primary === "returnToLive") return { refuse: "PLVS is showing a Snapshot" };
  if (action === "liveStart") {
    return primary === "startLive" ? { run: "startLive" } : { refuse: "Already running" };
  }
  if (action === "liveStop") {
    return primary === "stopLive" ? { run: "stopLive" } : { refuse: "Not running" };
  }
  return { refuse: "Unknown action" };
}
