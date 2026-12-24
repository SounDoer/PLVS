import { SPECTRUM_BANK_MIN_DB, SPECTRUM_TILT_PIVOT_HZ } from "./spectrumMath.js";
import { heatmapLevel } from "./heatmapProjection.js";
import {
  LOUDNESS_DB_MIN,
  LOUDNESS_DB_MAX,
  loudnessFromTopFrac,
  rangedFreqToXFrac,
} from "../config/scales.js";
import { LOUDNESS_HISTORY_LAYER_OPTIONS } from "../lib/panelControls.js";
import { hzFromFrac } from "./spectrogramMath.js";
import { inWindowRange, spectrogramTimeWindow } from "./spectrogramTimeline.js";
import { STEREO_MAP_MODES, projectStereoHold } from "./stereoMapMath.js";
import { chartTimestampMs, nearestTimestampIndex } from "../lib/snapshotResolve.js";
import { rowAt } from "../lib/historyRow.js";
import { fileHistoryTimeAtFractionMs, filePanelRange, firstHistoryRow } from "./historyMath.js";
import { formatClock } from "../hooks/useSessionTimer.js";

/**
 * Formats a history hover age as a human-readable "X ago" string.
 * @param {number} sec
 * @returns {string}
 */
export function formatHoverOffset(sec) {
  const s = Math.max(0, sec);
  if (s >= 60) {
    const m = Math.floor(s / 60);
    const rem = s - m * 60;
    return `${m}m ${rem.toFixed(rem >= 10 ? 0 : 1)}s ago`;
  }
  return `${s.toFixed(s >= 10 ? 0 : 1)}s ago`;
}

/** @param {number} ms */
function formatFileHoverTime(ms) {
  if (!Number.isFinite(ms)) return "-";
  const rounded = Math.max(0, Math.round(ms));
  return `${formatClock(rounded)}.${String(rounded % 1000).padStart(3, "0")}`;
}

/**
 * Formats a frequency in Hz as a human-readable label.
 * @param {number} freq
 * @returns {string}
 */
