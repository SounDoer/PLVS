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
 * clears, and PLVS backfills the window with at most one row per nominal column. The backfill goes
 * newest first, a slice per message beside the new rows, so the live end shows at once and keeps
 * moving while the past fills in leftward.
 */
import { spectrumRequestKeyFromControls } from "../analysis/analysisRequests.js";
import { VISUAL_HIST_SAMPLE_SEC } from "../hooks/useLoudnessHistory.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import { buildHistoryTimeAxisLabels } from "../math/historyMath.js";
import { buildYTiltDb, buildYToBand } from "../math/spectrogramMath.js";
import { buildSpectrogramLut, spectrogramColorFrac } from "../theme/spectrogramColormap.js";

/** Vertical bins per row. */
export const SPECTROGRAM_BINS = 256;
/** At most this many rows fill a backfill: more columns than the display has. */
export const SPECTROGRAM_BACKFILL_COLUMNS = 800;
/**
 * Backfill rows per message, beside the new rows. About 30 messages a second make about 480 rows
 * (120 KB) a second: the window fills in under two seconds and leaves link budget for the rest.
 */
export const SPECTROGRAM_BACKFILL_SLICE = 16;

/**
 * A Spectrogram panel's controls for the display: what it needs to place and label the rows.
 * @param {object} panelControls
 * @param {Record<string, any> | null} timeViewport `resolveAxisViewport(state, id, "time")`
 * @param {Record<string, any> | null} frequencyViewport `resolveAxisViewport(state, id, "frequency")`
 */
export function spectrogramDeviceControls(panelControls, timeViewport, frequencyViewport) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const windowSec = spectrogramWindowSec(controls, timeViewport);
  return {
    mode: controls.spectrogramMode,
    orientation: controls.spectrogramOrientation,
    windowSec,
    freqRange: spectrogramFrequencyRange(controls, frequencyViewport),
    // The desktop's time axis, oldest first; the display shows the live end (no scroll-back).
    timeTicks: buildHistoryTimeAxisLabels(0, windowSec),
  };
}

function spectrogramWindowSec(controls, timeViewport) {
  return Number.isFinite(timeViewport?.windowSec)
    ? timeViewport.windowSec
    : controls.historyWindowSec;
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
  let nextEpoch = 1;
  return {
    get(panelId, identity) {
      const previous = streams.get(panelId);
      if (previous && previous.identity === identity) return previous;
      const fresh = {
        identity,
        epoch: nextEpoch++,
        sentUntil: -1,
        /** @type {number[] | null} Backfill rows still to send, newest first; null before the first message. */
        pending: null,
        palette: null,
        lookup: null,
        /** @type {number | undefined} The epoch's first row timestamp: its rows' times count from it. */
        base: undefined,
      };
      streams.set(panelId, fresh);
      return fresh;
    },
  };
}

/** The 256 colour steps of one row. */
function encodeRow(row, lookup, floor) {
  const out = new Array(SPECTROGRAM_BINS);
  for (let y = 0; y < SPECTROGRAM_BINS; y += 1) {
    const raw = row.dbAt(lookup.yToBand[y]);
    const db = lookup.tilt ? raw + lookup.tilt[y] : raw;
    out[y] = Math.round(spectrogramColorFrac(db, floor) * 255);
  }
  return out;
}

/**
 * The PanelRows message for one Spectrogram panel's rows not sent yet, or null.
 * @param {{
 *   generation: number,
 *   panel: number,
 *   effectivePanelControls: object,
 *   timeViewport?: Record<string, any> | null,
 *   frequencyViewport?: Record<string, any> | null,
 *   getHistory: (key: string) => any,
 *   paletteStops?: any,
 *   streams: ReturnType<typeof createSpectrogramStreams>,
 *   layoutRevision?: number,
 * }} input
 */
