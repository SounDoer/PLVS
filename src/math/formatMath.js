/**
 * Values outside this range are shown as "-". The negative floor doubles as a
 * display floor: a momentary / short-term reading at or below -100 LUFS is
 * effectively silence, so we collapse it to "-" rather than print a 6-char
 * value that would widen the metric column.
 */
export const METRIC_NEGATIVE_INFINITY_FLOOR = -100;
export const METRIC_POSITIVE_INFINITY_CEIL = 200;

export function isMetricDisplayable(v) {
  return (
    Number.isFinite(v) &&
    v < METRIC_POSITIVE_INFINITY_CEIL &&
    Math.round(v * 10) / 10 > METRIC_NEGATIVE_INFINITY_FLOOR
  );
}

export function fmtMetric(v) {
  if (!isMetricDisplayable(v)) return "-";
  return (Math.round(v * 10) / 10).toFixed(1);
}
/**
 * @param {number} sec
 */
export function fmtSec(sec) {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  return `${m}m${rs ? `${rs}s` : ""}`;
}
