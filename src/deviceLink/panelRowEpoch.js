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
