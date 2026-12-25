import { getPanelControls } from "./panelControlInstances.js";
import {
  isNodeEmpty,
  pinnedSize,
  resolveSplitPixels,
  visibleChildIndices,
  leafTabs,
} from "./splitPixels.js";
import { normalizeAxisViewport, AXIS_VIEWPORTS } from "./axisViewports.js";

// Resolve locks in host pixels once. Clients apply these ratios after their local gaps.
// Traverse the shared tree only. Closed panels and Dock slots never enter the view.
export function displayLayout(state, extent) {
  // On a cold start in Dock, use the stored split ratios until a normal
  // workspace has been measured. Dock pixels cannot resolve workspace pins.
  const { width, height, dividerPx } = extent ?? { width: 0, height: 0, dividerPx: 0 };
  const instances = new Map();
  /** @returns {any} */
  function visit(node, w, h, direction = "h") {
    if (!node || isNodeEmpty(node, state.panelsById)) return null;
    if (node.type === "leaf") {
      const { tabs, activeTab } = leafTabs(node, state.panelsById);
      for (const id of tabs) {
        const { moduleId, customTitle } = state.panelsById[id];
        instances.set(id, { id, moduleId, customTitle });
      }
      const pin = tabs.map((id) => state.pinnedPanelsById?.[id]).find(Boolean);
      const cross = direction === "h" ? "height" : "width";
      const extent = direction === "h" ? h : w;
      const crossSize = pin?.[cross];
      const crossRatio =
        extent > 0 && Number.isFinite(crossSize) && crossSize > 0
          ? Math.min(1, crossSize / extent)
          : null;
      return {
        ...(crossRatio != null ? { cross, crossRatio } : {}),
        type: "leaf",
        tabs,
        activeTab,
      };
    }
    const horizontal = node.direction === "h";
    const indices = visibleChildIndices(node, state.panelsById);
    const children = indices.map((i) => node.children[i]);
    if (children.length === 1) return visit(children[0], w, h, direction);
    const sizes = indices.map((i) => node.sizes[i] ?? null);
    if (!extent)
      return {
        type: "split",
        direction: node.direction,
        sizes,
        children: children.map((child) => visit(child, 0, 0, node.direction)),
      };
    const pixels = resolveSplitPixels({
      sizes,
      pinnedPx: children.map((child) => pinnedSize(child, state, horizontal ? "width" : "height")),
      containerPx: horizontal ? w : h,
      dividerPx,
    });
    const sum = pixels.reduce((a, b) => a + b, 0);
    const available = (horizontal ? w : h) - dividerPx * (children.length - 1);
    return {
      // Only a split whose children are all pinned leaves host space unused.
      ...(sum > 0 && sum < available - 0.5 ? { occupied: sum / available } : {}),
      type: "split",
      direction: node.direction,
      sizes: pixels.map((px) => (sum > 0 ? px / sum : 1 / pixels.length)),
      children: children.map((child, i) =>
        horizontal
          ? visit(child, pixels[i], h, node.direction)
          : visit(child, w, pixels[i], node.direction)
      ),
    };
  }
  const tree = visit(state.tree, width, height);
  return {
    tree,
    panelsById: Object.fromEntries(instances),
    panelOrder: state.panelOrder.filter((id) => instances.has(id)),
    panelControlsById: Object.fromEntries(
      [...instances.keys()].map((id) => [id, getPanelControls(state, id)])
    ),
    axisViewports: Object.fromEntries(
      Object.keys(AXIS_VIEWPORTS).map((kind) => [
        kind,
        normalizeAxisViewport(kind, state.axisViewports?.[kind]),
      ])
    ),
  };
}
