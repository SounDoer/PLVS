/**
 * The Spectrogram panel's heatmap for the hardware display (device protocol, PanelRows), built
 * with the panel's own functions (SpectrogramPanel, useSpectrogramCanvas).
 *
 * Each 40 ms history row becomes 256 colour steps, one per vertical bin over the panel's frequency
 * range (top bin highest), after the panel's band lookup, tilt and floor: the same step the
 * desktop picks per canvas row. The display scales the bins to its plot height, colours them with
 * the palette PLVS sends (each step over the panel background at its own opacity, as the desktop
 * ramp fades in), and places rows by their times, as the desktop does.
 *
 * Rows travel once each. After a connect, a new generation, a new Config, or a change to what the
 * rows encode (the analysis key, range, floor, tilt or window), a new epoch starts: the display
 * clears, and PLVS backfills the window with about one row per column of the panel's plot on the
 * display (the rows the display can show, no more).
 *
 * The backfill goes newest first, in a message of its own marked `backfill`. The link sends it only
 * from budget that new rows and every panel's frames leave over, so filling one panel's past never
 * costs another panel a frame: the live end shows at once and keeps moving, and the past fills in
 * leftward as fast as the link allows.
 */
import { nextPanelRowEpoch } from "./rowEpoch.js";
import { spectrumRequestKeyFromControls } from "../../analysis/analysisRequests.js";
import { SPECTROGRAM_DB_MAX, SPECTROGRAM_DB_MIN } from "../../config/scales.js";
import { VISUAL_HIST_SAMPLE_SEC } from "../../hooks/useLoudnessHistory.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../../lib/panelControls.js";
import { heatmapLevel, heatmapProjection } from "../../math/heatmapProjection.js";
import { buildSpectrogramLut, spectrogramColorFrac } from "../../theme/spectrogramColormap.js";
import { rowAt } from "../../lib/historyRow.js";
import { deviceHistoryWindow } from "./historyWindow.js";

/** Vertical bins per row. */
export const SPECTROGRAM_BINS = 256;
/** Columns assumed when the panel's plot width is unknown: more than the display has. */
export const SPECTROGRAM_BACKFILL_COLUMNS = 800;
/**
 * The palette rides with new rows again this often. A frame the display's USB receive path drops
 * is otherwise lost for good, and a lost palette leaves the panel grey; 768 bytes every 2 s.
 */
export const SPECTROGRAM_PALETTE_REPEAT_MS = 2000;

/**
 * A Spectrogram panel's controls for the display: what it needs to place and label the rows.
 * @param {object} panelControls
 * @param {Record<string, any> | null} timeViewport `resolveAxisViewport(state, id, "time")`
 * @param {Record<string, any> | null} frequencyViewport `resolveAxisViewport(state, id, "frequency")`
 * @param {(css: string) => number} [resolveColor]
 * @param {{ lines?: string, surface?: string, grid?: string, axisLabel?: string } | null} [inks]
 *   the Theme's monochrome 3D inks and 3D grid and label colours (`selectSpectrogramCanvasTheme`),
 *   which have no CSS variable
 */
export function spectrogramDeviceControls(
  panelControls,
  timeViewport,
  frequencyViewport,
  resolveColor = null,
  inks = null
) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const { windowSec, offsetSec, timeTicks, mediaRange } = deviceHistoryWindow(
    panelControls,
    timeViewport
  );
  return {
    mode: controls.spectrogramMode,
    orientation: controls.spectrogramOrientation,
    windowSec,
    offsetSec,
    freqRange: spectrogramFrequencyRange(controls, frequencyViewport),
    timeTicks,
    ...(mediaRange && {
      fileSpanMs: Math.max(1, Math.round((mediaRange.endSec - mediaRange.startSec) * 1000)),
    }),
    // The 3D modes: rows carry colour steps, `(dB - min) / (max - min)` of `dbScale` and 0 below
    // the floor; the display turns them into heights, `(dB - floor) / (max - floor)`, as the desktop
    // waterfall does (`sampleWaterfallGrid`).
    dbFloor: controls.spectrogramDbFloor,
    dbScale: { min: SPECTROGRAM_DB_MIN, max: SPECTROGRAM_DB_MAX },
    colorize: controls.spectrogram3dColorize,
    heightGain: controls.spectrogram3dHeightGain,
    azimuthDeg: controls.spectrogram3dAzimuthDeg,
    elevationDeg: controls.spectrogram3dElevationDeg,
    floorGrid: Boolean(controls.spectrogram3dFloor),
    colors: {
      floorGrid: inks?.grid && resolveColor ? resolveColor(inks.grid) : null,
      axisLabel: inks?.axisLabel && resolveColor ? resolveColor(inks.axisLabel) : null,
      ink: inks?.lines && resolveColor ? resolveColor(inks.lines) : null,
      surfaceInk: inks?.surface && resolveColor ? resolveColor(inks.surface) : null,
    },
  };
}