export function formatSpectrumFreq(freq) {
  if (!Number.isFinite(freq)) return "-";
  if (freq >= 1000) {
    const khz = freq / 1000;
    return `${khz >= 10 ? khz.toFixed(1) : khz.toFixed(2)} kHz`;
  }
  return `${Math.round(freq)} Hz`;
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const HISTORY_HOVER_Y_READERS = {
  momentary: (point) => point.m,
  shortTerm: (point) => point.st,
};

function resolveHistoryHoverYValue(point, visibleLayerIds, yRange) {
  const visible = new Set(Array.isArray(visibleLayerIds) ? visibleLayerIds : []);
  for (const { id } of LOUDNESS_HISTORY_LAYER_OPTIONS) {
    if (!visible.has(id)) continue;
    const readValue = HISTORY_HOVER_Y_READERS[id];
    if (!readValue) continue;
    const value = readValue(point);
    if (
      Number.isFinite(value) &&
      value >= (yRange.min ?? LOUDNESS_DB_MIN) &&
      value <= (yRange.max ?? LOUDNESS_DB_MAX)
    )
      return value;
  }
  return null;
}

/**
 * Maps a frequency in Hz to a musical note name (A4 = 440 Hz reference).
 * Returns e.g. "A4", "C4", or "A4 +20¢" when off-pitch. "-" for invalid input.
 * @param {number} freq
 * @returns {string}
 */
export function freqToNote(freq) {
  if (!Number.isFinite(freq) || freq <= 0) return "-";
  const midi = 69 + 12 * Math.log2(freq / 440); // A4 = MIDI 69
  const rounded = Math.round(midi);
  const cents = Math.round((midi - rounded) * 100);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1; // MIDI: C4 = 60 → octave 4
  const centStr = cents === 0 ? "" : ` ${cents > 0 ? "+" : ""}${cents}¢`;
  return `${name}${octave}${centStr}`;
}

/**
 * Resolves the hover data for the loudness history chart from a normalized X fraction.
 *
 * @param {number} xFrac - normalized X position (0 = left, 1 = right)
 * @param {{ m: number, st: number, timestampMs?: number }[]} histSourceList
 * @param {number} effectiveOffsetSamples
 * @param {number} visibleSamples
 * @param {number} sampleSec
 * @param {string[]} visibleLayerIds
 * @returns {{ leftPct: number, topPct: number|null, momentary: number|null, shortTerm: number|null, offsetLabel: string } | null}
 */
export function computeHistoryHoverPoint(
  xFrac,
  histSourceList,
  effectiveOffsetSamples,
  visibleSamples,
  sampleSec,
  yRange = {},
  visibleLayerIds = [],
  fileMode = false
) {
  if (!histSourceList.length) return null;
  const normalized = 1 - xFrac;
  const fromEndSamples = effectiveOffsetSamples + normalized * Math.max(0, visibleSamples - 1);

  // The nominal sample rate only approximates real elapsed time (capture cadence jitters), so a
  // pixel position resolved by counting samples can land on a different row than the one
  // resolveSnapshot() (Stats' source of truth) picks for the same "N seconds ago" instant. When
  // rows carry real timestamps, resolve against those instead, matching resolveSnapshot's approach.
  const newest = rowAt(histSourceList, histSourceList.length - 1);
  let hoverIndex;
  let offsetSec;
  if (fileMode && Number.isFinite(newest?.timestampMs)) {
    const range = filePanelRange(histSourceList, visibleSamples, effectiveOffsetSamples, sampleSec);
    const target = chartTimestampMs(range.startSec * 1000, range.endSec * 1000, xFrac);
    // Limit the search to visible rows. Remote readers may omit all other pages.
    const end = histSourceList.length - effectiveOffsetSamples;
    const first = firstHistoryRow(histSourceList, end - 1, visibleSamples, range.startSec * 1000);
    if (target < rowAt(histSourceList, first)?.timestampMs) return null;
    const index = nearestTimestampIndex(
      { length: end - first, timestampAt: (i) => rowAt(histSourceList, first + i)?.timestampMs },
      target
    );
    if (index < 0) return null;
    hoverIndex = first + index;
  } else if (!fileMode && newest && Number.isFinite(newest.timestampMs)) {
    // Hovering past the earliest sample (window wider than the data collected so far) has no row
    // to show, same as the plain index path below -- nearestTimestampIndex would otherwise clamp.
    const window = spectrogramTimeWindow(
      histSourceList,
      effectiveOffsetSamples,
      visibleSamples,
      sampleSec * 1000
    );
    if (!window) return null;
    const targetMs = chartTimestampMs(window.oldestMs, window.newestMs, xFrac);
    if (targetMs < rowAt(histSourceList, 0).timestampMs) return null;
    hoverIndex = nearestTimestampIndex(histSourceList, targetMs);
    if (
      hoverIndex < 0 ||
      Math.abs(rowAt(histSourceList, hoverIndex).timestampMs - targetMs) > sampleSec * 1000
    )
      return null;
    offsetSec = Math.max(0, (newest.timestampMs - targetMs) / 1000);
  } else {
    hoverIndex = histSourceList.length - 1 - Math.round(fromEndSamples);
    if (hoverIndex < 0 || hoverIndex >= histSourceList.length) return null;
    offsetSec = Math.max(0, (histSourceList.length - 1 - hoverIndex) * sampleSec);
  }
  const point = rowAt(histSourceList, hoverIndex);
  if (!point) return null;
  const yValue = resolveHistoryHoverYValue(point, visibleLayerIds, yRange);
  return {
    leftPct: xFrac * 100,
    topPct: Number.isFinite(yValue) ? loudnessFromTopFrac(yValue, yRange) * 100 : null,
    momentary: Number.isFinite(point.m) ? point.m : null,
    shortTerm: Number.isFinite(point.st) ? point.st : null,
    offsetLabel: fileMode ? formatFileHoverTime(point.timestampMs) : formatHoverOffset(offsetSec),
  };
}

/**
 * Resolves the hover data for the waveform panel from a normalized X fraction.
 * dBFS is read from the decimated column under xFrac; the time label derives from
 * xFrac across the visible window (decoupled from the column count).
 *
 * @param {number} xFrac - normalized X (0 = left/oldest, 1 = right/newest)
 * @param {ArrayLike<number>[]} mins - mins[ch][col] linear amplitude min
 * @param {ArrayLike<number>[]} maxes - maxes[ch][col] linear amplitude max
 * @param {number} columns - number of decimated columns (mins[ch].length)
 * @param {number} effectiveOffsetSamples - entries the window is offset from the live edge
 * @param {number} visibleSamples - window width in entries
 * @param {number} sampleSec - seconds per history entry
 * @param {string[]} labels - channel labels
 * @param {number} [firstBucket]
 * @param {number} [lastBucket]
 * @param {unknown} [fileHistory]
 * @param {boolean[] | null} [gaps] - Live gap columns, which have no reading
 * @param {{pixelWidth: number, fracPhase: number, fileTimeRange?: {startSec:number, endSec:number} | null} | null} [timeGrid]
 * @returns {{ leftPct: number, timeLabel: string, channels: Array<{ label: string, dbFs: number | null }> } | null}
 *   `dbFs` is null for a silent column, which has no level to report.
 */
export function computeWaveformHoverPoint(
  xFrac,
  mins,
  maxes,
  columns,
  effectiveOffsetSamples,
  visibleSamples,
  sampleSec,
  labels,
  firstBucket = 0,
  lastBucket = Math.max(0, columns - 1),
  fileHistory = null,
  gaps = null,
  timeGrid = null
) {
  if (!columns || columns === 0) return null;
  const col = timeGrid
    ? Math.min(columns - 1, Math.floor(xFrac * timeGrid.pixelWidth + timeGrid.fracPhase))
    : Math.round(xFrac * Math.max(0, columns - 1));
  if (firstBucket < 0 || lastBucket < firstBucket || col < firstBucket || col > lastBucket) {
    return null;
  }
  // A Live gap received no audio, so it has no reading to show.
  if (gaps?.[col]) return null;
  const offsetFromEnd =
    effectiveOffsetSamples + (1 - xFrac) * Math.max(0, visibleSamples - (timeGrid ? 0 : 1));
  const offsetSec = Math.max(0, offsetFromEnd * sampleSec);
  return {
    leftPct: xFrac * 100,
    timeLabel: fileHistory
      ? formatFileHoverTime(
          timeGrid?.fileTimeRange
            ? Math.max(
                0,
                chartTimestampMs(
                  timeGrid.fileTimeRange.startSec * 1000,
                  timeGrid.fileTimeRange.endSec * 1000,
                  xFrac
                )
              )
            : fileHistoryTimeAtFractionMs(
                fileHistory,
                effectiveOffsetSamples,
                visibleSamples,
                xFrac
              )
        )
      : formatHoverOffset(offsetSec),
    channels: labels.map((label, ch) => {
      const amplitude = Math.max(Math.abs(mins[ch]?.[col] ?? 0), Math.abs(maxes[ch]?.[col] ?? 0));
      return {
        label,
        dbFs: amplitude === 0 ? null : 20 * Math.log10(Math.max(1e-9, amplitude)),
      };
    }),
  };
}

/**
 * @param {number} xFrac
 */
export function findMarkerNoteAtX(xFrac, markers, hitFrac = 0.015) {
  if (!markers?.length) return null;
  let best = null;
  for (const marker of markers) {
    if (!marker?.label || !Number.isFinite(marker.xFrac)) continue;
    const dist = Math.abs(marker.xFrac - xFrac);
    if (dist > hitFrac) continue;
    if (!best || dist < best.dist) best = { dist, label: marker.label };
  }
  return best?.label ?? null;
}

/**
 * Resolves hover data for the spectrogram panel from normalized X/Y fractions.
 *
 * The cursor X maps to a real timestamp within the visible window; the nearest in-window frame
 * within one sample period is used. Hovering a time gap (no frame near the cursor) returns null.
 * Age follows the cursor timestamp against the master timeline, independently of row cadence.
 *
 * @param {number} xFrac - normalized X (0=left/oldest, 1=right/newest)
 * @param {number} yFrac - normalized Y (0=top=20kHz, 1=bottom=20Hz)
 * @param {{ length: number, timestampAt: (i: number) => number, rowAt: (i: number) => ReturnType<typeof import("../lib/FrameIntake.js").buildSpectrumDataSnapshot> }} snaps
 * @param {number} oldestMs - visible window start
 * @param {number} newestMs - visible window end
 * @param {number} sampleMs - nominal visual sample period (ms); also the hover tolerance
 * @param {{ xFrac: number, label: string }[]} [markerNotes] marker notes shown near vertical markers
 * @param {number} [minHz]
 * @param {number} [maxHz]
 * @param {number} [ageReferenceMs] newest master-history timestamp, including offscreen history
 * @param {boolean} [fileMode] label the cursor in media time
 * @returns {{ leftPct: number, topPct: number, timeLabel: string, freqLabel: string, dbLabel: string, noteLabel?: string, markerNoteLabel?: string } | null}
 */
export function computeSpectrogramHoverPoint(
  xFrac,
  yFrac,
  snaps,
  oldestMs,
  newestMs,
  sampleMs,
  markerNotes,
  minHz = 20,
  maxHz = 20000,
  ageReferenceMs = newestMs,
  fileMode = false,
  painted = null,
  tiltDbPerOctave = 0
) {
  if (!snaps || !snaps.length || !(newestMs > oldestMs)) return null;

  const ts = chartTimestampMs(oldestMs, newestMs, xFrac);
  const projection = painted?.projection;
  let snap;
  if (painted) {
    const view = painted.paintedSnaps;
    if (!projection || !view || !painted.columnTimes) return null;
    const x = Math.max(0, Math.min(painted.W - 1, Math.floor(xFrac * painted.W)));
    const timestamp = painted.columnTimes[x];
    if (!Number.isFinite(timestamp)) return null;
    const index = nearestTimestampIndex(view, timestamp);
    // A frame can expire between a paint and the next pointer event.
    if (index < 0 || view.timestampAt(index) !== timestamp) return null;
    snap = view.rowAt(index);
  } else {
    const { startIdx, endIdx } = inWindowRange(snaps, oldestMs, newestMs);
    if (endIdx < startIdx) return null;
    const index = Math.max(startIdx, Math.min(endIdx, nearestTimestampIndex(snaps, ts)));
    if (Math.abs(snaps.timestampAt(index) - ts) > sampleMs) return null;
    snap = snaps.rowAt(index);
  }
  if (!snap) return null;
  // Work in relative durations so a large absolute timestamp cannot perturb decimal rounding.
  const offsetSec = Math.max(
    0,
    (ageReferenceMs - newestMs + (1 - xFrac) * (newestMs - oldestMs)) / 1000
  );

  const { bands } = snap;
  if (!bands?.length || (!snap.dbAt && !snap.dbList?.length)) return null;

  // yFrac=0 (top) → 20kHz, yFrac=1 (bottom) → 20Hz; hzFromFrac(0)=20Hz, hzFromFrac(1)=20kHz
  const reading = {};
  if (projection && projection.bands === bands) {
    const n = projection.rows.length;
    heatmapLevel(projection, snap, Math.min(n - 1, Math.max(0, Math.floor(yFrac * n))), reading);
  } else {
    const cursor = hzFromFrac(1 - yFrac, minHz, maxHz);
    const i = computeSpectrumHoverIndex(1 - yFrac, bands, minHz, maxHz);
    reading.hz = cursor;
    const raw = snap.dbAt ? snap.dbAt(i) : snap.dbList[i];
    reading.db =
      raw > SPECTRUM_BANK_MIN_DB
        ? raw + tiltDbPerOctave * Math.log2(bands[i].fCenter / SPECTRUM_TILT_PIVOT_HZ)
        : NaN;
  }
  const { hz, db } = reading;
  const markerNoteLabel = findMarkerNoteAtX(xFrac, markerNotes);

  return {
    leftPct: xFrac * 100,
    topPct: yFrac * 100,
    timeLabel: fileMode ? formatFileHoverTime(ts) : formatHoverOffset(offsetSec),
    freqLabel: formatSpectrumFreq(hz),
    dbLabel: Number.isFinite(db) ? `${db.toFixed(1)} dB` : "-",
    noteLabel: freqToNote(hz),
    ...(markerNoteLabel ? { markerNoteLabel } : {}),
  };
}

/**
 * Finds the nearest spectrum band index to a normalized X position.
 * @param {number} xFrac - normalized X position (0 = left, 1 = right)
 * @param {{ fCenter: number }[]} bands
 * @returns {number}
 */
export function computeSpectrumHoverIndex(xFrac, bands, minHz = 20, maxHz = 20000) {
  let nearestIdx = 0;
  let nearestDist = Infinity;
  for (let i = 0; i < bands.length; i += 1) {
    const dist = Math.abs(rangedFreqToXFrac(bands[i].fCenter, minHz, maxHz) - xFrac);
    if (dist < nearestDist) {
      nearestDist = dist;
      nearestIdx = i;
    }
  }
  return nearestIdx;
}

/**
 * Finds the nearest Stereo Map band index to a normalized X position. Same nearest-in-log-space
 * rule as {@link computeSpectrumHoverIndex}, but Stereo Map's band grid is a plain Hz array
 * (bandCentersHz), not Spectrum's `{ fCenter }` band objects.
 * @param {number} xFrac - normalized X position (0 = left, 1 = right)
 * @param {number[]} bandCentersHz
 */
export function computeStereoMapHoverIndex(xFrac, bandCentersHz, minHz = 20, maxHz = 20000) {
  let nearestIdx = 0;
  let nearestDist = Infinity;
  for (let i = 0; i < bandCentersHz.length; i += 1) {
    const dist = Math.abs(rangedFreqToXFrac(bandCentersHz[i], minHz, maxHz) - xFrac);
    if (dist < nearestDist) {
      nearestDist = dist;
      nearestIdx = i;
    }
  }
  return nearestIdx;
}

/**
 * Formats a Position value as the selected channel's share, e.g. "L 42%" or "R 68%". Equal energy
 * is always "0%" and never says "Center".
 * @param {number} value - Position in [-1, 1]; +1 is fully `firstLabel`, -1 is fully `secondLabel`.
 */
export function formatStereoMapPositionValue(value, firstLabel, secondLabel) {
  if (!Number.isFinite(value)) return "-";
  const pct = Math.round(Math.abs(value) * 100);
  if (pct === 0) return "0%";
  return `${value > 0 ? firstLabel : secondLabel} ${pct}%`;
}

/**
 * Formats a Correlation value in [-1, 1] to two decimal places.
 */
export function formatStereoMapCorrelationValue(value) {
  return Number.isFinite(value) ? value.toFixed(2) : "-";
}

/**
 * Preserve finite dB readings. Only formula infinities use inequalities.
 * @param {{ state: "finite"|"belowRange"|"aboveRange"|"invalid", value?: number }} point
 */
export function formatStereoMapDbValue(point, unit = "dB") {
  if (!point) return "-";
  if (point.state === "belowRange") return `<= ${point.value.toFixed(1)} ${unit}`;
  if (point.state === "aboveRange") return `>= ${point.value.toFixed(1)} ${unit}`;
  if (point.state === "finite" && Number.isFinite(point.value))
    return `${point.value.toFixed(1)} ${unit}`;
  return "-";
}

/**
 * Formats the intentionally approximate Stereo Map energy readout (internal analysis-PSD scale).
 */
export function formatStereoMapEnergy(db) {
  if (db === -Infinity) return "Energy: Below Gate";
  return Number.isFinite(db) ? `Energy ≈ ${db.toFixed(1)} dB` : "Energy: -";
}

/**
 * Formats the current-value hover readout for a Stereo Map point, dispatching to the mode-specific
 * formatter. `point` is invalid/gated → "-".
 * @param {string} mode
 * @param {any} point
 * @param {{ firstLabel?: string, secondLabel?: string }} [options]
 */
export function formatStereoMapValue(mode, point, { firstLabel, secondLabel } = {}) {
  if (!point || point.state === "invalid") return "-";
  if (mode === STEREO_MAP_MODES.POSITION) {
    return formatStereoMapPositionValue(point.value, firstLabel, secondLabel);
  }
  if (mode === STEREO_MAP_MODES.CORRELATION) {
    return formatStereoMapCorrelationValue(point.value);
  }
  return formatStereoMapDbValue(point);
}

/**
 * Clips a raw Hold extremum (a plain number, or null when nothing has been held yet) into the same
 * finite/belowRange/aboveRange shape `formatStereoMapValue` reads, so Hold and current value share
 * one formatting path. Hold values are already fully valid measurements (only valid points update
 * Hold), so there is no "invalid" state here — only "no Hold recorded yet" (null in, "-" out).
 * @returns {{ state: "finite"|"belowRange"|"aboveRange"|"invalid", value?: number } | null}
 */
export function clipStereoMapHoldValue(rawValue, range) {
  if (rawValue === null || rawValue === undefined || Number.isNaN(rawValue)) return null;
  if (rawValue === -Infinity) return { state: "belowRange", value: range.lowerBound };
  if (rawValue === Infinity) return { state: "aboveRange", value: range.upperBound };
  return { state: "finite", value: rawValue };
}

/**
 * Formats a Stereo Map Hold readout, or "-" when Hold has not recorded a value at this band yet.
 * @param {string} mode
 */
export function formatStereoMapHoldValue(mode, rawValue, range, labels = {}) {
  const clipped = clipStereoMapHoldValue(rawValue, range);
  if (!clipped) return "-";
  if (mode === STEREO_MAP_MODES.POSITION) {
    return formatStereoMapPositionValue(clipped.value, labels.firstLabel, labels.secondLabel);
  }
  if (mode === STEREO_MAP_MODES.CORRELATION) {
    return formatStereoMapCorrelationValue(clipped.value);
  }
  return formatStereoMapDbValue(clipped);
}

// Interpolate along the same log-frequency axis as the displayed polyline.
// A gap or a cancellation must never become a finite reading.
export function hoverSegment(x, centers, min, max) {
  const at = (i) => centers[i]?.fCenter ?? centers[i];
  const hz = min * (max / min) ** x;
  let low = 0,
    high = centers.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (at(mid) < hz) low = mid + 1;
    else high = mid;
  }
  const a = Math.max(low - 1, 0),
    b = low;
  const mix =
    a === b ? 0 : Math.max(0, Math.min(1, Math.log(hz / at(a)) / Math.log(at(b) / at(a))));
  return { a, b, mix, hz: Math.min(at(b), Math.max(at(a), hz)), index: mix < 0.5 ? a : b };
}

