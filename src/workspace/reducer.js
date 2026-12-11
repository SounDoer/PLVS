/** @import { WorkspaceState, DropTarget, TreeNode, SplitNode, LeafNode } from './types.js' */
import {
  createDefaultPanelControls,
  normalizePanelControlsById,
  updatePanelControlsById,
} from "./panelControlInstances.js";
import { createPanel, resolvePanelDisplayName, trimCustomTitle } from "./panelInstances.js";
import { findLeafWithTab, insertLeaf, removeTab, updateNode } from "./treeUtils.js";
import { MODULE_CATALOG } from "./moduleCatalog.js";
import { DEFAULT_WORKSPACE_STATE } from "./constants.js";
import {
  AXIS_VIEWPORTS,
  countLinkedParticipants,
  normalizeAxisViewport,
  normalizeAxisViewportsState,
  readLocalRange,
  writeLocalRange,
} from "./axisViewports.js";

// A freshly added panel takes a modest slice of the existing layout instead of an even 50/50
// split, so the whole pre-existing tree doesn't collapse to half its size on every add.
const NEW_PANEL_SPLIT_SIZE = 0.3;

// ---------------------------------------------------------------------------
// MOVE_TAB helpers
// ---------------------------------------------------------------------------

/**
 * After removeTab changes the tree, the original targetPath from the drop
 * event may be stale. We re-anchor by finding a known tab in the target leaf.
 *
 * @param {TreeNode} tree  Tree after removeTab
 * @param {string} anchorTab  A tab we know was in the target leaf
 * @param {number[]} fallbackPath  Original path (used if anchor not found)
 * @returns {number[]}
 */
function resolveTargetPath(tree, anchorTab, fallbackPath) {
  if (!anchorTab) return fallbackPath;
  const found = findLeafWithTab(tree, anchorTab);
  return found ?? fallbackPath;
}

/**
 * @param {number[]} path
 */
function isPathValid(root, path) {
  let node = root;
  for (const idx of path) {
    if (!node?.children) return false;
    node = node.children[idx];
  }
  return node != null;
}

export function normalizePinnedPanelsById(panelsById, pinnedPanelsById) {
  if (!pinnedPanelsById || typeof pinnedPanelsById !== "object") return {};
  return Object.fromEntries(
    Object.entries(pinnedPanelsById)
      .filter(([id, size]) => {
        if (!panelsById[id]) return false;
        return Number.isFinite(size?.width) && Number.isFinite(size?.height);
      })
      .map(([id, size]) => [
        id,
        {
          width: Math.max(0, size.width),
          height: Math.max(0, size.height),
        },
      ])
  );
}

/**
 * @param {string} dimension
 */
function getPinnedPanelIdsInNode(node, pinnedPanelsById, dimension) {
  if (!node || !pinnedPanelsById) return [];
  if (node.type === "leaf") return node.tabs.filter((id) => pinnedPanelsById[id]);
  // A pinned panel's height is owned by its nearest enclosing v-split (width by
  // its nearest h-split). When a resize changes this node's size along `dimension`,
  // a pinned panel nested past a same-direction split keeps its own pinned size and
  // must not be rewritten — otherwise dragging an outer divider stretches the pin to
  // the whole region and collapses its sibling.
  const consumesDimension =
    (node.direction === "h" && dimension === "width") ||
    (node.direction === "v" && dimension === "height");
  if (consumesDimension) return [];
  return node.children.flatMap((child) =>
    getPinnedPanelIdsInNode(child, pinnedPanelsById, dimension)
  );
}

