import {
  createSpectrumPeakTracker,
  updateSpectrumPeakTracker,
} from "../math/spectrumPeakMarkers.js";
import { applySpectrumTilt, spectrumTiltOffsets } from "../math/spectrumMath.js";

// File history is append-only. Retain one recent checkpoint per setting, not
// a tracker per panel ever opened. Weak keys let the recording retire normally.
const checkpoints = new WeakMap();
const MAX_SETTINGS_PER_HISTORY = 8;

function remember(rows, settings, start, length, tracker) {
  let recent = checkpoints.get(rows);
  if (!recent) {
    recent = new Map();
    checkpoints.set(rows, recent);
  }
  recent.delete(settings);
  // updateSpectrumPeakTracker replaces both arrays on every step. Never
  // share its mutable tracker object between views.
  recent.set(settings, { start, length, ...tracker });
  if (recent.size > MAX_SETTINGS_PER_HISTORY) recent.delete(recent.keys().next().value);
}

export function fileMarkerCursor(intake, { key, min, max, tilt, octaveSmoothing }) {
  const settings = JSON.stringify([min, max, tilt, octaveSmoothing]);
  const history = () => intake.getSpectrogramSnapsForKey(key);
  let source, start, offsets, tracker;
  let length = 0;
  let caughtUp = false;

  function current(rows) {
    return source === rows && start === rows.retainedStartSequence && length <= rows.length;
  }

  function resume(rows) {
    if (!current(rows)) {
      source = rows;
      start = rows.retainedStartSequence;
      offsets = undefined;
      tracker = createSpectrumPeakTracker();
      length = 0;
      caughtUp = false;
    }
    const saved = checkpoints.get(rows)?.get(settings);
    if (saved && saved.start === start && saved.length > length && saved.length <= rows.length) {
      tracker = { detectDb: saved.detectDb, peaks: saved.peaks };
      length = saved.length;
      caughtUp ||= length === rows.length;
    }
  }

  function advance(yieldNow) {
    const rows = history();
    resume(rows);
    if (length === rows.length) return true;
    const bands = rows.bands;
    if (offsets === undefined)
      offsets = spectrumTiltOffsets(
        bands.map((b) => b.fCenter),
        tilt
      );
    while (length < rows.length) {
      const row = rows.rowAt(length++);
      const db = new Array(bands.length);
      // Match row.dbList's Float32 precision without decoding a temporary
      // typed array and converting it back to a JS array on every step.
      for (let i = 0; i < db.length; i++) db[i] = Math.fround(row.dbAt(i));
      updateSpectrumPeakTracker(tracker, {
        bands,
        db: applySpectrumTilt(db, offsets),
        minHz: min,
        maxHz: max,
        octaveSmoothing,
      });
      if (length % 16 === 0 && yieldNow()) break;
    }
    remember(rows, settings, start, length, tracker);
    if (length < rows.length) return false;
    caughtUp = true;
    return true;
  }

  return {
    advance,
    pending() {
      const rows = history();
      return !current(rows) || length !== rows.length;
    },
    read() {
      const rows = history();
      // Another panel can be yielding during its first pass. A matching
      // completed checkpoint is already displayable without scanning a row.
      if (!current(rows) || !caughtUp) resume(rows);
      return caughtUp ? tracker : undefined;
    },
  };
}
