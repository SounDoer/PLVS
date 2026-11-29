/**
 * Translates a PLVS workspace layout into the hardware display's layout tree (device protocol,
 * Config). Pure, so the rules are tested without a device or a rendered workspace.
 *
 * The display mirrors what the desktop shows: each leaf's active tab, the fullscreen panel when
 * there is one, and the split proportions the desktop renders. Those proportions are computed
 * with the desktop's own rules (`getSplitSizingContext` / `getSplitChildStyle` in
 * `src/workspace/SplitLayout.jsx`) in the pixel space of the current window, because pinned
 * panels are sized in pixels and the rest share what is left.
 */

/** Limits assumed for a display that does not report them (firmware before protocol 1.1). */
export const DEFAULT_DEVICE_LIMITS = Object.freeze({ maxPanels: 8, maxNodes: 16, maxChildren: 4 });

function isNodeEmpty(node, panelsById) {
  if (node.type === "leaf") return !node.tabs.some((id) => panelsById[id]);
  return node.children.every((child) => isNodeEmpty(child, panelsById));
}

/** The largest pinned size in `dimension` inside `node`, as the desktop's getPinnedSizeForNode. */
function pinnedSize(node, state, dimension) {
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

/**
 * @typedef {{ panelId: string, moduleId: string, title: string }} DevicePanelRef
 * @typedef {{ panel: number } | { split: "row" | "column", ratios: number[], children: DeviceNode[] }} DeviceNode
 */

/**
 * @param {{
 *   state: { tree: object, panelsById: Record<string, { moduleId: string, customTitle?: string }>, pinnedPanelsById?: object, fullscreenId?: string | null },
 *   width: number,
 *   height: number,
 *   dividerPx: number,
 *   limits?: { maxPanels?: number, maxNodes?: number, maxChildren?: number },
 *   moduleTitle: (moduleId: string) => string,
 * }} input
 * @returns {{ layout: DeviceNode, panels: (DevicePanelRef & { id: number })[] } | { error: string }}
 */
export function buildDeviceLayout({ state, width, height, dividerPx, limits = {}, moduleTitle }) {
  const { maxPanels, maxNodes, maxChildren } = { ...DEFAULT_DEVICE_LIMITS, ...limits };
  const panelsById = state.panelsById ?? {};
  const panels = [];
  let nodes = 0;
  let tooWide = false;

  const addPanel = (panelId) => {
    const instance = panelsById[panelId];
    panels.push({
      id: panels.length + 1,
      panelId,
      moduleId: instance.moduleId,
      title: instance.customTitle?.trim() || moduleTitle(instance.moduleId),
    });
    nodes += 1;
    return { panel: panels.length };
  };

  const walk = (node, w, h) => {
    if (!node || isNodeEmpty(node, panelsById)) return null;
    if (node.type === "leaf") {
      const active = panelsById[node.activeTab]
        ? node.activeTab
        : node.tabs.find((id) => panelsById[id]);
      return addPanel(active);
    }
    const visible = node.children.filter((child) => !isNodeEmpty(child, panelsById));
    if (visible.length === 1) return walk(visible[0], w, h);
    const row = node.direction === "h";
    const dimension = row ? "width" : "height";
    const sizes = node.children
      .map((child, i) => (isNodeEmpty(child, panelsById) ? undefined : (node.sizes?.[i] ?? null)))
      .filter((s) => s !== undefined);
    const pixels = resolveSplitPixels({
      sizes,
      pinnedPx: visible.map((child) => pinnedSize(child, state, dimension)),
      containerPx: row ? w : h,
      dividerPx,
    });
    const total = pixels.reduce((sum, px) => sum + px, 0) || 1;
    if (visible.length > maxChildren) tooWide = true;
    nodes += 1;
    const children = visible.map((child, i) =>
      row ? walk(child, pixels[i], h) : walk(child, w, pixels[i])
    );
    return {
      split: /** @type {"row" | "column"} */ (row ? "row" : "column"),
      ratios: pixels.map((px) => Number((px / total).toFixed(4))),
      children,
    };
  };

  const fullscreen =
    state.fullscreenId && panelsById[state.fullscreenId] ? state.fullscreenId : null;
  const layout = fullscreen ? addPanel(fullscreen) : walk(state.tree, width, height);
  if (!layout) return { error: "This layout has no panels" };
  if (panels.length > maxPanels) {
    return {
      error: `This layout has ${panels.length} panels; this display shows up to ${maxPanels}`,
    };
  }
  if (nodes > maxNodes || tooWide) {
    return { error: "This layout is too complex for this display" };
  }
  return { layout, panels };
}

/** The display's body and gaps (firmware `ui.cpp`: 800×480 screen, 56 px header, 4 px gaps, 8 px margins). */
const DEVICE_BODY_WIDTH = 800 - 4 * 4;
const DEVICE_BODY_HEIGHT = 480 - 56 - 4 * 2;
const DEVICE_GAP = 4;

/**
 * Each panel's frame on the display, by the display's own layout rule (`layoutNode`): a split
 * shares its length along its direction, less the gaps, by ratio, and passes its other length to
 * every child.
 * @param {DeviceNode} layout
 * @returns {Map<number, { width: number, height: number }>} panel id → size in display pixels
 */
export function deviceFrameSizes(layout) {
  const sizes = new Map();
  const walk = (node, width, height) => {
    if ("panel" in node) {
      sizes.set(node.panel, { width, height });
      return;
    }
    const row = node.split === "row";
    const span = (row ? width : height) - DEVICE_GAP * (node.children.length - 1);
    const shares = node.children.map((_, i) => (node.ratios[i] > 0 ? node.ratios[i] : 1));
    const total = shares.reduce((sum, s) => sum + s, 0);
    node.children.forEach((child, i) => {
      const length = (span * shares[i]) / total;
      walk(child, row ? length : width, row ? height : length);
    });
  };
  walk(layout, DEVICE_BODY_WIDTH, DEVICE_BODY_HEIGHT);
  return sizes;
}

/**
 * Each panel's frame width on the display (`deviceFrameSizes`).
 * @param {DeviceNode} layout
 * @returns {Map<number, number>} panel id → width in display pixels
 */
export function deviceFrameWidths(layout) {
  return new Map([...deviceFrameSizes(layout)].map(([id, size]) => [id, size.width]));
}
