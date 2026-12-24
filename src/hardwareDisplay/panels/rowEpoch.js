// Hardware Display purges queued rows and tracks dropped epochs by slot, across both row formats.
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
export function createRowConfigRecovery() {
  const slots = new Map();
  let confirmed = 0;
  return {
    sent({ panel, epoch }, revision) {
      // A retained epoch already on screen survives unrelated Config bursts.
      if (slots.get(panel)?.epoch !== epoch) slots.set(panel, { epoch, revision, behind: false });
    },
    confirm(reported, expected) {
      if (reported == null) return [];
      const replay = [];
      for (const [panel, slot] of slots) {
        if (slot.revision <= confirmed || slot.accepted) continue;
        // Intermediate reports can acknowledge this exact epoch even while
        // the desktop is already preparing a later layout.
        if (reported < slot.revision) slot.behind = true;
        if (reported === slot.revision && !slot.behind) slot.accepted = true;
        if (reported === expected && !slot.accepted) replay.push(panel);
      }
      if (reported === expected) confirmed = reported;
      return replay;
    },
  };
}
