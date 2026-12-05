/** @typedef {{ ids: string[], first: number, count: number, progress: number, extent: number }} StatsViewport */

/** @type {Map<string, { owner: HTMLElement, viewport: StatsViewport, key: string }>} */
const viewports = new Map();
const listeners = new Set();
let version = 0;

/** The browser's real viewport, including zoom, interface size, and partial rows at the edges. */
export function measureStatsViewport(list) {
  if (list.clientHeight <= 0) return null;
  const top = list.getBoundingClientRect().top + list.clientTop;
  const bottom = top + list.clientHeight;
  const rows = [...list.querySelectorAll("[data-stats-row]")];
  const fits = (element) => {
    const rect = element?.getBoundingClientRect();
    return (
      rect &&
      rect.width > 0 &&
      rect.height > 0 &&
      rect.top >= top - 0.5 &&
      rect.bottom <= bottom + 0.5
    );
  };
  const complete = rows.flatMap((row, index) =>
    [...row.querySelectorAll("[data-stats-label]")].some(fits) &&
    fits(row.querySelector("[data-stat-value]"))
      ? [index]
      : []
  );
  const range = list.scrollHeight - list.clientHeight;
  return {
    ids: rows.map((row) => row.getAttribute("data-stats-row")),
    first: complete[0] ?? 0,
    count: complete.length,
    progress:
      range > 0 ? Math.round((1000 * Math.min(range, Math.max(0, list.scrollTop))) / range) : 0,
    extent:
      range > 0 ? Math.min(999, Math.round((1000 * list.clientHeight) / list.scrollHeight)) : 1000,
  };
}

/** @param {string} panelId @param {HTMLElement} owner @param {StatsViewport} viewport */
export function publishStatsViewport(panelId, owner, viewport) {
  const key = JSON.stringify(viewport);
  const previous = viewports.get(panelId);
  if (previous?.owner === owner && previous.key === key) return;
  viewports.set(panelId, { owner, viewport, key });
  version++;
  listeners.forEach((listener) => listener());
}

export function forgetStatsViewport(panelId, owner) {
  if (viewports.get(panelId)?.owner !== owner) return;
  viewports.delete(panelId);
  version++;
  listeners.forEach((listener) => listener());
}

export function getStatsViewport(panelId) {
  return viewports.get(panelId)?.viewport ?? null;
}

export function statsViewportVersion() {
  return version;
}

export function subscribeStatsViewport(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
