/** @typedef {{ ids: string[], first: number, count: number, progress: number, extent: number }} StatsViewport */

/** @type {Map<string, { owner: HTMLElement, viewport: StatsViewport, key: string, range: number, height: number, top: number }>} */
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

/**
 * The shared position survives a zero scroll range. Read back the actual pixel offset after
 * writing it so a rounded browser scroll event cannot echo a different position to the display.
 * @param {string} panelId
 * @param {HTMLElement} owner
 * @param {number} [requested]
 * @param {boolean} [observedResize] A row can resize without changing the rounded scroll range.
 */
export function publishStatsViewport(panelId, owner, requested, observedResize = false) {
  const previous = viewports.get(panelId);
  if (owner.clientHeight <= 0) {
    // A minimized Workbench may have no measurable layout. Keep the last row metadata
    // and force a fresh pixel projection when the same list becomes measurable again.
    if (previous?.owner === owner) {
      const progress = requested ?? previous.viewport.progress;
      saveViewport(panelId, owner, { ...previous.viewport, progress }, -1);
    }
    return;
  }
  const range = Math.max(0, owner.scrollHeight - owner.clientHeight);
  const height = owner.getBoundingClientRect().height;
  const resized = observedResize || previous?.range !== range || previous?.height !== height;
  // Resize and scroll can share a frame. Preserve the fraction only for an unchanged
  // offset, a browser clamp, or a list returning from an unmeasurable layout.
  let progress = requested;
  if (progress === undefined && previous?.owner === owner) {
    const top = owner.scrollTop;
    if (previous.range < 0 || !range || previous.top === top) {
      progress = previous.viewport.progress;
    } else if (resized && previous.top > top && Math.abs(top - range) <= 1) {
      // Only the browser knows the fractional maximum. If the old offset still
      // clamps to this exact pixel, reproject. Otherwise keep the user's scroll.
      owner.scrollTop = previous.top;
      if (owner.scrollTop === top) progress = previous.viewport.progress;
      else owner.scrollTop = top;
    }
  }
  if (
    progress === undefined &&
    range &&
    owner.scrollTop > 0 &&
    owner.scrollTop < range &&
    range - owner.scrollTop <= 1
  ) {
    // An actual desktop endpoint can fall just below the rounded CSS range.
    const top = owner.scrollTop;
    owner.scrollTop = range + 1;
    if (owner.scrollTop === top) progress = 1000;
    else owner.scrollTop = top;
  }
  if (progress !== undefined && range && (requested !== undefined || resized)) {
    owner.scrollTop = progress === 1000 ? range + 1 : (range * progress) / 1000;
  }
  const viewport = measureStatsViewport(owner);
  if (!viewport) return;
  if (progress !== undefined) viewport.progress = progress;
  saveViewport(panelId, owner, viewport, range, height);
}

function saveViewport(panelId, owner, viewport, range, height = 0) {
  const previous = viewports.get(panelId);
  const key = JSON.stringify(viewport);
  viewports.set(panelId, { owner, viewport, key, range, height, top: owner.scrollTop });
  if (previous?.owner === owner && previous.key === key) return;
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

/** Apply a validated display gesture to the mounted list only. */
export function scrollStatsFromDisplay(panelId, progress) {
  const entry = viewports.get(panelId);
  if (entry) publishStatsViewport(panelId, entry.owner, progress);
}
