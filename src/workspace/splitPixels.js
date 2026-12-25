/**
 * @param {number[]} visibleSizes
 */
export function splitSizing(visibleSizes, pinnedPixels = []) {
  const isPinned = (i) => Number.isFinite(pinnedPixels[i]) && pinnedPixels[i] > 0;
  const fixedSizes = visibleSizes.filter((s, i) => s !== null && !isPinned(i));
  const fixedTotal = fixedSizes.reduce((sum, s) => sum + s, 0);
  const unpinnedCount = visibleSizes.filter((_, i) => !isPinned(i)).length;
  const pinnedTotalPx = pinnedPixels.reduce(
    (sum, px) => (Number.isFinite(px) && px > 0 ? sum + px : sum),
    0
  );
  return {
    fixedTotal,
    normalizeFixed: fixedSizes.length === unpinnedCount || fixedTotal >= 1,
    pinnedTotalPx,
  };
}

export function visibleChildIndices(node, panelsById) {
  return node.children.flatMap((child, i) => (isNodeEmpty(child, panelsById) ? [] : [i]));
}

export function leafTabs(node, panelsById) {
  const tabs = node.tabs.filter((id) => panelsById[id]);
  return { tabs, activeTab: tabs.includes(node.activeTab) ? node.activeTab : tabs[0] };
}

export function isNodeEmpty(node, panelsById) {
  if (node.type === "leaf") return !node.tabs.some((id) => panelsById[id]);
  return node.children.every((child) => isNodeEmpty(child, panelsById));
}

/** The largest pinned size in `dimension` inside `node`, as the desktop's getPinnedSizeForNode. */
export function pinnedSize(node, state, dimension) {
  const sizes = [];
  const collect = (n) => {
    if (n.type === "leaf") {
      for (const id of n.tabs) {
        const size = state.pinnedPanelsById?.[id]?.[dimension];
        if (Number.isFinite(size) && size > 0) sizes.push(size);
      }
      return;
    }
    const consumes =
      (n.direction === "h" && dimension === "width") ||
      (n.direction === "v" && dimension === "height");
    if (!consumes) n.children.forEach(collect);
  };
  collect(node);
  return sizes.length > 0 ? Math.max(...sizes) : null;
}

/**
 * Pixel sizes of a split's visible children along its direction, by the desktop's flex rules.
 * @param {{ sizes: (number | null)[], pinnedPx: (number | null)[], containerPx: number, dividerPx: number }} input
 * @returns {number[]}
 */
export function resolveSplitPixels({ sizes, pinnedPx, containerPx, dividerPx }) {
  const isPinned = (i) => Number.isFinite(pinnedPx[i]) && pinnedPx[i] > 0;
  const { fixedTotal, normalizeFixed, pinnedTotalPx } = splitSizing(sizes, pinnedPx);
  const available = Math.max(0, containerPx - dividerPx * (sizes.length - 1) - pinnedTotalPx);
  const divisor = normalizeFixed && fixedTotal > 0 ? fixedTotal : 1;
  const pixels = sizes.map((s, i) => {
    if (isPinned(i)) return pinnedPx[i];
    if (s === null) return null;
    return (s / divisor) * available;
  });
  const flexible = pixels.filter((px) => px === null).length;
  const used = pixels.reduce((sum, px) => (px === null ? sum : sum + px), 0);
  const share =
    flexible > 0 ? Math.max(0, containerPx - dividerPx * (sizes.length - 1) - used) / flexible : 0;
  return pixels.map((px) => (px === null ? share : Math.max(0, px)));
}