export function buildDeviceSpectrogramRows({
  generation,
  panel,
  effectivePanelControls,
  timeViewport = null,
  frequencyViewport = null,
  getHistory,
  paletteStops = null,
  streams,
  layoutRevision = 0,
}) {
  const controls = normalizePanelControls(effectivePanelControls ?? DEFAULT_PANEL_CONTROLS);
  // As the panel keys its history: from the channels the source has, not only those requested.
  const key = spectrumRequestKeyFromControls(effectivePanelControls);
  const history = getHistory(key);
  const bands = history?.bands;
  if (!history?.length || !Array.isArray(bands) || bands.length < 2) return null;
  const floor = controls.spectrogramDbFloor;
  const tilt = controls.spectrumTiltDbPerOctave;
  const range = spectrogramFrequencyRange(controls, frequencyViewport);
  const windowSec = spectrogramWindowSec(controls, timeViewport);
  // Each Config rebuilds the display's charts, and a layout change can give this panel another
  // id with a stale queue on the display, so every layout revision starts a new epoch: the window
  // is backfilled whole (at most about 800 rows) instead of replayed from what the display kept.
  const identity = [
    layoutRevision,
    key,
    generation,
    floor,
    tilt,
    range.min,
    range.max,
    windowSec,
    bands.length,
  ].join("|");
  const stream = streams.get(panel, identity);
  if (!stream.lookup) {
    const yToBand = buildYToBand(bands, SPECTROGRAM_BINS, range.min, range.max);
    stream.lookup = { yToBand, tilt: buildYTiltDb(yToBand, bands, tilt) };
  }

  const first = history.retainedStartSequence ?? 0;
  const end = first + history.length;
  const windowRows = Math.max(1, Math.round(windowSec / VISUAL_HIST_SAMPLE_SEC));
  if (stream.pending === null || end - stream.sentUntil > windowRows) {
    // Backfill: one row per nominal column, the newest of each, anchored to sequence numbers.
    const from = Math.max(first, end - windowRows);
    const bucket = Math.max(1, Math.ceil(windowRows / SPECTROGRAM_BACKFILL_COLUMNS));
    stream.pending = [];
    for (let seq = end - 1; seq >= from; seq -= 1) {
      if ((seq + 1) % bucket === 0 || seq === end - 1) stream.pending.push(seq);
    }
    // Times count from the oldest row the backfill may send.
    const oldest = history.timestampAt(from - first);
    stream.base = Number.isFinite(oldest) ? oldest : undefined;
    stream.sentUntil = end - 1;
  }
  // New rows first, then the next slice of the backfill, newest first, skipping rows the history
  // no longer holds.
  const seqs = [];
  for (let seq = Math.max(first, stream.sentUntil + 1); seq < end; seq += 1) seqs.push(seq);
  stream.sentUntil = end - 1;
  for (const seq of stream.pending.splice(0, SPECTROGRAM_BACKFILL_SLICE)) {
    if (seq >= first) seqs.push(seq);
  }

  const lut = buildSpectrogramLut(paletteStops);
  const paletteKey = Array.from(lut).join(",");
  const sendPalette = stream.palette !== paletteKey;
  if (seqs.length === 0 && !sendPalette) return null;
  const rows = [];
  // Each row's time, ms from the epoch's first row: the desktop places columns by timestamp, and
  // the engine emits these rows about every 48 ms rather than exactly every 40 ms, so counting
  // rows put the display's past increasingly out of step with the desktop's.
  const times = [];
  for (const seq of seqs) {
    rows.push(...encodeRow(history.rowAt(seq - first), stream.lookup, floor));
    const timestampMs = history.timestampAt(seq - first);
    if (stream.base === undefined && Number.isFinite(timestampMs)) stream.base = timestampMs;
    times.push(
      Number.isFinite(timestampMs) ? Math.max(0, Math.round(timestampMs - stream.base)) : 0
    );
  }
  stream.palette = paletteKey;
  return {
    type: "panelRows",
    generation,
    panel,
    epoch: stream.epoch,
    seqs,
    times,
    rowBytes: SPECTROGRAM_BINS,
    rows,
    palette: sendPalette ? Array.from(lut) : null,
  };
}
