// One instance per independent view in a Workbench. The owner drops it when
// switching Workbenches or retiring the view. Never key this by Preset ID.
export function createDisplayHoldMemory() {
  let issued = 0;
  let installed = 0;
  let active = null;
  let saved = null;

  return {
    reserve() {
      const ticket = ++issued;
      return {
        install(capture) {
          // Attach can finish out of order. Snapshot a still-connected predecessor
          // before handing over, then ignore its eventual cleanup.
          if (ticket < installed) return null;
          const previous = active ? active() : saved;
          installed = ticket;
          active = capture;
          saved = null;
          return previous;
        },
        release() {
          if (ticket !== installed || !active) return;
          const capture = active;
          active = null;
          saved = capture();
        },
      };
    },
  };
}

export function captureDisplayHolds(intake, boundary, format, stopped = null) {
  if (!format || boundary.measurementId == null) return null;
  // Tracker arrays are mutable, and replacement connections can briefly overlap.
  // Copy the held values and stopped outlines. No slab, delivery channel or page survives here.
  return structuredClone({
    measurementId: boundary.measurementId,
    resetVersion: boundary.resetVersion,
    channels: format.channels,
    sampleRate: format.sampleRate,
    roles: format.roles,
    spectrum: intake.liveSpectrumHolds.saveHolds(),
    panels: intake.livePanelPeaks.saveHolds(),
    levels: intake.peakRuntime.saveHolds(),
    stopped,
  });
}

// Returns the checkpoint's stopped curves, null when nothing compatible was saved.
export function restoreDisplayHolds(saved, intake, boundary, format) {
  if (
    !saved ||
    !format ||
    saved.measurementId !== boundary.measurementId ||
    saved.resetVersion > boundary.resetVersion ||
    saved.channels !== format.channels ||
    saved.sampleRate !== format.sampleRate ||
    JSON.stringify(saved.roles) !== JSON.stringify(format.roles)
  )
    return null;

  const centers = format.centers;
  intake.liveSpectrumHolds.restoreHolds(saved.spectrum, centers);
  intake.livePanelPeaks.restoreHolds(saved.panels, centers);
  if (!(boundary.samplePeakReset > saved.resetVersion))
    intake.peakRuntime.restoreHolds(saved.levels);
  return saved.stopped;
}
