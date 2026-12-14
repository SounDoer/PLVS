// Only release bodies that can rebuild from shared data. Keep split chrome and
// geometry mounted. Other bodies can own measurements, caches or scroll state.
const rebuildable = new Set(["loudness", "waveform", "spatial-scope"]);

export function shouldMountSplitBody(moduleId, fullscreenId) {
  return !fullscreenId || !rebuildable.has(moduleId);
}
