/** What a panel shows in place of its content, in the panels and on any other surface. */

export const HISTORY_OFF_MESSAGE = "History Is Off";

// Live timestamps restart with each capture. Allow time for the first
// spectral window without treating it as missing data in a recorded view.
export function waitingForLiveBands(liveElapsedMs) {
  return Number.isFinite(liveElapsedMs) && liveElapsedMs < 1000;
}

export const SPATIAL_SCOPE_NO_READINGS = "No channel readings";
export const SPATIAL_SCOPE_NO_DIRECTIONS = "Speaker directions unavailable";
export const SPATIAL_SCOPE_NO_BANDS = "No frequency data at this time";

export function spatialBandNotice(enabled, bands, liveElapsedMs) {
  return enabled && !bands && !waitingForLiveBands(liveElapsedMs)
    ? SPATIAL_SCOPE_NO_BANDS
    : undefined;
}

/** The panel's request key has no history at the selected Snapshot time. */
export const SNAPSHOT_NO_DATA_MESSAGE = "No data for this view at selected time";
/** Stereo Map with a single-channel source. */
export const STEREO_MAP_MONO_MESSAGE = "Mono input — Stereo Map requires a channel pair.";