export function hoverValue(values, { a, b, mix, index }) {
  const u = values?.[a],
    v = values?.[b];
  return Number.isFinite(u) && Number.isFinite(v) ? u + (v - u) * mix : values?.[index];
}

export function spectrumHoverSegment(x, bands, min, max) {
  const segment = hoverSegment(x, bands, min, max);
  const { a, b } = segment;
  if (a === b) return segment;
  const lo = bands[a]?.fCenter ?? bands[a];
  const hi = bands[b]?.fCenter ?? bands[b];
  const left = rangedFreqToXFrac(lo, min, max);
  const right = rangedFreqToXFrac(hi, min, max);
  // Compare in pointer space before dividing by a narrow segment. Allow
  // screen-coordinate roundoff far below one SVG coordinate step (1e-5).
  const tolerance = 1e-10;
  if (lo >= min && Math.abs(x - left) <= tolerance) {
    return { a, b: a, index: a, hz: lo, mix: 0 };
  }
  if (hi <= max && Math.abs(x - right) <= tolerance) {
    return { a: b, b, index: b, hz: hi, mix: 0 };
  }
  return segment;
}

export function spectrumHoverValue(values, segment, raw = values) {
  if (!(hoverValue(raw, segment) > SPECTRUM_BANK_MIN_DB)) return undefined;
  const { a, b, mix } = segment;
  if (mix === 0) return values?.[a];
  if (mix === 1) return values?.[b];
  if (!Number.isFinite(values?.[a]) || !Number.isFinite(values?.[b])) return undefined;
  return hoverValue(values, segment);
}

export function stereoHoldHoverValue(values, segment, range, sign) {
  const { a, b, mix } = segment;
  const u = values?.[a],
    v = values?.[b];
  if (!Number.isFinite(u) || !Number.isFinite(v) || mix === 0 || mix === 1)
    return hoverValue(values, segment);
  const start = projectStereoHold(u, range, sign);
  return start + (projectStereoHold(v, range, sign) - start) * mix;
}
