/**
 * What PLVS sends to the hardware display (device protocol draft 1). Pure builders, so the
 * mapping from PLVS state to device content is tested without a device or a running engine.
 *
 * Decision 1 of the hardware project: PLVS prepares every value that carries meaning (stats,
 * derived dynamics, Profile statuses, bar colours); the device only lays them out and animates.
 * These builders therefore call the same functions the desktop panels use.
 */
import { buildStatsValues, STATS_CANONICAL_ORDER } from "../lib/statsCatalog.js";
import { loudnessProfileEvaluate } from "../lib/loudnessProfileEvaluate.js";
import { levelMeterFillStops } from "../lib/levelMeterColors.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";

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
  panel: "var(--card)",
  text: "var(--foreground)",
  mutedText: "var(--muted-foreground)",
  accent: "var(--primary)",
  activityLive: "var(--ui-activity-live)",
  activitySnapshot: "var(--ui-activity-snapshot)",
  statusOk: "var(--foreground)",
  statusWarn: "var(--ui-stats-warning-value)",
  statusFail: "var(--ui-stats-critical-value)",
});

const LEVEL_METER_PANEL_ID = 1;
const STATS_PANEL_ID = 2;

function reading(value) {
  return Number.isFinite(value) ? value : null;
}

/**
 * The first increment's fixed layout: Level Meter and Stats side by side, with the default
 * Level Meter and Stats controls. Colours are resolved by `resolveColor` (CSS value → 0xRRGGBB).
 * @param {{ revision: number, resolveColor: (css: string) => number, channelLabels: string[], profileDocument?: object | null, notice?: string | null }} input
 */
export function buildDeviceConfig({
  revision,
  resolveColor,
  channelLabels,
  profileDocument = null,
  notice = null,
}) {
  const controls = normalizePanelControls(DEFAULT_PANEL_CONTROLS);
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
  const visible = new Set(controls.statsVisibleIds ?? []);
  const order = Array.isArray(controls.statsOrder) ? controls.statsOrder : STATS_CANONICAL_ORDER;
  const theme = Object.fromEntries(
    Object.entries(THEME_ROLE_COLORS).map(([role, css]) => [role, resolveColor(css)])
  );
  return {
    type: "config",
    revision,
    theme,
    layout: {
      split: "row",
      ratios: [0.36, 0.64],
      children: [{ panel: LEVEL_METER_PANEL_ID }, { panel: STATS_PANEL_ID }],
    },
    panels: [
      {
        id: LEVEL_METER_PANEL_ID,
        module: "levelMeter",
        controls: {
          orientation: controls.levelMeterOrientation,
          mode,
          range,
          fillKind: fill.kind,
          fill: fill.stops.map(({ db, color }) => ({
            db: Number.isFinite(db) ? db : null,
            color: resolveColor(color),
          })),
          playbackMax: Boolean(controls.levelMeterPlaybackMax),
          floatingValue: Boolean(controls.levelMeterValueMarker),
          tpMaxMarker: Boolean(controls.levelMeterTpMaxMarker),
        },
      },
      {
        id: STATS_PANEL_ID,
        module: "stats",
        controls: {
          metrics: order.filter((id) => visible.has(id) && STAT_IDS[id]).map((id) => STAT_IDS[id]),
          columns: null,
        },
      },
    ],
    channels: channelLabels.slice(0, 16),
    notice,
  };
}

/**
 * @param {{ generation: number, running: boolean, elapsedMs: number, snapshotMs?: number | null }} input
 */
export function buildDeviceState({ generation, running, elapsedMs, snapshotMs = null }) {
  const snapshot = Number.isFinite(snapshotMs);
  return {
    type: "state",
    generation,
    running: Boolean(running),
    elapsedMs: Math.max(0, Math.round(elapsedMs || 0)),
    view: snapshot ? 1 : 0,
    snapshotMs: snapshot ? Math.max(0, Math.round(snapshotMs)) : null,
  };
}

function channelSeries(displayAudio, field, fallback) {
  const values = Array.isArray(displayAudio?.[field]) ? displayAudio[field] : null;
  if (values && values.length > 0) return values.slice(0, 16).map(reading);
  return fallback;
}

/**
 * Readings and Profile statuses for one frame of what PLVS displays.
 * @param {{ generation: number, displayAudio: object, profileDocument?: object | null }} input
 */
export function buildDeviceMeasure({ generation, displayAudio, profileDocument = null }) {
  const values = displayAudio ? buildStatsValues(displayAudio) : {};
  const stats = {};
  for (const [metricId, id] of Object.entries(STAT_IDS)) stats[id] = reading(values[metricId]);
  const status = {};
  const statuses = loudnessProfileEvaluate(profileDocument, {
    values,
    integratedReady: Number.isFinite(values.integrated),
  });
  for (const [metricId, value] of Object.entries(statuses)) {
    if (STAT_IDS[metricId] && value in STATUS_CODES)
      status[STAT_IDS[metricId]] = STATUS_CODES[value];
  }
  // Stereo sources without per-channel peaks fall back to the L/R sample peaks, as the desktop
  // Level Meter does (getPeakChannels).
  const peak = channelSeries(displayAudio, "peakDb", [
    reading(displayAudio?.sampleL),
    reading(displayAudio?.sampleR),
  ]);
  return {
    type: "measure",
    generation,
    peak,
    rms: channelSeries(displayAudio, "rmsDb", []),
    stats,
    status,
  };
}

/**
 * The device's answer to an action, after PLVS's own transport rules: each request does only
 * what its button means in the current state, and anything else is refused with a reason.
 * @param {string | null} action `liveStart`, `liveStop`, `liveClear`, `snapshotClear`
 * @param {{ sourceMode: string, liveLifecycle: string, snapshotActive: boolean, canClear: boolean }} state
 * @returns {{ run: "startLive" | "stopLive" | "returnToLive" | "clear" } | { refuse: string }}
 */
export function planDeviceAction(action, { sourceMode, liveLifecycle, snapshotActive, canClear }) {
  if (sourceMode !== "live") return { refuse: "PLVS is showing a file" };
  if (action === "snapshotClear") {
    return snapshotActive ? { run: "returnToLive" } : { refuse: "Already live" };
  }
  if (action === "liveClear") return canClear ? { run: "clear" } : { refuse: "Nothing to clear" };
  if (liveLifecycle === "starting" || liveLifecycle === "stopping") {
    return { refuse: "PLVS is changing state" };
  }
  if (action === "liveStart") {
    return liveLifecycle === "running" ? { refuse: "Already running" } : { run: "startLive" };
  }
  if (action === "liveStop") {
    return liveLifecycle === "running" ? { run: "stopLive" } : { refuse: "Not running" };
  }
  return { refuse: "Unknown action" };
}
