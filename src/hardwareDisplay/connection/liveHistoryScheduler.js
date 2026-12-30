// The reader mutates retained histories before publishing. Use only
// the buffers already installed on this connection. Changes of measurement,
// viewport or format must pass through Config and State first.
function canAdvance(current, next, times) {
  const view = current.readerView;
  if (
    !current.running ||
    current.sourceMode !== "live" ||
    current.snapshotActive ||
    next.snapshot ||
    next.stoppedLoudness ||
    next.readerId !== view.readerId ||
    next.version !== view.version ||
    next.display !== view.display ||
    next.intake !== view.intake ||
    next.boundary.streamId == null ||
    next.boundary.streamId !== view.boundary.streamId ||
    next.boundary.resetVersion !== view.boundary.resetVersion ||
    next.boundary.measurementId !== view.boundary.measurementId
  )
    return false;
  for (const { requested } of times.values()) if (requested?.offsetSec > 0) return false;
  const history = next.intake.displayHistory ?? next.intake;
  return (
    history.getLoudnessHistory() === current.histSourceList &&
    history.getWaveformBlocks() === current.waveformBlocks &&
    history.getVisualWaveformHist() === current.visualWaveformHist
  );
}

// One scheduler per USB connection. Consume steady Live publications
// directly and let the React effect handle transitions and any trailing
// publication that arrived inside the interval. Neither path waits for paint.
export function createLiveHistoryScheduler(panelInterval, fastInterval) {
  let lastPanel = -Infinity;
  let lastWaveform = -Infinity;
  const handled = new WeakMap();
  return {
    advance({ next, current, times, panels, fastWaveform, sendHistory, sendRows }) {
      const now = performance.now();
      const regular = now - lastPanel >= panelInterval;
      if (!regular && !(fastWaveform && now - lastWaveform >= fastInterval)) return;
      if (!canAdvance(current, next, times)) return;

      if (regular) lastPanel = now;
      lastWaveform = now;
      sendHistory();
      for (const panel of panels) {
        if (panel.moduleId === "waveform" || (regular && panel.moduleId === "spectrogram"))
          sendRows(panel, current);
      }
      handled.set(next, regular);
    },
    handled: (view, moduleId = "waveform") =>
      moduleId === "spectrogram" ? handled.get(view) === true : handled.has(view),
  };
}