// Horizontal siblings consume width side by side. Stacked slots and tabs share a width.
function minimumLayoutWidth(node, pins, dividerWidth, panels) {
  if (!node) return 0;
  if (node.type === "leaf") {
    return Math.max(
      0,
      ...node.tabs.map(
        (id) => pins[id]?.width ?? MODULE_CATALOG[panels[id]?.moduleId]?.minWidth ?? 0
      )
    );
  }
  const widths = node.children.map((child) =>
    minimumLayoutWidth(child, pins, dividerWidth, panels)
  );
  if (node.direction === "v") return Math.max(0, ...widths);
  // Fixed shares divide the space left after pixel pins and dividers. Each fluid
  // child receives an equal part of the remainder, as in SplitLayout.
  const fixed = node.children.map((child) => getPinnedSizeInNode(child, pins, "width"));
  let fixedPixels = 0;
  let totalShare = 0;
  let fluidCount = 0;
  for (const [i, px] of fixed.entries()) {
    if (px) {
      if (px < widths[i]) return Infinity;
      fixedPixels += px;
    } else if (node.sizes[i] === null) fluidCount++;
    else totalShare += node.sizes[i];
  }
  const divisor = fluidCount ? Math.max(1, totalShare) : totalShare;
  const fluidShare = fluidCount ? Math.max(0, 1 - totalShare) / fluidCount : 0;
  let flexibleWidth = 0;
  for (const [i, width] of widths.entries()) {
    if (fixed[i] || width === 0) continue;
    const share = node.sizes[i] === null ? fluidShare : node.sizes[i] / divisor;
    flexibleWidth = Math.max(flexibleWidth, share > 0 ? width / share : Infinity);
  }
  return fixedPixels + flexibleWidth + (widths.length - 1) * dividerWidth;
}

function treeAfterPinRelease(state, pins, snapshots) {
  return snapshots
    .filter((snapshot) => !pins[snapshot.pinId])
    .reduce(
      (tree, snapshot) =>
        updateNode(tree, snapshot.path, (/** @type {SplitNode} */ node) => ({
          ...node,
          sizes: applyResizeSnapshotToSizes(
            node.sizes,
            node,
            pins,
            node.direction === "h" ? "width" : "height",
            snapshot.children
          ),
        })),
      state.tree
    );
}

function roomForRightPanel(state, pins, availableWidth, dividerWidth) {
  const required = minimumLayoutWidth(state.tree, pins, dividerWidth, state.panelsById);
  // Once wrapped, a pin inherited through a vertical stack fixes the entire old column.
  const fixed = getPinnedSizeInNode(state.tree, pins, "width");
  if (fixed && fixed < required) return 0;
  return availableWidth - required;
}

function getPinnedSizeInNode(node, pinnedPanelsById, dimension) {
  const ids = getPinnedPanelIdsInNode(node, pinnedPanelsById, dimension);
  const sizes = ids
    .map((id) => pinnedPanelsById[id]?.[dimension])
    .filter((size) => Number.isFinite(size) && size > 0);
  return sizes.length > 0 ? Math.max(...sizes) : null;
}

/**
 * @param {string} dimension
 */
function updatePinnedDimensionForNode(pinnedPanelsById, node, dimension, px) {
  if (!Number.isFinite(px)) return pinnedPanelsById;
  const ids = getPinnedPanelIdsInNode(node, pinnedPanelsById, dimension);
  if (ids.length === 0) return pinnedPanelsById;
  const next = { ...pinnedPanelsById };
  for (const id of ids) {
    next[id] = { ...next[id], [dimension]: Math.max(0, px) };
  }
  return next;
}

/**
 * @param {number[]} sizes
 * @param {string} dimension
 */
function applyResizeSnapshotToSizes(sizes, node, pinnedPanelsById, dimension, childSizesPx) {
  if (!Array.isArray(childSizesPx)) return sizes;
  const visibleChildren = childSizesPx.filter(
    (child) => Number.isInteger(child?.childIdx) && Number.isFinite(child?.sizePx)
  );
  const contentPx = visibleChildren.reduce((sum, child) => sum + Math.max(0, child.sizePx), 0);
  if (contentPx <= 0) return sizes;

  const pinnedTotalPx = visibleChildren.reduce((sum, child) => {
    const pinnedPx = getPinnedSizeInNode(
      node.children[child.childIdx],
      pinnedPanelsById,
      dimension
    );
    return Number.isFinite(pinnedPx) && pinnedPx > 0 ? sum + pinnedPx : sum;
  }, 0);
  const availablePx = contentPx - pinnedTotalPx;
  if (availablePx <= 0) return sizes;

  const nextSizes = [...sizes];
  for (const child of visibleChildren) {
    if (child.childIdx < 0 || child.childIdx >= nextSizes.length) continue;
    const pinnedPx = getPinnedSizeInNode(
      node.children[child.childIdx],
      pinnedPanelsById,
      dimension
    );
    if (Number.isFinite(pinnedPx) && pinnedPx > 0) {
      nextSizes[child.childIdx] = node.sizes[child.childIdx];
      continue;
    }
    nextSizes[child.childIdx] = Math.max(0, child.sizePx) / availablePx;
  }
  return nextSizes;
}