function spectrogramFrequencyRange(controls, frequencyViewport) {
  return {
    min: Number.isFinite(frequencyViewport?.min)
      ? frequencyViewport.min
      : controls.spectrogramYMinFreq,
    max: Number.isFinite(frequencyViewport?.max)
      ? frequencyViewport.max
      : controls.spectrogramYMaxFreq,
  };
}

/**
 * Each Spectrogram panel's stream: its epoch, the identity of what its rows encode, the last row
 * sent and the palette last sent.
 */
export function createSpectrogramStreams() {
  const streams = new Map();
  return {
    /**
     * Starts a panel's stream again, so its next rows begin a new epoch with a backfill: after
     * the link dropped rows that fell behind.
     */
    restart(panelId) {
      streams.delete(panelId);
    },
    epochs() {
      return Array.from(streams.values(), (stream) => stream.epoch);
    },
    /** Forgets panels no longer shown, whose images the display drops. */
    keep(panelIds) {
      const shown = new Set(panelIds);
      for (const id of streams.keys()) if (!shown.has(id)) streams.delete(id);
    },
    get(panelId, identity) {
      const previous = streams.get(panelId);
      if (previous && previous.identity === identity) return previous;
      const fresh = {
        identity,
        epoch: nextPanelRowEpoch(),
        sentUntil: -1,
        /** @type {number | undefined} Detect a rebuilt Snapshot with local sequence numbers. */
        sentTime: undefined,
        /** @type {number[]} Newest first, still waiting for archived columns. */
        pendingPast: [],
        palette: null,
        lookup: null,
        /** @type {number | undefined} Time origin shared by backfill and subsequent live rows. */
        base: undefined,
      };
      streams.set(panelId, fresh);
      return fresh;
    },
  };
}

