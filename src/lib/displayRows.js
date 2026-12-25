// Only owners can publish a revision. FrameWire rows are read-only after
// delivery. A mutable Hold publishes again when any stored sample changes.
// Keep no reference to the row or its enclosing IPC buffer in consumers.
const revisions = new WeakMap();
let next = 0;

export function markDisplayRow(row) {
  revisions.set(row, ++next);
}

export function displayRowRevision(row) {
  return revisions.get(row);
}

// Grids also arrive as plain unversioned arrays from File and previews.
// Preserve the full comparison for those and for periodic grid resends.
export function saveGrid(centers) {
  return { centers: Array.from(centers), revision: displayRowRevision(centers) };
}

export function matchesGrid(saved, centers) {
  if (!saved || saved.centers.length !== centers.length) return false;
  const revision = displayRowRevision(centers);
  if (revision !== undefined && saved.revision === revision) return true;
  if (!saved.centers.every((hz, i) => hz === centers[i])) return false;
  saved.revision = revision;
  return true;
}
