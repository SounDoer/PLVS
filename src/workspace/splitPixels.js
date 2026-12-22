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
  const fixed = sizes.filter((s, i) => s !== null && !isPinned(i));
  const fixedTotal = fixed.reduce((sum, s) => sum + s, 0);
  const unpinnedCount = sizes.filter((_, i) => !isPinned(i)).length;
  const normalizeFixed = fixed.length === unpinnedCount || fixedTotal >= 1;
  const pinnedTotal = pinnedPx.reduce((sum, px, i) => (isPinned(i) ? sum + px : sum), 0);
  const available = Math.max(0, containerPx - dividerPx * (sizes.length - 1) - pinnedTotal);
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