/** Count the rows before a time boundary (inclusive by default). */
function rowsUpTo(history, ms, inclusive = true) {
  let lo = 0;
  let hi = history.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const time = history.timestampAt(mid);
    if (time < ms || (inclusive && time === ms)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The 256 colour steps of one row. */
function encodeRow(row, lookup, floor) {
  const out = new Array(SPECTROGRAM_BINS);
  for (let y = 0; y < SPECTROGRAM_BINS; y += 1) {
    const db = heatmapLevel(lookup, row, y);
    out[y] = Math.round(spectrogramColorFrac(db, floor) * 255);
  }
  return out;
}

/**
 * The PanelRows messages for one Spectrogram panel's rows not sent yet: new rows (with the palette
 * when it changes), then, when an epoch starts, its whole backfill marked `backfill`.
 * @param {{
 *   generation: number,
 *   panel: number,
 *   effectivePanelControls: object,
 *   timeViewport?: Record<string, any> | null,
 *   frequencyViewport?: Record<string, any> | null,
 *   getHistory: (key: string) => any,
 *   masterHistory?: any,
 *   paletteStops?: any,
 *   streams: ReturnType<typeof createSpectrogramStreams>,
 *   layoutKey?: string | number,
 *   timeExtent?: number,
 *   nowMs?: number,
 * }} input
 */
export function buildDeviceSpectrogramRows({
  generation,
  panel,
  effectivePanelControls,
  timeViewport = null,
  frequencyViewport = null,
  getHistory,
  masterHistory = null,
  paletteStops = null,
  streams,
  layoutKey = 0,
  timeExtent = undefined,
  nowMs = performance.now(),
}) {
  const controls = normalizePanelControls(effectivePanelControls ?? DEFAULT_PANEL_CONTROLS);
  // As the panel keys its history: from the channels the source has, not only those requested.
  const key = spectrumRequestKeyFromControls(effectivePanelControls);
  const source = getHistory(key);
  const ready = source?.length && Array.isArray(source.bands) && source.bands.length >= 2;
  // A missing slab must replace the previous slot image in every source mode.
  // Zero bands start a clearing epoch and force a new backfill on arrival.
  const history = ready ? source : { length: 0, bands: [] };
  const bands = history.bands;
  const floor = controls.spectrogramDbFloor;
  const tilt = controls.spectrumTiltDbPerOctave;
  const range = spectrogramFrequencyRange(controls, frequencyViewport);
  const { windowSec, offsetSamples, mediaRange } = deviceHistoryWindow(
    effectivePanelControls,
    timeViewport
  );
  const mediaStartMs = mediaRange ? Math.round(mediaRange.startSec * 1000) : null;
  const mediaEndMs = mediaRange ? Math.round(mediaRange.endSec * 1000) : null;
  // The display keeps its image (or 3D rows) across Configs that leave the panel, its plot and its window as
  // they are, which `layoutKey` names; any other layout starts a new epoch, and the window is
  // backfilled whole (at most about 800 rows) instead of replayed from the rows the display kept.
  const columns = Number.isFinite(timeExtent)
    ? Math.max(1, Math.round(timeExtent))
    : SPECTROGRAM_BACKFILL_COLUMNS;
  const intervals =
    controls.spectrogramMode === "heatmap" ? SPECTROGRAM_BINS : SPECTROGRAM_BINS - 1;
  const identity = [
    intervals,
    columns,
    layoutKey,
    key,
    generation,
    floor,
    tilt,
    range.min,
    range.max,
    windowSec,
    offsetSamples,
    mediaStartMs,
    mediaEndMs,
    bands.length,
  ].join("|");
  const first = history.retainedStartSequence ?? 0;
  // Scrolled back, the desktop ends the window at the meter-history row that many rows before the
  // newest (`spectrogramTimeWindow`); rows after it wait until the window reaches them.
  let end = first + history.length;
  if (mediaEndMs !== null) {
    end = first + rowsUpTo(history, mediaEndMs);
  } else if (ready && offsetSamples > 0) {
    const masterTotal = masterHistory?.length ?? 0;
    const newestMs = Number(rowAt(masterHistory, masterTotal - 1 - offsetSamples)?.timestampMs);
    if (!Number.isFinite(newestMs)) return [];
    end = first + rowsUpTo(history, newestMs);
  }
  // The engine emits rows about every 48 ms rather than the nominal 40 ms: measure the period from
  // the history, so the backfill covers the window and no more.
  const span =
    history.length > 1 ? history.timestampAt(history.length - 1) - history.timestampAt(0) : NaN;
  const periodMs =
    Number.isFinite(span) && span > 0 ? span / (history.length - 1) : VISUAL_HIST_SAMPLE_SEC * 1000;
  const windowRows = Math.max(
    1,
    Math.ceil((mediaRange ? mediaEndMs - mediaStartMs : windowSec * 1000) / periodMs)
  );
  let stream = streams.get(panel, identity);
  // A newest-first backfill can only extend the receiver's left edge. Reusing
  // the old epoch after a long Snapshot would strand a gap between the two ends.
  const missedWindow = stream.sentUntil >= 0 && end - stream.sentUntil > windowRows;
  // After retention rolls over, Snapshot may rebuild a zero-based history.
  // Only reuse the receiver's cursor if that sequence still names the same row.
  const rebased =
    stream.sentUntil >= 0 &&
    (end <= stream.sentUntil ||
      (stream.sentUntil < first && stream.sentTime !== undefined) ||
      (stream.sentUntil >= first &&
        history.timestampAt(stream.sentUntil - first) !== stream.sentTime));
  const changedGrid =
    stream.lookup && !bands.every((band, i) => band.fCenter === stream.lookup.bands[i]?.fCenter);
  if (missedWindow || rebased || changedGrid) {
    streams.restart(panel);
    stream = streams.get(panel, identity);
  }
  if (ready && !stream.lookup) {
    stream.lookup = heatmapProjection(
      bands,
      SPECTROGRAM_BINS,
      range.min,
      range.max,
      tilt,
      intervals
    );
  }

  const encode = (requested) => {
    const seqs = [];
    const pending = [];
    const rows = [];
    // Each row's time: the desktop places columns by timestamp, and the engine emits these rows
    // about every 48 ms rather than exactly every 40 ms, so counting rows drifts out of step.
    const times = [];
    for (const seq of requested) {
      if (seq < first || seq >= end) continue;
      const timestampMs = history.timestampAt(seq - first);
      // rowAt queues disk reads. Request the whole batch, but stop delivery at
      // the first pending row so the receiver can still extend that edge.
      const row = history.rowAt(seq - first);
      if (!row && !history.columns?.pending?.has(timestampMs)) continue;
      if (!row || pending.length) {
        pending.push(seq);
        continue;
      }
      seqs.push(seq);
      rows.push(...encodeRow(row, stream.lookup, floor));
      if (stream.base === undefined && Number.isFinite(timestampMs))
        stream.base = mediaStartMs ?? timestampMs;
      times.push(
        Number.isFinite(timestampMs) ? Math.max(0, Math.round(timestampMs - stream.base)) : 0
      );
    }
    return { data: { seqs, rows, times }, pending };
  };
  const message = (data, extra) => ({
    type: "panelRows",
    generation,
    panel,
    epoch: stream.epoch,
    ...data,
    rowBytes: SPECTROGRAM_BINS,
    palette: null,
    backfill: false,
    ...extra,
  });

  /** @type {number[]} */
  const past = stream.pendingPast;
  if (stream.sentUntil < 0) {
    const from =
      mediaStartMs === null
        ? Math.max(first, end - windowRows)
        : first + rowsUpTo(history, mediaStartMs, false);
    if (mediaStartMs !== null) {
      // Fixed File windows can sample both endpoints without shifting live buckets.
      const count = Math.min(columns, end - from);
      for (let i = 0; i < count; i += 1) {
        const offset = count === 1 ? 0 : Math.round((i * (end - from - 1)) / (count - 1));
        past.push(end - 1 - offset);
      }
    } else if (
      controls.spectrogramMode === "heatmap" &&
      Number.isFinite(timeExtent) &&
      end > first
    ) {
      // Match the firmware's columnOf and placeRow. The newest row wins within
      // each column. Moving the origin by whole windows keeps the grid stable
      // across reconnects, even when Snapshot renumbers the retained history.
      const windowMs = Math.round(windowSec * 1000);
      const msPerColumn = (Math.fround(windowSec) * 1000) / columns;
      const newestMs = Math.round(history.timestampAt(end - first - 1));
      const base = (Math.floor(newestMs / windowMs) - 1) * windowMs;
      stream.base = base;
      let previous = Infinity;
      const newestColumn = Math.floor((newestMs - base) / msPerColumn + 1e-9);
      for (let seq = end - 1; seq >= first; seq -= 1) {
        const time = Math.round(history.timestampAt(seq - first) - base);
        const column = Math.floor(time / msPerColumn + 1e-9);
        if (column <= newestColumn - columns) break;
        if (column < previous) past.push(seq);
        previous = column;
      }
    } else {
      // 3D and displays without plot dimensions use sequence-based sampling.
      const bucket = Math.max(1, Math.ceil(windowRows / columns));
      for (let seq = end - 1; seq >= from; seq -= 1) {
        if ((seq + 1) % bucket === 0 || seq === end - 1) past.push(seq);
      }
    }
    if (stream.base === undefined && from < end) {
      const oldest = history.timestampAt(from - first);
      if (Number.isFinite(oldest)) stream.base = mediaStartMs ?? oldest;
    }
    stream.sentUntil = end - 1;
  }
  const live = [];
  for (let seq = Math.max(first, stream.sentUntil + 1); seq < end; seq += 1) live.push(seq);
  const newest = encode(live);
  stream.sentUntil = (newest.pending[0] ?? end) - 1;
  stream.sentTime =
    stream.sentUntil >= first ? history.timestampAt(stream.sentUntil - first) : undefined;
  const older = encode(past);
  stream.pendingPast = older.pending;

  // Even an empty window must announce its epoch to clear the previous image.
  const lut = buildSpectrogramLut(paletteStops);
  const paletteKey = Array.from(lut).join(",");
  const due =
    newest.data.seqs.length > 0 &&
    nowMs - (stream.paletteAt ?? -Infinity) >= SPECTROGRAM_PALETTE_REPEAT_MS;
  const sendPalette = stream.palette !== paletteKey || due;
  stream.palette = paletteKey;
  if (sendPalette) stream.paletteAt = nowMs;
  const messages = [];
  // The palette rides with the new rows, ahead of the backfill, so the epoch starts coloured.
  if (newest.data.seqs.length > 0 || sendPalette) {
    messages.push(message(newest.data, { palette: sendPalette ? Array.from(lut) : null }));
  }
  if (older.data.seqs.length > 0) messages.push(message(older.data, { backfill: true }));
  return messages;
}
