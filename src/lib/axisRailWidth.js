import { useEffect, useId, useMemo } from "react";

/**
 * Channel names in the shared `--ui-chart-y-axis-rail-w` column report their widest name here.
 * The column has a fixed width that fits every value label; a name may also borrow the panel's
 * left padding, and only a wider one (such as `Ch64`) widens the column, for the whole window, so
 * every chart keeps one left edge. Value axes never report: their labels change while zooming.
 */
export const AXIS_RAIL_CONTENT_VAR = "--ui-chart-y-axis-rail-content";

// Rounding absorbs sub-pixel text metrics without widening the rail by a pixel each time.
const ROUNDING_PX = 1 / 64;

/** @type {Map<string, number>} */
const reports = new Map();
/** @type {string | null} */
let applied = null;

function apply() {
  if (typeof document === "undefined") return;
  let widest = 0;
  for (const width of reports.values()) widest = Math.max(widest, width);
  const value = reports.size > 0 ? `${Math.max(0, Math.ceil(widest - ROUNDING_PX))}px` : null;
  if (value === applied) return;
  applied = value;
  const style = document.documentElement.style;
  if (value === null) style.removeProperty(AXIS_RAIL_CONTENT_VAR);
  else style.setProperty(AXIS_RAIL_CONTENT_VAR, value);
}

/**
 * @param {string} id
 * @param {number} width The widest label, in CSS px.
 */
export function reportAxisRailWidth(id, width) {
  const next = Number.isFinite(width) && width > 0 ? width : 0;
  if (reports.get(id) === next) return;
  reports.set(id, next);
  apply();
}

/** @param {string} id */
export function withdrawAxisRailWidth(id) {
  if (!reports.delete(id)) return;
  apply();
}

/** For tests: forget every report. */
export function resetAxisRailWidths() {
  reports.clear();
  apply();
}

/** @param {Iterable<Element>} labels */
export function widestLabel(labels) {
  let widest = 0;
  for (const label of labels) widest = Math.max(widest, label.getBoundingClientRect().width);
  return widest;
}

/**
 * One rail's reporter: `report(width)` with each measurement, `withdraw()` when the rail leaves the
 * shared column. Unmounting withdraws.
 */
export function useAxisRailWidthReport() {
  const id = useId();
  const reporter = useMemo(
    () => ({
      /** @param {number} width */
      report: (width) => reportAxisRailWidth(id, width),
      withdraw: () => withdrawAxisRailWidth(id),
    }),
    [id]
  );
  useEffect(() => reporter.withdraw, [reporter]);
  return reporter;
}
