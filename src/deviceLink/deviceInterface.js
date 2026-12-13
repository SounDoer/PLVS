import { UI_PREFERENCES, resolveInterfacePreferences } from "../uiPreferences.js";

/** The desktop's text roles and control height, in the order used by Config. */
export function deviceInterfaceSize(size) {
  const { typography, layout } = resolveInterfacePreferences(UI_PREFERENCES, size);
  const { axis, status, control, display, metricMeta, metricValue } = typography.sizesPx;
  return /** @type {[number, number, number, number, number, number, number]} */ ([
    axis,
    status,
    control,
    display,
    metricMeta,
    metricValue,
    layout.control.heightPx,
  ]);
}

/**
 * Apply the P4 size-dependent insets to the base geometry reported in Hello.
 * Fixed display margins and its minimum touch height are already reflected in that geometry.
 * @param {import("./deviceDisplay.js").DeviceDisplay} display
 * @param {ReturnType<typeof deviceInterfaceSize>} sizes
 * @returns {import("./deviceDisplay.js").DeviceDisplay}
 */
export function displayWithInterfaceSize(display, sizes) {
  if (!display.followsInterfaceSize) return display;
  const [axis, , , , , , controlHeight] = sizes;
  const chartRail = (size) => Math.max(20, Math.round(size * 1.65));
  const rowSize = (size) => Math.max(13, Math.round(size * 1.15));
  const railDelta = chartRail(axis) - chartRail(12);
  const rowDelta = rowSize(axis) - rowSize(12);
  const scaled = ([left, top, right, bottom], bottomDelta = rowDelta) =>
    /** @type {import("./deviceDisplay.js").Insets} */ ([
      left + railDelta,
      top,
      right,
      bottom + bottomDelta,
    ]);
  const { chart, chartWithTopInset, meterVertical, meterHorizontal } = display.insets;
  return {
    ...display,
    body: { ...display.body, height: display.body.height - (controlHeight - 24) },
    insets: {
      chart: scaled(chart),
      ...(chartWithTopInset && { chartWithTopInset: scaled(chartWithTopInset) }),
      meterVertical: scaled(meterVertical, axis - 12),
      meterHorizontal: scaled(meterHorizontal),
    },
    label: {
      charWidth: Math.round((display.label.charWidth * axis) / 12),
      lineHeight: axis + Math.ceil(axis / 4),
    },
  };
}
