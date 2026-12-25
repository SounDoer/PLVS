/**
 * Spectrum Peak Markers: which peaks are labelled, and which labels have room. Pure, so any surface
 * that shows a Spectrum (the panel, a device sender) can drive it from its own frames.
 */
import { rangedFreqToXFrac, spectrumDbToTopFrac } from "../config/scales.js";
import { formatSpectrumFreq, spectrumHoverSegment, spectrumHoverValue } from "./hoverMath.js";
import { findSpectrumPeakCandidates, trackSpectrumPeaks } from "./spectrumMath.js";

// A label costs more to win than to keep: without the gap, a peak sitting near the bar blinks.
const PEAK_LABEL_COUNT = 5;
const PEAK_LABEL_ENTER_PROMINENCE_DB = 9;
const PEAK_LABEL_EXIT_PROMINENCE_DB = 5;
// Peaks are found on their own slow average of the curve, not on the curve as drawn. Speed is a
// choice about how the curve should move; a label is something to read, and at a fast Speed the
// peaks genuinely change faster than anyone can follow. Tying the two means buying a readable
// label with a sluggish curve. Same value as the panel's press-and-hold smoothing, which settles
// the curve about as far as Speed 100 does — the setting where these were already steady.
const PEAK_LABEL_DETECT_SMOOTHING_ALPHA = 0.06;
/**
 * One frame of an exponential average over a dB row; a row of another length starts it afresh.
 * @param {number[] | null} previous
 * @param {number[]} next
 * @param {number} alpha
 */
export function smoothDbList(previous, next, alpha) {
  if (!previous || previous.length !== next?.length) return next;
  return next.map((value, idx) => previous[idx] + (value - previous[idx]) * alpha);
}

/** @returns {{ detectDb: number[] | null, peaks: { index: number, freq: number, db: number }[] }} */
export function createSpectrumPeakTracker() {
  return { detectDb: null, peaks: [] };
}

/** @param {ReturnType<typeof createSpectrumPeakTracker>} tracker */
export function resetSpectrumPeakTracker(tracker) {
  tracker.detectDb = null;
  tracker.peaks = [];
}

/**
 * Advances a tracker by one displayed curve and returns the labelled peaks.
 *
 * Labels are carried frame to frame rather than re-ranked from scratch. Ranking afresh churns
 * badly on live material, and a slow curve alone does not save it: two peaks a tenth of a dB
 * apart still swap on noise, just more slowly. It takes both — a settled curve to look at and an
 * identity to carry.
 *
 * @param {ReturnType<typeof createSpectrumPeakTracker>} tracker
 * @param {{ bands: { fCenter: number }[], octaveSmoothing?:string,minHz: number, maxHz: number } & ({ db: number[] } | { db: number[] | Float32Array, offsets: Float64Array | null })} frame
 *   the curve as displayed, and the visible range its peaks must lie in
 */
export function updateSpectrumPeakTracker(tracker, frame) {
  const { bands, minHz, maxHz, octaveSmoothing } = frame;
  if (!("offsets" in frame)) {
    tracker.detectDb = smoothDbList(tracker.detectDb, frame.db, PEAK_LABEL_DETECT_SMOOTHING_ALPHA);
  } else {
    const { db, offsets } = frame;
    // Tilt and smooth in one pass. Keep the previous array immutable for File
    // checkpoints and do the arithmetic in JS numbers even for Float32 input.
    const previous = tracker.detectDb;
    const continuing = previous?.length === db.length;
    const next = new Array(db.length);
    for (let i = 0; i < db.length; i++) {
      const value = offsets ? (Number.isFinite(db[i]) ? db[i] + offsets[i] : NaN) : db[i];
      next[i] = continuing
        ? previous[i] + (value - previous[i]) * PEAK_LABEL_DETECT_SMOOTHING_ALPHA
        : value;
    }
    tracker.detectDb = next;
  }
  const candidates = findSpectrumPeakCandidates(bands, tracker.detectDb, {
    // Nothing under the exit bar can be kept or entered, so there is no point costing out its
    // prominence.
    minProminenceDb: PEAK_LABEL_EXIT_PROMINENCE_DB,
    minHz,
    octaveSmoothing,
    maxHz,
  });
  tracker.peaks = trackSpectrumPeaks(tracker.peaks, candidates, {
    count: PEAK_LABEL_COUNT,
    enterProminenceDb: PEAK_LABEL_ENTER_PROMINENCE_DB,
    exitProminenceDb: PEAK_LABEL_EXIT_PROMINENCE_DB,
  });
  return tracker.peaks;
}

// Use the same interpolation as the hover readout. A fitted peak can sit between
// two bands, and a tracked frequency can leave the visible plot before it expires.
export function spectrumPeakLabels(peaks, bands, db, range) {
  const { minHz, maxHz, yMinDb, yMaxDb } = range;
  return peaks.flatMap((peak) => {
    if (peak.freq < minHz || peak.freq > maxHz) return [];
    const left = rangedFreqToXFrac(peak.freq, minHz, maxHz);
    const level = spectrumHoverValue(db, spectrumHoverSegment(left, bands, minHz, maxHz));
    if (!Number.isFinite(level) || level < yMinDb || level > yMaxDb) return [];
    return [
      {
        key: peak.index,
        left,
        top: spectrumDbToTopFrac(level, range),
        freqLabel: formatSpectrumFreq(peak.freq),
      },
    ];
  });
}

function overlaps(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

// Match panel_layout::Peak::place in the firmware. Only accepted markers
// reserve space. Keep dots on the curve even when the text must move.
export function placeSpectrumPeakMarkers(
  labels,
  { width, height, charWidth, padding, lineHeight, dotSize }
) {
  const accepted = [];
  for (const peak of labels) {
    const w = charWidth * peak.freqLabel.length + padding;
    const h = lineHeight;
    if (w > width || h > height) continue;
    const x = peak.left * width;
    const y = peak.top * height;
    const left = Math.max(0, Math.min(width - w, x - w / 2));
    const top = y - 7 - h < 0 ? y + 7 : y - 7 - h;
    if (top + h > height) continue;
    const label = { x: left, y: top, w, h };
    const dot = { x: x - dotSize / 2, y: y - dotSize / 2, w: dotSize, h: dotSize };
    if (
      accepted.some(
        (p) =>
          overlaps(label, p.label) ||
          overlaps(label, p.dot) ||
          overlaps(dot, p.label) ||
          overlaps(dot, p.dot)
      )
    )
      continue;
    accepted.push({ peak, label, dot });
  }
  return accepted;
}
