// Device Link purges queued rows and tracks dropped epochs by slot, across both row formats.
// A replacement must advance even when the previous stream belonged to a different panel type.
let nextEpoch = Math.floor(Date.now() / 1000) % 0x3fffffff;

export function nextPanelRowEpoch() {
  return nextEpoch++;
}

// Config can overtake a row or arrive after it. Keep ongoing streams and any
// epoch allocated after this Config, even if its first message got there first.
export function panelRowBoundary(...streams) {
  return { firstNew: nextEpoch, retained: streams.flatMap((stream) => stream.epochs()) };
}

// A capacity placeholder has a Config module but receives no rows. Retire its
// epoch so a restored slot gets a full backfill even when playback is stopped.
export function retainDrawableStreams(drawable, spectrogram, waveform) {
  const ids = (moduleId) =>
    drawable.filter((panel) => panel.moduleId === moduleId).map(({ id }) => id);
  spectrogram.keep(ids("spectrogram"));
  waveform.keep(ids("waveform"));
}

// Rows may have landed under an old layout while Rust retried a lost Config.
// Replay once the receiver confirms the current layout, even for a still window.
export function createRowConfigRecovery(confirmed = 0) {
  let behind = false;
  return (reported, expected) => {
    if (reported == null) return false;
    if (reported !== expected) {
      behind = true;
      return false;
    }
    // A later Config can retain an epoch established under a lost Config
    // before the next status arrives. A matching latest revision hides that loss.
    const recovered = behind || reported > confirmed + 1;
    confirmed = reported;
    behind = false;
    return recovered;
  };
}
