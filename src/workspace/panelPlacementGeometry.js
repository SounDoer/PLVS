import { visibleChildIndices as visibleIndices } from "./splitPixels.js";
import { UI_PREFERENCES } from "../preferences/data.js";
import { findLeafWithTab } from "./treeUtils.js";

export function workspaceElement() {
  return document.querySelector('[data-visual-capture-surface="workspace"]');
}

export function workspaceDividerPx() {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return rem * UI_PREFERENCES.spaceRem[1];
}

function measureAddBounds() {
  const width = workspaceElement()?.getBoundingClientRect().width;
  const dividerWidth = workspaceDividerPx();
  return { availableWidth: width > 0 ? width - dividerWidth : undefined, dividerWidth };
}

export function measurePlacementGeometry(state) {
  let complete = true;
  const snapshots = Object.keys(state.pinnedPanelsById ?? {}).flatMap((id) => {
    const path = state.tree && findLeafWithTab(state.tree, id);
    if (!path) return [];
    const leaf = document.querySelector(`[data-leaf-path='${JSON.stringify(path)}']`);
    const splits = measurePinSplits(state, path, leaf, "unpin");
    const directions = new Set(
      path.map((_, depth) => getNodeAtPath(state.tree, path.slice(0, depth))?.direction)
    );
    if (
      !leaf ||
      splits.length !== directions.size ||
      splits.some((split) => split.children.some((child) => !(child.sizePx > 0)))
    )
      complete = false;
    return splits.map((snapshot) => ({ ...snapshot, pinId: id }));
  });
  return { bounds: measureAddBounds(), snapshots, complete };
}

function getNodeAtPath(root, path) {
  let node = root;
  for (const idx of path) {
    node = node?.children?.[idx];
  }
  return node ?? null;
}

/**
 * @param {string} dimension
 */
function getMeasuredSize(el, dimension) {
  if (!el) return 0;
  const rect = el.getBoundingClientRect();
  const value = dimension === "width" ? rect.width : rect.height;
  const fallback = dimension === "width" ? el.offsetWidth : el.offsetHeight;
  return value || fallback || 0;
}

export function measurePinSplits(state, path, leafEl, mode) {
  const snapshots = [];
  let childEl = leafEl;
  // A pin locks the panel's width and height. Each dimension is consumed by the
  // nearest ancestor split of the matching direction (nearest h-split for width,
  // nearest v-split for height); ancestors further up in an already-consumed
  // direction are unaffected, so we must not renormalize them — doing so starves
  // their siblings (e.g. collapsing the whole top region under Loudness).
  let consumedH = false;
  let consumedV = false;
  for (let depth = path.length - 1; depth >= 0; depth--) {
    const splitEl = childEl?.parentElement;
    const parentPath = path.slice(0, depth);
    const parentNode = getNodeAtPath(state.tree, parentPath);
    if (!splitEl || parentNode?.type !== "split") break;
    const isH = parentNode.direction === "h";
    childEl = splitEl;
    if (isH ? consumedH : consumedV) continue;
    if (isH) consumedH = true;
    else consumedV = true;
    const childElements = Array.from(splitEl.children).filter(
      (el) => el.hasAttribute("data-leaf") || el.hasAttribute("data-split")
    );
    const visibleChildIndices = visibleIndices(parentNode, state.panelsById);
    snapshots.push({
      path: parentPath,
      childIdx: path[depth],
      mode,
      children: visibleChildIndices.map((childIdx, renderIdx) => {
        const el = childElements[renderIdx];
        return {
          childIdx,
          sizePx: getMeasuredSize(el, isH ? "width" : "height"),
        };
      }),
    });
  }
  return snapshots;
}
