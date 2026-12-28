import { interfaceScale } from "../../preferences/interfaceScale.js";
import { normalizeInterfaceSize } from "../../settings/defaults.js";

// Historic firmware only carries the bitmap faces in this table.
/** @type {Record<string, [number, number, number, number, number, number, number]>} */
const LEGACY_SIZES = {
  small: [11, 11, 12, 13, 12, 16, 24],
  default: [12, 12, 13, 14, 13, 18, 24],
  large: [14, 14, 15, 16, 15, 21, 28],
  "extra-large": [16, 16, 17, 18, 17, 24, 32],
};
/**
 * @param {string} size
 * @param {import("../protocol/capabilities.js").DeviceDisplay} [display]
 * @returns {[number,number,number,number,number,number,number]}
 */
export function deviceInterfaceSize(size, display) {
  if (!display?.sharedTypography) return LEGACY_SIZES[normalizeInterfaceSize(size)];
  const { fontS, fontM, fontL, heightS } = interfaceScale(size);
  // Pre-dashboard firmware rejects the entire tuple, including the Header height,
  // if either the control or metric annotation font exceeds 17 px.
  const control = display.dashboard ? fontM : Math.min(fontM, 17);
  return [fontS, fontS, control, fontM, control, fontL, heightS];
}

/**
 * Apply the P4 size-dependent insets to the base geometry reported in Hello.
 * Fixed display margins and its minimum touch height are already reflected in that geometry.
 * @param {import("../protocol/capabilities.js").DeviceDisplay} display
 * @param {string} size
 * @param {number[] | null} [dashboard]
 * @returns {import("../protocol/capabilities.js").DeviceDisplay}
 */
export function displayWithInterfaceSize(display, size, dashboard = null) {
  if (!display.followsInterfaceSize) return display;
  const [axis, , , , , , controlHeight] = deviceInterfaceSize(size, display);
  // Hello describes the legacy 48 px Header and gap. Recover the inset
  // canvas once, then reserve only the rows negotiated in this Config.
  let height = display.body.height - (controlHeight - 24);
  if (display.dashboard && dashboard) {
    const [flags, bar, summary] = dashboard;
    height =
      display.body.height + 52 - (flags & 1 ? 0 : 2 * (bar + 4)) - (summary ? summary + 4 : 0);
  }
  const chartRail = (size) => Math.max(20, Math.round(size * 1.65));
  const rowSize = (size) => Math.max(13, Math.round(size * 1.15));
  // A negotiated plot start is absolute. Earlier displays size the rail from the axis font.
  const chartStart = display.acceptsChartStart ? interfaceScale(size).chartStart : null;
  const railDelta = chartRail(axis) - chartRail(12);
  const rowDelta = rowSize(axis) - rowSize(12);
  const scaled = ([left, top, right, bottom], bottomDelta = rowDelta) =>
    /** @type {import("../protocol/capabilities.js").Insets} */ ([
      chartStart ?? left + railDelta,
      top,
      right,
      bottom + bottomDelta,
    ]);
  const { chart, chartWithTopInset, meterVertical, meterHorizontal } = display.insets;
  return {
    ...display,
    body: { ...display.body, height },
    insets: {
      chart: scaled(chart),
      ...(chartWithTopInset && { chartWithTopInset: scaled(chartWithTopInset) }),
      meterVertical: scaled(meterVertical, axis - 12),
      meterHorizontal: scaled(meterHorizontal),
    },
  };
}
