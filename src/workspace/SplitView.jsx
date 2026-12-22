import { isNodeEmpty, pinnedSize } from "./splitPixels.js";
export { isNodeEmpty } from "./splitPixels.js";
import { Fragment } from "react";
import { cn } from "@/lib/utils";
import { UI_PREFERENCES } from "../preferences/data.js";
// The resize rail is as wide as the shell gap (it renders at `--ui-space-1`), so the sizing math
// below reads the same value the stylesheet publishes.
const SPLIT_DIVIDER_SIZE_REM = UI_PREFERENCES.spaceRem[1];
/**
 * @param {number} value
 */
function formatFlexFactor(value) {
  return Number(value.toFixed(6)).toString();
}

/**
 * @param {number} value
 */
function formatPx(value) {
  return Number(value.toFixed(3)).toString();
}

/**
 * @param {number[]} visibleSizes
 * @param {number} dividerCount
 */
export function getSplitSizingContext(visibleSizes, dividerCount, pinnedPixels = []) {
  const isPinned = (i) => Number.isFinite(pinnedPixels[i]) && pinnedPixels[i] > 0;
  const fixedSizes = visibleSizes.filter((s, i) => s !== null && !isPinned(i));
  const fixedTotal = fixedSizes.reduce((sum, s) => sum + s, 0);
  const unpinnedCount = visibleSizes.filter((_, i) => !isPinned(i)).length;
  const pinnedTotalPx = pinnedPixels.reduce(
    (sum, px) => (Number.isFinite(px) && px > 0 ? sum + px : sum),
    0
  );
  return {
    dividerTotalRem: dividerCount * SPLIT_DIVIDER_SIZE_REM,
    fixedTotal,
    normalizeFixed: fixedSizes.length === unpinnedCount || fixedTotal >= 1,
    pinnedTotalPx,
  };
}

/**
 * @param {number} size
 */
export function getSplitChildStyle(size, sizingContext, pinnedPx = null) {
  const baseStyle = { minWidth: 0, minHeight: 0 };
  if (Number.isFinite(pinnedPx) && pinnedPx > 0) {
    return { flex: `0 0 ${formatPx(pinnedPx)}px`, ...baseStyle };
  }
  if (size === null) return { flex: "1 1 0", ...baseStyle };

  const divisor = sizingContext.normalizeFixed ? sizingContext.fixedTotal : 1;
  const factor = formatFlexFactor(size / divisor);
  const dividerTotalRem = formatFlexFactor(sizingContext.dividerTotalRem);
  const pinnedTotalPx = formatFlexFactor(sizingContext.pinnedTotalPx ?? 0);
  const availableSpace =
    sizingContext.pinnedTotalPx > 0
      ? `100% - ${dividerTotalRem}rem - ${pinnedTotalPx}px`
      : `100% - ${dividerTotalRem}rem`;
  return { flex: `0 0 calc((${availableSpace}) * ${factor})`, ...baseStyle };
}

/**
 * @param {string} dimension
 */
/**
 * @param {string} direction
 */
export function getPinnedSizeForNode(node, state, direction) {
  const dimension = direction === "h" ? "width" : "height";
  return pinnedSize(node, state, dimension);
}

export function SplitView({ node, path, style, state, Leaf, Divider }) {
  const { panelsById } = state;

  if (node.type === "leaf") {
    if (isNodeEmpty(node, panelsById)) return null;
    return <Leaf state={state} node={node} path={path} style={style} />;
  }

  const isH = node.direction === "h";

  // Collect indices of non-empty children to drive correct divider placement and resize indices.
  const visibleChildIndices = node.children
    .map((child, i) => (isNodeEmpty(child, panelsById) ? null : i))
    .filter((i) => i !== null);

  const visibleSizes = visibleChildIndices.map((i) => node.sizes[i]);
  const visiblePinnedPixels = visibleChildIndices.map((i) =>
    getPinnedSizeForNode(node.children[i], state, node.direction)
  );
  const dividerCount = Math.max(0, visibleChildIndices.length - 1);
  const sizingContext = getSplitSizingContext(visibleSizes, dividerCount, visiblePinnedPixels);
  // A shared display's layout can leave part of a split unused (displayLayout.js).
  if (node.occupied) sizingContext.fixedTotal /= node.occupied;

  return (
    <div
      data-split
      style={style}
      className={cn("flex min-h-0 min-w-0", isH ? "flex-row" : "flex-col")}
    >
      {visibleChildIndices.map((childIdx, renderIdx) => {
        const child = node.children[childIdx];
        const size = node.sizes[childIdx];
        const pinnedPx = visiblePinnedPixels[renderIdx];
        const childStyle = getSplitChildStyle(size, sizingContext, pinnedPx);

        const aboveChildIdx = renderIdx > 0 ? visibleChildIndices[renderIdx - 1] : -1;

        return (
          <Fragment key={childIdx}>
            {renderIdx > 0 && (
              <Divider
                parentPath={path}
                aboveIdx={aboveChildIdx}
                belowIdx={childIdx}
                direction={node.direction}
                aboveNode={node.children[aboveChildIdx]}
                belowNode={child}
                dividerCount={dividerCount}
                visibleChildIndices={visibleChildIndices}
              />
            )}
            <SplitView
              state={state}
              Leaf={Leaf}
              Divider={Divider}
              node={child}
              path={[...path, childIdx]}
              style={childStyle}
            />
          </Fragment>
        );
      })}
    </div>
  );
}
