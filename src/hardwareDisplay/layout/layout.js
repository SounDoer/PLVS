/**
 * Translates a PLVS workspace layout into the hardware display's layout tree (device protocol,
 * Config). Pure, so the rules are tested without a device or a rendered workspace.
 *
 * The display uses each leaf's active tab in the chosen view, honoring fullscreen when
 * following Desktop and the saved split proportions for an independent Preset. Those proportions are computed
 * with the desktop's own rules (`getSplitSizingContext` / `getSplitChildStyle` in
 * `src/workspace/SplitLayout.jsx`) in the pixel space of the current window, because pinned
 * panels are sized in pixels and the rest share what is left.
 */

import { isNodeEmpty, pinnedSize, resolveSplitPixels } from "../../workspace/splitPixels.js";
export { resolveSplitPixels } from "../../workspace/splitPixels.js";
import { DEFAULT_DISPLAY } from "../protocol/capabilities.js";

/**
 * @typedef {{ panelId: string, moduleId: string, title: string, message?: string }} DevicePanelRef
 *   `message`: why the display cannot draw the panel, shown in its place
 * @typedef {{ panel: number } | { split: "row" | "column", ratios: number[], children: DeviceNode[] }} DeviceNode
 */

/**
 * @param {{
 *   state: { tree: object, panelsById: Record<string, { moduleId: string, customTitle?: string }>, pinnedPanelsById?: object, fullscreenId?: string | null },
 *   width: number,
 *   height: number,
 *   dividerPx: number,
 *   limits?: { maxPanels?: number, maxNodes?: number, maxChildren?: number },
 *   modulePanels?: Record<string, number>,
 *   moduleTitle: (moduleId: string) => string,
 * }} input
 * @returns {{ layout: DeviceNode, panels: (DevicePanelRef & { id: number })[] } | { error: string }}
 */
export function buildDeviceLayout({
  state,
  width,
  height,
  dividerPx,
  limits = {},
  modulePanels = {},
  moduleTitle,
}) {
  const { maxPanels, maxNodes, maxChildren } = { ...DEFAULT_DISPLAY.limits, ...limits };
  const panelsById = state.panelsById ?? {};
  const panels = [];
  let nodes = 0;
  let tooWide = false;

  const addPanel = (panelId) => {
    const instance = panelsById[panelId];
    const most = modulePanels[instance.moduleId] ?? Infinity;
    const before = panels.filter((panel) => panel.moduleId === instance.moduleId).length;
    panels.push({
      id: panels.length + 1,
      panelId,
      moduleId: instance.moduleId,
      title: instance.customTitle?.trim() || moduleTitle(instance.moduleId),
      // Kept in place, as a module it does not draw.
      ...(before >= most
        ? {
            message: `This display supports up to ${most} ${moduleTitle(instance.moduleId)} ${most === 1 ? "panel" : "panels"}.`,
          }
        : {}),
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
  if (!layout) return { error: "No Panels in This Layout" };
  if (panels.length > maxPanels) {
    return {
      error: `Too Many Panels\nThis display supports up to ${maxPanels} ${maxPanels === 1 ? "panel" : "panels"}.`,
    };
  }
  if (nodes > maxNodes || tooWide) {
    return { error: "Layout Too Complex\nChoose a simpler Preset in PLVS." };
  }
  return { layout, panels };
}

/**
 * What a translated layout sends to the display, as one comparable string. Only pinned panels make
 * the ratios depend on the window's size, so a resize changes this only when they do.
 * @param {ReturnType<typeof buildDeviceLayout>} result
 */
export function deviceLayoutSignature(result) {
  return JSON.stringify(result);
}

/**
 * Each panel's frame on the display, by the display's own layout rule (`layoutNode`): a split
 * shares its length along its direction, less the gaps, by ratio, and passes its other length to
 * every child.
 * @param {DeviceNode} layout
 * @param {Pick<import("../protocol/capabilities.js").DeviceDisplay, "body" | "gap">} [display]
 * @returns {Map<number, { width: number, height: number }>} panel id → size in display pixels
 */
export function deviceFrameSizes(layout, display = DEFAULT_DISPLAY) {
  const sizes = new Map();
  const walk = (node, width, height) => {
    if ("panel" in node) {
      sizes.set(node.panel, { width, height });
      return;
    }
    const row = node.split === "row";
    const span = Math.max(0, (row ? width : height) - display.gap * (node.children.length - 1));
    // Firmware stores and adds these ratios in single precision.
    // A pinned child can exhaust the source window. Keep every sibling visible.
    const equal = node.ratios.some((ratio) => !(ratio > 0));
    const shares = node.ratios.map((ratio) => (equal ? 1 : Math.fround(ratio)));
    const total = shares.reduce((sum, share) => Math.fround(sum + share), 0);
    let used = 0;
    node.children.forEach((child, i) => {
      const share = Math.fround(Math.fround(span * shares[i]) / total);
      const length =
        i === node.children.length - 1
          ? span - used
          : Math.min(span - used, Math.trunc(Math.fround(share + 0.5)));
      walk(child, row ? length : width, row ? height : length);
      used += length;
    });
  };
  walk(layout, display.body.width, display.body.height);
  return sizes;
}
