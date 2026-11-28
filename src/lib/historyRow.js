/**
 * Arrays use bracket indexing so a negative index never wraps to the end.
 * @param {number} index
 */
export function rowAt(entries, index) {
  if (!entries) return undefined;
  if (typeof entries.rowAt === "function") return entries.rowAt(index);
  if (typeof entries.at === "function" && !Array.isArray(entries)) return entries.at(index);
  return entries[index];
}

/**
 * Lifetime sequence number of index 0. Ring-backed histories keep counting after they fill, so
 * `sequence + index` is stable for a row for as long as it is retained. Plain arrays start at 0.
 */
export function historyStartSequence(entries) {
  const sequence = entries?.retainedStartSequence;
  return Number.isFinite(sequence) ? sequence : 0;
}
