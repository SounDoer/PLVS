/**
 * Spectrum Peak Markers: which peaks are labelled, and which labels have room. Pure, so any surface
 * that shows a Spectrum (the panel, a device sender) can drive it from its own frames.
 */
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
// Two labels nearer than this, in px, would cover each other.
const PEAK_LABEL_MIN_GAP_X = 72;
const PEAK_LABEL_MIN_GAP_Y = 24;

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
 * @param {{ bands: { fCenter: number }[], db: number[], octaveSmoothing?:string,minHz: number, maxHz: number }} frame
 *   the curve as displayed, and the visible range its peaks must lie in
 */
export function updateSpectrumPeakTracker(tracker, { bands, db, minHz, maxHz, octaveSmoothing }) {
  tracker.detectDb = smoothDbList(tracker.detectDb, db, PEAK_LABEL_DETECT_SMOOTHING_ALPHA);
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

/**
 * The labels that do not crowd an earlier one in a plot of this size. `left` and `top` are
 * fractions of the plot.
 * @param {Array<{ left: number, top: number } & Record<string, any>>} labels
 * @param {number} widthPx
 * @param {number} heightPx
 */
export function uncrowdedPeakMarkers(labels, widthPx, heightPx) {
  return labels.filter(
    (label, index) =>
      !labels
        .slice(0, index)
        .some(
          (previous) =>
            Math.abs(previous.left - label.left) * widthPx < PEAK_LABEL_MIN_GAP_X &&
            Math.abs(previous.top - label.top) * heightPx < PEAK_LABEL_MIN_GAP_Y
        )
  );
}
