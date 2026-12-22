/// Which metrics the active profile needs but Stats is not currently showing, and how to fix it.
///
/// The user-facing story is only "some required stats are not shown". Some of these ids happen to
/// be dialogue rows, and showing those is already what drives the dialogue/VAD path -- that stays
/// an implementation detail here and must not leak into copy (see the design doc, §Missing stats).

import { watchedMetricIds } from "./loudnessProfileCatalog.js";

/// Keep profile order. A rule can request a row before it has a threshold to evaluate.
/**
 * @param {string[]} statsVisibleIds
 */
export function listMissingPreferredMetrics(document, statsVisibleIds) {
  if (!document) return [];
  const visible = new Set(statsVisibleIds ?? []);
  return watchedMetricIds(document).filter((id) => !visible.has(id));
}

/// Appends the missing ids, preserving the order of what is already shown. Append-only: the user
/// arranged those rows, so fulfilling a profile's needs must never reorder or remove them.
/**
 * @param {string[]} statsVisibleIds
 */
export function planShowMissing(statsVisibleIds, missingIds) {
  const visible = statsVisibleIds ?? [];
  const seen = new Set(visible);
  const additions = (missingIds ?? []).filter((id) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  if (additions.length === 0) return visible;
  return [...visible, ...additions];
}
