import { Fragment, memo, useCallback, useEffect, useMemo, useRef } from "react";
import { Minimize2, Pin } from "lucide-react";
import { cn } from "@/lib/utils";
import { WORKSPACE_SURFACE_CLASS } from "@/components/ui/surfaceStyles.js";
import {
  PANEL_HEADER_ACTION_BUTTON,
  PANEL_HEADER_ACTIONS,
  PANEL_HEADER_BAR,
  PANEL_HEADER_PIN_ICON,
  RESIZE_HANDLE_LINE_CLASS,
} from "@/lib/shellLayout";
import { useWorkspaceStore } from "./WorkspaceContext.jsx";
import { LeafView } from "./LeafView.jsx";
import { PanelInstanceProvider, usePanelChromeData } from "./AudioDataContext.jsx";
import { usePanelHistoryData } from "../hooks/usePanelHistoryData.js";
import { usePanelAxisViewports } from "./axisViewportHooks.js";
import { HelpPopover } from "../components/HelpPopover.jsx";
import { HoverTip } from "@/components/HoverTip";
import { PanelSettingsMenu } from "../components/PanelSettingsMenu.jsx";
import { resolvePanelHelpItems } from "../components/panels/chartHelp.js";
import { PanelTitleGroup } from "./PanelTitleGroup.jsx";
import { resolvePanelDisplayName, resolvePanelModuleId } from "./panelInstances.js";
import { resolvePanelDefinition } from "./registry.jsx";
import { getPanelControls } from "./panelControlInstances.js";
import { LAYER_FLOATING } from "../components/ui/layers.js";
import { IconAction } from "@/components/ui/icon-action";
import { UI_PREFERENCES } from "../preferences/data.js";
import { useUiNavigationTarget, useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";

// The resize rail is as wide as the shell gap (it renders at `--ui-shell-gap`), so the sizing math
// below reads the same value the stylesheet publishes.
const SPLIT_DIVIDER_SIZE_REM = UI_PREFERENCES.layout.shell.gapRem.base;
const SPLIT_SNAP_THRESHOLD_PX = 10;
const SPLIT_SNAP_RELEASE_THRESHOLD_PX = 18;

// ---------------------------------------------------------------------------
// Empty-node helper and min-size helper for a subtree
// ---------------------------------------------------------------------------

function isNodeEmpty(node, panelsById) {
  if (node.type === "leaf") {
    return !node.tabs.some((id) => panelsById[id]);
  }
  return node.children.every((c) => isNodeEmpty(c, panelsById));
}

/**
 * @param {string} dimension
 */
function getSubtreeMinSize(node, state, dimension) {
  if (node.type === "leaf") {
    const mins = node.tabs
      .filter((id) => state.panelsById[id])
      .map((id) => resolvePanelDefinition(state, id)?.[dimension] ?? 0);
    return mins.length > 0 ? Math.max(...mins) : 0;
  }
  const childMins = node.children
    .filter((c) => !isNodeEmpty(c, state.panelsById))
    .map((c) => getSubtreeMinSize(c, state, dimension));
  if (childMins.length === 0) return 0;
  const isAdditive =
    (dimension === "minWidth" && node.direction === "h") ||
    (dimension === "minHeight" && node.direction === "v");
  return isAdditive ? childMins.reduce((a, b) => a + b, 0) : Math.max(...childMins);
}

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
function getPinnedSizesForNode(node, state, dimension) {
  if (!node || !state.pinnedPanelsById) return [];
  if (node.type === "leaf") {
    return node.tabs
      .map((id) => state.pinnedPanelsById[id]?.[dimension])
      .filter((size) => Number.isFinite(size) && size > 0);
  }
  const consumesDimension =
    (node.direction === "h" && dimension === "width") ||
    (node.direction === "v" && dimension === "height");
  if (consumesDimension) return [];
  return node.children.flatMap((child) => getPinnedSizesForNode(child, state, dimension));
}

/**
 * @param {string} direction
 */
export function getPinnedSizeForNode(node, state, direction) {
  const dimension = direction === "h" ? "width" : "height";
  const sizes = getPinnedSizesForNode(node, state, dimension);
  return sizes.length > 0 ? Math.max(...sizes) : null;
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

function SplitDivider({
  parentPath,
  aboveIdx,
  belowIdx,
  direction,
  aboveNode,
  belowNode,
  dividerCount,
  visibleChildIndices,
}) {
  const { state, resizeChildren } = useWorkspaceStore();
  const ref = useRef(null);
  const dragCleanupRef = useRef(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);
  const isH = direction === "h";

  function handleMouseDown(e) {
    if (e.button !== 0) return;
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
    const minAbove = getSubtreeMinSize(aboveNode, state, dimension);
    const minBelow = getSubtreeMinSize(belowNode, state, dimension);
    let snapped = false;
    dragCleanupRef.current?.();
    ref.current.dataset.dragging = "true";

    function onMove(ev) {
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
    function onUp() {
      if (ref.current) {
        delete ref.current.dataset.snapped;
        delete ref.current.dataset.dragging;
      }
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", onUp);
      dragCleanupRef.current = null;
    }
    dragCleanupRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", onUp);
  }

  return (
    <div
      ref={ref}
      // The rail is exactly the shell gap, so the space between two panels equals the space
      // around them. The pseudo-element widens the grab zone to 8px without widening the gap.
      className={cn(
        "group relative z-10 flex shrink-0 items-center justify-center before:absolute before:content-['']",
        isH
          ? "w-[var(--ui-shell-gap)] cursor-ew-resize before:inset-y-0 before:-inset-x-0.5"
          : "h-[var(--ui-shell-gap)] cursor-ns-resize before:inset-x-0 before:-inset-y-0.5"
      )}
      onMouseDown={handleMouseDown}
    >
      <div className={cn(RESIZE_HANDLE_LINE_CLASS, isH ? "h-full w-px" : "h-px w-full")} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// SplitView — recursive tree renderer
// ---------------------------------------------------------------------------

function SplitView({ node, path, style }) {
  const { state } = useWorkspaceStore();
  const { panelsById } = state;

  if (node.type === "leaf") {
    if (isNodeEmpty(node, panelsById)) return null;
    return <LeafView node={node} path={path} style={style} />;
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
              <SplitDivider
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
            <SplitView node={child} path={[...path, childIdx]} style={childStyle} />
          </Fragment>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// FullscreenOverlay
// ---------------------------------------------------------------------------

function FullscreenOverlay() {
  const {
    state,
    setFullscreen,
    setPanelControlsForPanel,
    resetPanelControlsForPanel,
    setPanelPinned,
  } = useWorkspaceStore();
  const { fullscreenId } = state;
  const chromeData = usePanelChromeData();
  const def = fullscreenId ? resolvePanelDefinition(state, fullscreenId) : null;
  const Component = def?.Component ?? null;
  const fullscreenModuleId = fullscreenId ? resolvePanelModuleId(state, fullscreenId) : null;
  const panelControls = fullscreenId ? getPanelControls(state, fullscreenId) : null;
  const isPinned = Boolean(fullscreenId && state.pinnedPanelsById?.[fullscreenId]);
  const onPanelControlsChange = useCallback(
    (nextPanelControls) => {
      if (!fullscreenId) return;
      setPanelControlsForPanel(fullscreenId, nextPanelControls);
    },
    [fullscreenId, setPanelControlsForPanel]
  );
  const onPanelControlsReset = useCallback(() => {
    if (!fullscreenId) return;
    resetPanelControlsForPanel(fullscreenId);
  }, [fullscreenId, resetPanelControlsForPanel]);
  const axisViewportData = usePanelAxisViewports(fullscreenId);
  const panelHistoryData = usePanelHistoryData(fullscreenModuleId, axisViewportData, panelControls);
  const helpItems = fullscreenModuleId
    ? resolvePanelHelpItems(fullscreenModuleId, panelControls, {
        isSnapshot: panelHistoryData?.selectedOffset >= 0,
        hideAxesAndLabels: chromeData?.hideAxesAndLabels,
      })
    : null;
  const panelInstanceData = useMemo(
    () => ({
      panelControls,
      onPanelControlsChange: fullscreenId ? onPanelControlsChange : undefined,
      ...axisViewportData,
      historyData: panelHistoryData,
      panelVisible: true,
      panelId: fullscreenId,
    }),
    [axisViewportData, fullscreenId, onPanelControlsChange, panelControls, panelHistoryData]
  );

  const showing = Boolean(fullscreenId && def && Component);
  // In Fullscreen the header offers only Unpin, for the shown panel; pinning needs the layout.
  useUiNavigationTarget(
    "fullscreenPin",
    showing
      ? { panelId: fullscreenId, pinned: isPinned, unpin: () => setPanelPinned(fullscreenId, null) }
      : {}
  );
  useUiSurface({
    active: showing,
    lifetimeKey: fullscreenId,
    kind: "panelFullscreen",
    origin: "navigable",
    blocking: false,
    dismissible: true,
    supportedActions: ["close"],
    target: { panelId: fullscreenId },
    // Exit Fullscreen and Escape do the same.
    onClose: () => setFullscreen(null),
  });

  if (!showing) return null;

  return (
    <div
      data-visual-panel-id={fullscreenId}
      data-ui-panel={fullscreenId}
      data-visual-capture-ready="true"
      className={cn(
        "absolute inset-0 flex flex-col outline-none",
        LAYER_FLOATING,
        WORKSPACE_SURFACE_CLASS
      )}
      onKeyDown={(e) => e.key === "Escape" && setFullscreen(null)}
      tabIndex={-1}
    >
      {!(chromeData?.hidePanelHeaders ?? chromeData?.compactPanels) && (
        <div className={PANEL_HEADER_BAR}>
          <PanelTitleGroup icon={def.Icon} title={resolvePanelDisplayName(state, fullscreenId)} />
          <div className={PANEL_HEADER_ACTIONS}>
            <PanelInstanceProvider value={panelInstanceData}>
              <PanelSettingsMenu
                panelId={fullscreenId}
                presentation="fullscreen"
                activeTab={fullscreenModuleId}
                panelTitle={resolvePanelDisplayName(state, fullscreenId)}
                channelCount={chromeData?.channelCount ?? 0}
                vectorscopeOptions={chromeData?.vectorscopePairOptions ?? []}
                stereoMapPairOptions={chromeData?.stereoMapPairOptions ?? []}
                stereoMapPairDisplayLabel={chromeData?.stereoMapPairDisplayLabel ?? ""}
                spectrumOptions={chromeData?.spectrumChannelOptions ?? []}
                spectrumViewLegend={chromeData?.spectrumViewLegend ?? null}
                panelControls={panelControls}
                onPanelControlsChange={onPanelControlsChange}
                onPanelControlsReset={onPanelControlsReset}
              />
            </PanelInstanceProvider>
            {helpItems ? (
              <HelpPopover key={fullscreenId} items={helpItems} panelId={fullscreenId} />
            ) : null}
            <HoverTip
              tip={isPinned ? "Unpin Panel Size" : "Exit fullscreen to pin the current panel size"}
            >
              <IconAction
                className={cn(PANEL_HEADER_ACTION_BUTTON, isPinned && "text-primary")}
                onClick={() => isPinned && setPanelPinned(fullscreenId, null)}
                aria-label={
                  isPinned ? "Unpin panel size" : "Panel size pin unavailable in fullscreen"
                }
                aria-pressed={isPinned}
                data-ui-part="pin"
                disabled={!isPinned}
              >
                <Pin className={PANEL_HEADER_PIN_ICON} fill={isPinned ? "currentColor" : "none"} />
              </IconAction>
            </HoverTip>
            <IconAction
              className={PANEL_HEADER_ACTION_BUTTON}
              onClick={() => setFullscreen(null)}
              aria-label="Exit fullscreen"
              tip="Exit Fullscreen"
              data-ui-part="fullscreen"
            >
              <Minimize2 className="size-[length:var(--ui-icon-panel-action)]" />
            </IconAction>
          </div>
        </div>
      )}
      <div data-ui-part="body" className="flex min-h-0 flex-1 overflow-hidden">
        <PanelInstanceProvider value={panelInstanceData}>
          <Component />
        </PanelInstanceProvider>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SplitContent — root layout component
// ---------------------------------------------------------------------------

function SplitContent() {
  const { state, setFullscreen } = useWorkspaceStore();
  const { tree } = state;

  // Stable ref for keyboard shortcuts (registered once)
  const shortcutRef = useRef(null);
  shortcutRef.current = { state, setFullscreen };

  useEffect(() => {
    function onKeyDown(e) {
      if (e.target.matches('input, textarea, select, [contenteditable="true"]')) return;
      const { state: s, setFullscreen: full } = shortcutRef.current;

      if (e.key === "Escape" && s.fullscreenId) {
        full(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <main
      data-visual-capture-surface="workspace"
      data-visual-capture-ready="true"
      className="relative flex min-h-0 flex-1 overflow-hidden"
    >
      {tree ? (
        <SplitView
          node={tree}
          path={[]}
          style={{
            flex: "1 1 0",
            minWidth: 0,
            minHeight: 0,
            visibility: state.fullscreenId ? "hidden" : undefined,
          }}
        />
      ) : (
        <div className="flex flex-1 items-center justify-center text-[length:var(--ui-fs-body)] text-muted-foreground">
          No panels
        </div>
      )}
      <FullscreenOverlay />
    </main>
  );
}

export const SplitLayout = memo(function SplitLayout() {
  return <SplitContent />;
});
