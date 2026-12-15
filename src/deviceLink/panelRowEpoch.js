// Device Link purges queued rows and tracks dropped epochs by slot, across both row formats.
// A replacement must advance even when the previous stream belonged to a different panel type.
let nextEpoch = Math.floor(Date.now() / 1000) % 0x3fffffff;

export function nextPanelRowEpoch() {
  return nextEpoch++;
}
