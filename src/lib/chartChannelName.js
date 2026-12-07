/**
 * A channel's name on a chart. A numbered channel shows only its number (`12` for `Ch 12`), so
 * every name fits the fixed label rail; the full name stays available on hover. Role names (`L`,
 * `LFE`, `Ltf`, ...) are unchanged. The Hardware Display receives the same names.
 * @param {string} name
 */
export function chartChannelName(name) {
  return name.replace(/^Ch (\d+)$/, "$1");
}
