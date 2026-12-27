import { useEffect, useRef } from "react";
import { resolvePanelDefinition } from "./registry.jsx";
import { cn } from "@/lib/utils";
import { RESIZE_HANDLE_LINE_CLASS } from "@/lib/shellLayout";
import { isNodeEmpty, splitGapClass } from "./SplitView.jsx";

const SPLIT_SNAP_THRESHOLD_PX = 10;
const SPLIT_SNAP_RELEASE_THRESHOLD_PX = 18;

// ---------------------------------------------------------------------------
// Empty-node helper and min-size helper for a subtree
// ---------------------------------------------------------------------------

/**
 * @param {string} dimension
 */
export function getSubtreeMinSize(node, state, dimension, dividerPx) {
  if (node.type === "leaf") {
    const mins = node.tabs
      .filter((id) => state.panelsById[id])
      .map((id) => resolvePanelDefinition(state, id)?.[dimension] ?? 0);
    return mins.length > 0 ? Math.max(...mins) : 0;
  }
  const childMins = node.children
    .filter((c) => !isNodeEmpty(c, state.panelsById))
    .map((c) => getSubtreeMinSize(c, state, dimension, dividerPx));
  if (childMins.length === 0) return 0;
  const isAdditive =
    (dimension === "minWidth" && node.direction === "h") ||
    (dimension === "minHeight" && node.direction === "v");
  return isAdditive
    ? childMins.reduce((a, b) => a + b, (childMins.length - 1) * dividerPx)
    : Math.max(...childMins);
}

export function resolveSplitDragDelta({
  rawDelta,
  startAbovePx,
  startBelowPx,
  minAbove,
  minBelow,
  wasSnapped = false,
}) {
  const minDelta = -(startAbovePx - minAbove);
  const maxDelta = startBelowPx - minBelow;
  const clampedDelta = Math.min(Math.max(rawDelta, minDelta), maxDelta);
  const equalSplitDelta = (startBelowPx - startAbovePx) / 2;
  const equalSplitIsAllowed = equalSplitDelta >= minDelta && equalSplitDelta <= maxDelta;
  const snapThreshold = wasSnapped ? SPLIT_SNAP_RELEASE_THRESHOLD_PX : SPLIT_SNAP_THRESHOLD_PX;
  const snapped = equalSplitIsAllowed && Math.abs(clampedDelta - equalSplitDelta) <= snapThreshold;

  return {
    delta: snapped ? equalSplitDelta : clampedDelta,
    snapped,
  };
}

// ---------------------------------------------------------------------------
// SplitDivider — unified resize handle between any two adjacent children
// ---------------------------------------------------------------------------

export function ResizeDivider({
  state,
  resizeChildren,
  touch = false,
  parentPath,
  aboveIdx,
  belowIdx,
  direction,
  aboveNode,
  belowNode,
  dividerCount,
  visibleChildIndices,
}) {
  const ref = useRef(null);
  const dragCleanupRef = useRef(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);
  const isH = direction === "h";

  function handleMouseDown(e) {
    if (e.button !== 0 || (touch && e.isPrimary === false)) return;
    const moveEvent = touch ? "pointermove" : "mousemove";
    const upEvent = touch ? "pointerup" : "mouseup";
    e.preventDefault();
    const aboveEl = ref.current?.previousElementSibling;
    const belowEl = ref.current?.nextElementSibling;
    if (!aboveEl || !belowEl) return;

    const containerEl = ref.current.parentElement;
    const childElements = Array.from(containerEl.children).filter(
      (el) => el.hasAttribute("data-leaf") || el.hasAttribute("data-split")
    );
    const startAbovePx = isH ? aboveEl.offsetWidth : aboveEl.offsetHeight;
    const startBelowPx = isH ? belowEl.offsetWidth : belowEl.offsetHeight;
    const startChildSizesPx = visibleChildIndices.map((childIdx, renderIdx) => {
      const el = childElements[renderIdx];
      return {
        childIdx,
        sizePx: isH ? el?.offsetWidth || 0 : el?.offsetHeight || 0,
      };
    });
    const containerPx = isH ? containerEl.clientWidth : containerEl.clientHeight;
    const dividerPx = isH ? ref.current.offsetWidth : ref.current.offsetHeight;
    const contentPx = containerPx - dividerCount * dividerPx;
    if (contentPx <= 0) return;
    const startPos = isH ? e.clientX : e.clientY;
    const dimension = isH ? "minWidth" : "minHeight";
    const minAbove = getSubtreeMinSize(aboveNode, state, dimension, dividerPx);
    const minBelow = getSubtreeMinSize(belowNode, state, dimension, dividerPx);
    let snapped = false;
    dragCleanupRef.current?.();
    ref.current.dataset.dragging = "true";

    function onMove(ev) {
      if (touch && ev.pointerId !== e.pointerId) return;
      const result = resolveSplitDragDelta({
        rawDelta: (isH ? ev.clientX : ev.clientY) - startPos,
        startAbovePx,
        startBelowPx,
        minAbove,
        minBelow,
        wasSnapped: snapped,
      });
      snapped = result.snapped;
      if (ref.current) ref.current.dataset.snapped = String(snapped);
      const appliedDelta = result.delta;
      resizeChildren(
        parentPath,
        aboveIdx,
        belowIdx,
        (startAbovePx + appliedDelta) / contentPx,
        (startBelowPx - appliedDelta) / contentPx,
        {
          direction,
          abovePx: startAbovePx + appliedDelta,
          belowPx: startBelowPx - appliedDelta,
          childSizesPx: startChildSizesPx.map((child) => {
            if (child.childIdx === aboveIdx) {
              return { ...child, sizePx: startAbovePx + appliedDelta };
            }
            if (child.childIdx === belowIdx) {
              return { ...child, sizePx: startBelowPx - appliedDelta };
            }
            return child;
          }),
        }
      );
    }
    function onUp(ev = null) {
      if (touch && ev?.pointerId != null && ev.pointerId !== e.pointerId) return;
      if (ref.current) {
        delete ref.current.dataset.snapped;
        delete ref.current.dataset.dragging;
      }
      window.removeEventListener(moveEvent, onMove);
      window.removeEventListener(upEvent, onUp);
      if (touch) window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("blur", onUp);
      dragCleanupRef.current = null;
    }
    dragCleanupRef.current = onUp;
    window.addEventListener(moveEvent, onMove);
    window.addEventListener(upEvent, onUp);
    if (touch) window.addEventListener("pointercancel", onUp);
    window.addEventListener("blur", onUp);
  }

  return (
    <div
      ref={ref}
      // The rail is exactly the shell gap, so the space between two panels equals the space
      // around them. The pseudo-element widens the grab zone to 8px without widening the gap.
      className={cn(
        splitGapClass(direction),
        "group relative z-10 flex items-center justify-center before:absolute before:content-['']",
        isH
          ? "cursor-ew-resize before:inset-y-0 before:-inset-x-0.5"
          : "cursor-ns-resize before:inset-x-0 before:-inset-y-0.5"
      )}
      data-touch-divider={touch ? direction : undefined}
      style={touch ? { touchAction: "none", userSelect: "none" } : undefined}
      onPointerDown={touch ? handleMouseDown : undefined}
      onMouseDown={touch ? undefined : handleMouseDown}
    >
      <div className={cn(RESIZE_HANDLE_LINE_CLASS, isH ? "h-full w-px" : "h-px w-full")} />
    </div>
  );
}
