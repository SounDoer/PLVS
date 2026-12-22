import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { dismissOnHeaderPress } from "../lib/popoverDismissal.js";
import { Minimize2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { PANEL_SURFACE_CLASS } from "@/components/ui/surfaceStyles.js";
import {
  PANEL_HEADER_ACTION_BUTTON,
  PANEL_HEADER_ACTIONS,
  PANEL_HEADER_BAR,
  RESIZE_HANDLE_LINE_CLASS,
} from "@/lib/shellLayout";
import { useWorkspaceStore } from "./WorkspaceContext.jsx";
import { SpectrumStateProvider } from "../components/panels/SpectrumState.jsx";
import { LeafView } from "./LeafView.jsx";
import {
  PanelInstanceProvider,
  usePanelChromeData,
  useFileMode,
  useSnapshotMode,
} from "./AudioDataContext.jsx";
import { PanelHistoryScope } from "./PanelHistoryScope.jsx";
import { usePanelAxisViewports } from "./usePanelAxisViewports.js";
import { HelpPopover } from "../components/HelpPopover.jsx";
import { PanelSettingsMenu } from "../components/PanelSettingsMenu.jsx";
import { resolvePanelHelpItems } from "../components/panels/chartHelp.js";
import { PanelTitleGroup } from "./PanelTitleGroup.jsx";
import { resolvePanelDisplayName, resolvePanelModuleId } from "./panelInstances.js";
import { resolvePanelDefinition } from "./registry.jsx";
import { getPanelControls } from "./panelControlInstances.js";
import { LAYER_FLOATING } from "../components/ui/layers.js";
import { IconAction } from "@/components/ui/icon-action";
import { SplitView, isNodeEmpty } from "./SplitView.jsx";
export { getSplitSizingContext, getSplitChildStyle, getPinnedSizeForNode } from "./SplitView.jsx";
import { useUiNavigationTarget, useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";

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
    const minAbove = getSubtreeMinSize(aboveNode, state, dimension, dividerPx);
    const minBelow = getSubtreeMinSize(belowNode, state, dimension, dividerPx);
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
          ? "w-[var(--ui-space-1)] cursor-ew-resize before:inset-y-0 before:-inset-x-0.5"
          : "h-[var(--ui-space-1)] cursor-ns-resize before:inset-x-0 before:-inset-y-0.5"
      )}
      onMouseDown={handleMouseDown}
    >
      <div className={cn(RESIZE_HANDLE_LINE_CLASS, isH ? "h-full w-px" : "h-px w-full")} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// FullscreenOverlay
// ---------------------------------------------------------------------------

function FullscreenOverlay() {
  const { state, setFullscreen, setPanelControlsForPanel, resetPanelControlsForPanel } =
    useWorkspaceStore();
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
  const isSnapshot = useSnapshotMode();
  const isFile = useFileMode();
  const helpItems = fullscreenModuleId
    ? resolvePanelHelpItems(fullscreenModuleId, panelControls, {
        isSnapshot,
        isFile,
        hideAxesAndLabels: chromeData?.hideAxesAndLabels,
      })
    : null;
  const panelInstanceData = useMemo(
    () => ({
      panelControls,
      onPanelControlsChange: fullscreenId ? onPanelControlsChange : undefined,
      ...axisViewportData,
      panelVisible: true,
      panelId: fullscreenId,
    }),
    [axisViewportData, fullscreenId, onPanelControlsChange, panelControls]
  );

  const showing = Boolean(fullscreenId && def && Component);
  // Agent Control can read the shown panel's pin state while its split-layout control is hidden.
  useUiNavigationTarget(
    "fullscreenPin",
    showing ? { panelId: fullscreenId, pinned: isPinned } : {}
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

  const content = (
    <div
      data-visual-panel-id={fullscreenId}
      data-ui-panel={fullscreenId}
      data-visual-capture-ready="true"
      className={cn(
        "absolute inset-0 flex flex-col outline-none",
        LAYER_FLOATING,
        PANEL_SURFACE_CLASS
      )}
      tabIndex={-1}
    >
      {!(chromeData?.hidePanelHeaders ?? chromeData?.compactPanels) && (
        <div className={PANEL_HEADER_BAR} onPointerDown={dismissOnHeaderPress}>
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
            <IconAction
              className={PANEL_HEADER_ACTION_BUTTON}
              onClick={() => setFullscreen(null)}
              aria-label="Exit fullscreen"
              tip="Exit Fullscreen"
              data-ui-part="fullscreen"
            >
              <Minimize2 className="size-[length:var(--ui-icon)]" />
            </IconAction>
            {helpItems ? (
              <HelpPopover key={fullscreenId} items={helpItems} panelId={fullscreenId} />
            ) : null}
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
  return (
    <PanelHistoryScope
      moduleId={fullscreenModuleId}
      axisViewportData={axisViewportData}
      controls={panelControls}
    >
      {content}
    </PanelHistoryScope>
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
      if (e.defaultPrevented || e.repeat || e.key !== "Escape") return;
      if (
        e.target.closest?.(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]'
        )
      )
        return;
      const { state: s, setFullscreen: full } = shortcutRef.current;

      if (s.fullscreenId) {
        e.preventDefault();
        full(null);
      }
    }
    // Consume after child controls and before the window-level workspace shortcut.
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <main
      data-visual-capture-surface="workspace"
      data-visual-capture-ready="true"
      className="relative flex min-h-0 flex-1 overflow-hidden"
    >
      {tree ? (
        <SplitView
          state={state}
          Leaf={LeafView}
          Divider={SplitDivider}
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
        <div className="flex flex-1 items-center justify-center text-[length:var(--ui-font-m)] text-muted-foreground">
          No panels
        </div>
      )}
      <FullscreenOverlay />
    </main>
  );
}

export const SplitLayout = memo(function SplitLayout() {
  return (
    <SpectrumStateProvider>
      <SplitContent />
    </SpectrumStateProvider>
  );
});