function applySplitSnapshots(tree, splitSnapshots) {
  if (!tree || !Array.isArray(splitSnapshots)) return tree;
  return splitSnapshots.reduce((nextTree, snapshot) => {
    const { path, childIdx, mode, children } = snapshot ?? {};
    if (!Array.isArray(path) || !Array.isArray(children)) return nextTree;
    const visibleChildren = children.filter(
      (child) => Number.isInteger(child?.childIdx) && Number.isFinite(child?.sizePx)
    );
    const contentPx = visibleChildren.reduce((sum, child) => sum + child.sizePx, 0);
    if (contentPx <= 0) return nextTree;
    return updateNode(nextTree, path, (node) => {
      if (node.type !== "split") return node;
      const sizes = [...node.sizes];
      const pinnedSizePx =
        mode === "pin" ? visibleChildren.find((child) => child.childIdx === childIdx)?.sizePx : 0;
      const availablePx = Math.max(0, contentPx - (pinnedSizePx ?? 0));
      for (const child of visibleChildren) {
        if (child.childIdx < 0 || child.childIdx >= sizes.length) continue;
        if (mode === "pin" && child.childIdx === childIdx) continue;
        const divisor = mode === "pin" ? availablePx : contentPx;
        if (divisor <= 0) continue;
        sizes[child.childIdx] = Math.max(0, child.sizePx / divisor);
      }
      return { ...node, sizes };
    });
  }, tree);
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

/**
 * @param {WorkspaceState} state
 * @param {{ type: string, payload?: any }} action
 * @returns {WorkspaceState}
 */
export function workspaceReducer(state, action) {
  const next = reduceWorkspace(state, action);
  if (
    state.placementNotice &&
    next.placementNotice === state.placementNotice &&
    (next.tree !== state.tree ||
      next.panelsById !== state.panelsById ||
      next.pinnedPanelsById !== state.pinnedPanelsById)
  ) {
    return { ...next, placementNotice: null };
  }
  return next;
}

function blockedEdge(state, drop) {
  if (drop.zone === "tabs") return null;
  let node = state.tree;
  for (const index of drop.targetPath) node = node?.children?.[index];
  return node?.tabs?.find((id) => state.pinnedPanelsById?.[id]);
}

function insufficientPlacementSpace(state, moduleId) {
  return {
    ...state,
    placementNotice: {
      ids: [],
      moduleId: null,
      text: `${MODULE_CATALOG[moduleId].title} Not Added · Insufficient Space`,
      details: "Widen the window or adjust the existing layout before adding a panel.",
    },
  };
}

function placementBlocked(state, ids, title, verb, moduleId = null, bounds = undefined) {
  const names = ids.map((id) => resolvePanelDisplayName(state, id)).join(", ");
  return {
    ...state,
    placementNotice: {
      ids,
      moduleId,
      bounds,
      text: `${title} Not ${verb} · ${names} Pinned`,
      details: moduleId
        ? `Unpin ${names} to make room for ${title} on the right.`
        : "Drop on the tab bar, or unpin the panel to split its space.",
      ...(moduleId && { actionLabel: `Unpin and Add ${title}` }),
    },
  };
}

function reduceWorkspace(state, action) {
  switch (action.type) {
    case "SET_TREE":
      return { ...state, tree: action.payload.tree };

    case "RESIZE_CHILDREN": {
      if (!state.tree) return state;
      const {
        path,
        aboveIdx,
        belowIdx,
        aboveSize,
        belowSize,
        direction,
        abovePx,
        belowPx,
        childSizesPx,
      } = action.payload;
      const actualBelowIdx = belowIdx ?? aboveIdx + 1;
      let pinnedPanelsById = state.pinnedPanelsById ?? {};
      const newTree = updateNode(state.tree, path, (/** @type {SplitNode} */ node) => {
        const sizes = [...node.sizes];
        sizes[aboveIdx] = aboveSize;
        sizes[actualBelowIdx] = belowSize;
        if (direction === "h" || direction === "v") {
          const dimension = direction === "h" ? "width" : "height";
          pinnedPanelsById = updatePinnedDimensionForNode(
            pinnedPanelsById,
            node.children[aboveIdx],
            dimension,
            abovePx
          );
          pinnedPanelsById = updatePinnedDimensionForNode(
            pinnedPanelsById,
            node.children[actualBelowIdx],
            dimension,
            belowPx
          );
          return {
            ...node,
            sizes: applyResizeSnapshotToSizes(
              sizes,
              node,
              pinnedPanelsById,
              dimension,
              childSizesPx
            ),
          };
        }
        return { ...node, sizes };
      });
      return { ...state, tree: newTree, pinnedPanelsById };
    }

    case "SET_ACTIVE_TAB": {
      if (!state.tree) return state;
      const { path, tabId } = action.payload;
      const newTree = updateNode(state.tree, path, (node) => ({ ...node, activeTab: tabId }));
      return { ...state, tree: newTree };
    }

    case "DISMISS_PLACEMENT_NOTICE":
      return { ...state, placementNotice: null };
    case "CONFIRM_PINNED_ADD": {
      const pending = state.placementNotice;
      if (!pending?.moduleId || pending !== action.payload.notice) return state;
      const { bounds = pending.bounds, snapshots = [] } = action.payload;
      if (!(bounds.availableWidth > 0) || action.payload.complete === false)
        return insufficientPlacementSpace(state, pending.moduleId);
      if (
        bounds.availableWidth !== pending.bounds.availableWidth ||
        bounds.dividerWidth !== pending.bounds.dividerWidth
      ) {
        const refreshed = reduceWorkspace(
          { ...state, placementNotice: null },
          { type: "ADD_PANEL", payload: { moduleId: pending.moduleId, ...bounds, snapshots } }
        );
        const ids = refreshed.placementNotice?.ids;
        if (
          !ids ||
          ids.length !== pending.ids.length ||
          !ids.every((id) => pending.ids.includes(id))
        )
          return refreshed;
      }
      const pins = { ...state.pinnedPanelsById };
      for (const id of pending.ids) delete pins[id];
      const tree = treeAfterPinRelease(state, pins, snapshots);
      const candidate = { ...state, tree, pinnedPanelsById: pins, placementNotice: null };
      if (
        roomForRightPanel(candidate, pins, bounds.availableWidth, bounds.dividerWidth) <
        MODULE_CATALOG[pending.moduleId].minWidth
      ) {
        return insufficientPlacementSpace(state, pending.moduleId);
      }
      return reduceWorkspace(candidate, {
        type: "ADD_PANEL",
        payload: { moduleId: pending.moduleId, ...bounds, confirmed: true },
      });
    }
    case "ADD_PANEL": {
      const { moduleId, availableWidth, dividerWidth = 0 } = action.payload;
      const pins = state.pinnedPanelsById ?? {};
      let share = NEW_PANEL_SPLIT_SIZE;
      if (availableWidth > 0 && (Object.keys(pins).length || action.payload.confirmed)) {
        const room = roomForRightPanel(state, pins, availableWidth, dividerWidth);
        if (room < MODULE_CATALOG[moduleId].minWidth) {
          if (action.payload.complete === false)
            return insufficientPlacementSpace({ ...state, fullscreenId: null }, moduleId);
          const remaining = { ...pins };
          const blockers = [];
          const fits = () => {
            const tree = treeAfterPinRelease(state, remaining, action.payload.snapshots ?? []);
            return (
              roomForRightPanel({ ...state, tree }, remaining, availableWidth, dividerWidth) >=
              MODULE_CATALOG[moduleId].minWidth
            );
          };
          for (const id of Object.keys(pins).sort((a, b) => pins[b].width - pins[a].width)) {
            blockers.push(id);
            delete remaining[id];
            if (fits()) break;
          }
          if (!fits())
            return insufficientPlacementSpace({ ...state, fullscreenId: null }, moduleId);
          const required = blockers.filter((id) => {
            remaining[id] = pins[id];
            if (fits()) return false;
            delete remaining[id];
            return true;
          });
          return placementBlocked(
            { ...state, fullscreenId: null },
            required,
            MODULE_CATALOG[moduleId].title,
            "Added",
            moduleId,
            { availableWidth, dividerWidth }
          );
        }
        share = Math.min(
          Math.max(share, MODULE_CATALOG[moduleId].minWidth / availableWidth),
          room / availableWidth
        );
      }
      const panel = createPanel(moduleId, state.panelsById);
      /** @type {LeafNode} */
      const newLeaf = { type: "leaf", tabs: [panel.id], activeTab: panel.id };
      return {
        ...state,
        tree: state.tree ? insertLeaf(state.tree, [], "right", newLeaf, 0, share) : newLeaf,
        fullscreenId: null,
        panelsById: { ...state.panelsById, [panel.id]: panel },
        panelOrder: [...state.panelOrder, panel.id],
        panelControlsById: {
          ...state.panelControlsById,
          [panel.id]: createDefaultPanelControls(),
        },
      };
    }

    case "ADD_PANEL_AT": {
      const { moduleId, drop } = action.payload;
      const pinned = blockedEdge(state, drop);
      if (pinned) return placementBlocked(state, [pinned], MODULE_CATALOG[moduleId].title, "Added");
      const panel = createPanel(moduleId, state.panelsById);
      /** @type {LeafNode} */
      const newLeaf = { type: "leaf", tabs: [panel.id], activeTab: panel.id };
      return {
        ...state,
        tree: state.tree
          ? updateNode(state.tree, drop.targetPath, (target) =>
              insertLeaf(target, [], drop.zone, newLeaf, drop.tabIndex)
            )
          : newLeaf,
        panelsById: { ...state.panelsById, [panel.id]: panel },
        panelOrder: [...state.panelOrder, panel.id],
        panelControlsById: {
          ...state.panelControlsById,
          [panel.id]: createDefaultPanelControls(),
        },
      };
    }

    case "REMOVE_PANEL": {
      const { id } = action.payload;
      if (!state.panelsById[id]) return state;
      const { [id]: _removed, ...panelsById } = state.panelsById;
      const { [id]: _removedControls, ...panelControlsById } = state.panelControlsById ?? {};
      const { [id]: _removedPinned, ...pinnedPanelsById } = state.pinnedPanelsById ?? {};
      return {
        ...state,
        tree: state.tree ? removeTab(state.tree, id) : null,
        panelsById,
        panelOrder: state.panelOrder.filter((panelId) => panelId !== id),
        panelControlsById,
        pinnedPanelsById,
        fullscreenId: state.fullscreenId === id ? null : state.fullscreenId,
      };
    }

    case "RENAME_PANEL": {
      const { id, customTitle } = action.payload;
      const panel = state.panelsById[id];
      if (!panel) return state;
      const title = trimCustomTitle(customTitle);
      const nextPanel = { ...panel };
      if (title) nextPanel.customTitle = title;
      else delete nextPanel.customTitle;
      return {
        ...state,
        panelsById: { ...state.panelsById, [id]: nextPanel },
      };
    }

    case "SET_FOCUS": {
      if (!state.tree) return state;
      const { id } = action.payload;
      const path = findLeafWithTab(state.tree, id);
      if (!path) return state;
      const newTree = updateNode(state.tree, path, (node) => ({ ...node, activeTab: id }));
      return { ...state, tree: newTree };
    }

    case "SET_FULLSCREEN":
      return { ...state, fullscreenId: action.payload };

    case "MOVE_TAB": {
      if (!state.tree) return state;
      const { sourceId, drop } = action.payload;
      const pinned = blockedEdge(state, drop);
      if (pinned)
        return placementBlocked(state, [pinned], resolvePanelDisplayName(state, sourceId), "Moved");
      const { targetPath, zone, tabIndex = 0 } = drop;

      const targetLeaf = (() => {
        try {
          let node = state.tree;
          for (const idx of targetPath) node = /** @type {SplitNode} */ (node).children[idx];
          return node.type === "leaf" ? node : null;
        } catch (_) {
          return null;
        }
      })();
      const anchorTab = targetLeaf?.tabs.find((t) => t !== sourceId) ?? null;

      const treeAfterRemove = removeTab(state.tree, sourceId);
      if (!treeAfterRemove) return state;

      const resolvedPath = resolveTargetPath(treeAfterRemove, anchorTab, targetPath);
      const safeTargetPath = isPathValid(treeAfterRemove, resolvedPath) ? resolvedPath : [];

      /** @type {LeafNode} */
      const newLeaf = { type: "leaf", tabs: [sourceId], activeTab: sourceId };
      const newTree = insertLeaf(treeAfterRemove, safeTargetPath, zone, newLeaf, tabIndex);

      return { ...state, tree: newTree };
    }

    case "SET_VIEW": {
      const { tree, panelsById, panelOrder, panelControlsById, pinnedPanelsById, axisViewports } =
        action.payload;
      return {
        ...state,
        tree,
        panelsById,
        // Membership and the shared value land in the same commit. A preset holding linked members
        // must not render a frame where a panel claims to be linked while the group range it should
        // be drawing is still the outgoing one.
        panelOrder,
        panelControlsById: normalizePanelControlsById(panelsById, panelControlsById),
        pinnedPanelsById: normalizePinnedPanelsById(panelsById, pinnedPanelsById),
        axisViewports: normalizeAxisViewportsState(axisViewports),
        fullscreenId: null,
      };
    }

    case "SET_PANEL_PINNED": {
      const { id, size, splitSnapshots } = action.payload;
      if (!state.panelsById[id]) return state;
      const pinnedPanelsById = { ...(state.pinnedPanelsById ?? {}) };
      if (size == null) {
        delete pinnedPanelsById[id];
      } else {
        const normalized = normalizePinnedPanelsById(state.panelsById, { [id]: size })[id];
        if (!normalized) return state;
        pinnedPanelsById[id] = normalized;
      }
      return { ...state, tree: applySplitSnapshots(state.tree, splitSnapshots), pinnedPanelsById };
    }

    case "SET_PANEL_CONTROLS_FOR_PANEL":
      return {
        ...state,
        panelControlsById: updatePanelControlsById(
          state.panelControlsById,
          action.payload.id,
          action.payload.panelControls
        ),
      };

    case "RESET_PANEL_CONTROLS_FOR_PANEL": {
      const { id } = action.payload;
      if (!state.panelsById[id]) return state;
      return {
        ...state,
        panelControlsById: updatePanelControlsById(
          state.panelControlsById,
          id,
          createDefaultPanelControls()
        ),
      };
    }

    case "SET_PANEL_CONTROLS": {
      const id = state.panelOrder.find((panelId) => state.panelsById[panelId]);
      if (!id) return state;
      return {
        ...state,
        panelControlsById: updatePanelControlsById(
          state.panelControlsById,
          id,
          action.payload.panelControls
        ),
      };
    }

    // Joining and leaving each change two things at once -- a membership flag and a range. Doing
    // them as one action is the point: a render between the two halves would show a panel that
    // claims to be linked while still drawing its own range, or the reverse.
    case "SET_AXIS_VIEWPORT": {
      const { kindId, range } = action.payload;
      if (!AXIS_VIEWPORTS[kindId]) return state;
      return {
        ...state,
        axisViewports: {
          ...state.axisViewports,
          [kindId]: normalizeAxisViewport(kindId, range),
        },
      };
    }

    case "JOIN_AXIS_VIEWPORT": {
      const { kindId, panelId } = action.payload;
      const descriptor = AXIS_VIEWPORTS[kindId];
      const moduleId = state.panelsById[panelId]?.moduleId;
      if (!descriptor?.members[moduleId]) return state;

      // A group that already exists keeps its range and the joiner adopts it; the first panel in
      // seeds it from its own. Reading the count with the joiner excluded is what makes re-forming
      // a group after everyone left start from a live value rather than the dormant one.
      const hasGroup =
        countLinkedParticipants({ ...state, dock: action.payload.dock }, kindId, panelId) > 0;
      const controls = state.panelControlsById[panelId];
      const seed = hasGroup
        ? state.axisViewports?.[kindId]
        : readLocalRange(kindId, moduleId, controls);

      return {
        ...state,
        axisViewports: {
          ...state.axisViewports,
          [kindId]: normalizeAxisViewport(kindId, seed),
        },
        panelControlsById: updatePanelControlsById(state.panelControlsById, panelId, {
          ...controls,
          [descriptor.linkKey]: true,
        }),
      };
    }

    case "LEAVE_AXIS_VIEWPORT": {
      const { kindId, panelId } = action.payload;
      const descriptor = AXIS_VIEWPORTS[kindId];
      const moduleId = state.panelsById[panelId]?.moduleId;
      if (!descriptor?.members[moduleId]) return state;

      // The panel keeps what it was showing, so unlinking is invisible until the next gesture.
      const parting = normalizeAxisViewport(kindId, state.axisViewports?.[kindId]);
      return {
        ...state,
        panelControlsById: updatePanelControlsById(state.panelControlsById, panelId, {
          ...state.panelControlsById[panelId],
          ...writeLocalRange(kindId, moduleId, parting),
          [descriptor.linkKey]: false,
        }),
      };
    }

    case "RESET_WORKSPACE":
      return { ...DEFAULT_WORKSPACE_STATE };

    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// Bound action creators
// ---------------------------------------------------------------------------

/** @param {React.Dispatch<any>} dispatch */
export function bindWorkspaceActions(dispatch) {
  return {
    setTree: (tree) => dispatch({ type: "SET_TREE", payload: { tree } }),
    moveTab: (sourceId, drop) => dispatch({ type: "MOVE_TAB", payload: { sourceId, drop } }),
    setActiveTab: (path, tabId) => dispatch({ type: "SET_ACTIVE_TAB", payload: { path, tabId } }),
    addPanel: (moduleId, geometry = { bounds: {}, snapshots: [], complete: true }) =>
      dispatch({
        type: "ADD_PANEL",
        payload: {
          moduleId,
          ...geometry.bounds,
          snapshots: geometry.snapshots,
          complete: geometry.complete,
        },
      }),
    confirmPinnedAdd: (notice, geometry = {}) =>
      dispatch({ type: "CONFIRM_PINNED_ADD", payload: { notice, ...geometry } }),
    dismissPlacementNotice: () => dispatch({ type: "DISMISS_PLACEMENT_NOTICE" }),
    addPanelAt: (moduleId, drop) => dispatch({ type: "ADD_PANEL_AT", payload: { moduleId, drop } }),
    removePanel: (id) => dispatch({ type: "REMOVE_PANEL", payload: { id } }),
    renamePanel: (id, customTitle) =>
      dispatch({ type: "RENAME_PANEL", payload: { id, customTitle } }),
    setFocus: (id) => dispatch({ type: "SET_FOCUS", payload: { id } }),
    setFullscreen: (id) => dispatch({ type: "SET_FULLSCREEN", payload: id }),
    resizeChildren: (path, aboveIdx, belowIdx, aboveSize, belowSize, metadata) =>
      dispatch({
        type: "RESIZE_CHILDREN",
        payload: { path, aboveIdx, belowIdx, aboveSize, belowSize, ...metadata },
      }),
    setView: (view) => dispatch({ type: "SET_VIEW", payload: view }),
    setPanelPinned: (id, size, metadata) =>
      dispatch({ type: "SET_PANEL_PINNED", payload: { id, size, ...metadata } }),
    setPanelControlsForPanel: (id, panelControls) =>
      dispatch({ type: "SET_PANEL_CONTROLS_FOR_PANEL", payload: { id, panelControls } }),
    resetPanelControlsForPanel: (id) =>
      dispatch({ type: "RESET_PANEL_CONTROLS_FOR_PANEL", payload: { id } }),
    setPanelControls: (panelControls) =>
      dispatch({ type: "SET_PANEL_CONTROLS", payload: { panelControls } }),
    setAxisViewport: (kindId, range) =>
      dispatch({ type: "SET_AXIS_VIEWPORT", payload: { kindId, range } }),
    joinAxisViewport: (kindId, panelId) =>
      dispatch({ type: "JOIN_AXIS_VIEWPORT", payload: { kindId, panelId } }),
    leaveAxisViewport: (kindId, panelId) =>
      dispatch({ type: "LEAVE_AXIS_VIEWPORT", payload: { kindId, panelId } }),
    resetWorkspace: () => dispatch({ type: "RESET_WORKSPACE" }),
  };
}
