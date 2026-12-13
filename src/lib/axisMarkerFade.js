/**
 * Where a label's centre sits along a y-axis track, in px from the top, for the three ways
 * AxisRail and its readout marker anchor a label: centred on its value, or tucked against the
 * top or bottom edge.
 */
/**
 * Where a label's centre sits along a y-axis track, in px from the top, for the three ways
 * AxisRail and its readout marker anchor a label: centred on its value, or tucked against the
 * top or bottom edge.
 * @param {string} position
 * @param {number} frac
 * @param {number} trackPx
 * @param {number} labelPx
 */
export function axisLabelCenterPx(position, frac, trackPx, labelPx) {
  if (position === "start") return labelPx / 2;
  if (position === "end") return trackPx - labelPx / 2;
  return frac * trackPx;
}

/**
 * Opacity for a tick label sharing its column with a readout marker: 0 while the two boxes touch
 * or overlap, rising linearly to 1 across one tick height of clearance. It is continuous in the
 * marker's position, so a reading that drifts around a tick fades it in and out rather than
 * toggling it.
 */
/**
 * Opacity for a tick label sharing its column with a readout marker: 0 while the two boxes touch
 * or overlap, rising linearly to 1 across one tick height of clearance. It is continuous in the
 * marker's position, so a reading that drifts around a tick fades it in and out rather than
 * toggling it.
 * @param {number} tickCenterPx
 * @param {number} tickPx
 * @param {number} markerCenterPx
 * @param {number} markerPx
 */
export function tickOpacityNearMarker(tickCenterPx, tickPx, markerCenterPx, markerPx) {
  const clearancePx = Math.abs(tickCenterPx - markerCenterPx) - (tickPx + markerPx) / 2;
  return opacityForClearance(clearancePx, tickPx);
}

function opacityForClearance(clearancePx, fontPx) {
  return Math.min(1, Math.max(0, clearancePx / fontPx));
}

// Both the readout and the line are measured from the high end in every orientation.
export const HOLD_HALF_PX = 0.75;

export function readoutOpacityNearHold(peak, range, geometry) {
  if (!peak || !geometry) return 1;
  const { min, max } = range;
  const { length, extent, fontPx } = geometry;
  const held = Math.min(max, peak.line);
  if (!(held > Math.max(min, peak.bar))) return 1;
  const distance = ((max - held) / (max - min)) * length;
  const center = Math.max(HOLD_HALF_PX, Math.min(distance, length - HOLD_HALF_PX));
  return opacityForClearance(center - HOLD_HALF_PX - extent, fontPx);
}
