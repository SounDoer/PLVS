/**
 * The axis ticks each workspace panel is showing, as its own rules chose them for its own axis
 * lengths (`buildAdaptiveDbTicks`, `buildAdaptiveFreqTicks`, `stereoMapYTicks`). The hardware
 * display shows the same ticks; panels publish them here and the device link reads them.
 *
 * Logic only: panels publish through `usePublishPanelAxisTicks`.
 */

/** @typedef {{ v: number, lb: string | number }} AxisTick */
/** @typedef {{ value?: AxisTick[], freq?: AxisTick[] }} PanelAxisTicks */

/** @type {Map<string, { ticks: PanelAxisTicks, key: string }>} */
const ticksByPanel = new Map();
/** @type {Set<() => void>} */
const listeners = new Set();
let version = 0;

function keyOf(ticks) {
  return JSON.stringify([ticks.value ?? null, ticks.freq ?? null]);
}

/**
 * Records the ticks a panel shows; listeners hear only real changes.
 * @param {string} panelId
 * @param {PanelAxisTicks} ticks
 */
export function publishPanelAxisTicks(panelId, ticks) {
  const key = keyOf(ticks);
  if (ticksByPanel.get(panelId)?.key === key) return;
  ticksByPanel.set(panelId, { ticks, key });
  version += 1;
  listeners.forEach((listener) => listener());
}

/** @param {string} panelId */
export function forgetPanelAxisTicks(panelId) {
  if (!ticksByPanel.delete(panelId)) return;
  version += 1;
  listeners.forEach((listener) => listener());
}

/**
 * @param {string} panelId
 * @returns {PanelAxisTicks | null}
 */
export function getPanelAxisTicks(panelId) {
  return ticksByPanel.get(panelId)?.ticks ?? null;
}

/** Changes on every published change, for `useSyncExternalStore`. */
export function panelAxisTicksVersion() {
  return version;
}

/** @param {() => void} listener */
export function subscribePanelAxisTicks(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
