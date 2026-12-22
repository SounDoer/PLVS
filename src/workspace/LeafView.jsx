import { dismissOnHeaderPress } from "../lib/popoverDismissal.js";
import { shouldMountSplitBody } from "./panelVisibility.js";
import { measurePinSplits } from "./panelPlacementGeometry.js";
import { useCallback, useLayoutEffect, useState, useMemo, useRef } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Maximize2,
  Pin,
  PinOff,
  Plus,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PANEL_SURFACE_CLASS, POPOVER_SURFACE_CLASS } from "@/components/ui/surfaceStyles.js";
import {
  PANEL_HEADER_ACTION_BUTTON,
  PANEL_HEADER_ACTIONS,
  PANEL_HEADER_BAR,
  PANEL_HEADER_PIN_ICON,
} from "@/lib/shellLayout";
import { useWorkspaceStore } from "./WorkspaceContext.jsx";
import { useDrag } from "./DragContext.jsx";
import {
  PanelInstanceProvider,
  usePanelChromeData,
  useFileMode,
  useSnapshotMode,
} from "./AudioDataContext.jsx";
import { PanelHistoryScope } from "./PanelHistoryScope.jsx";
import { usePanelAxisViewports } from "./usePanelAxisViewports.js";
import { HelpPopover } from "../components/HelpPopover.jsx";
import { HoverTip } from "@/components/HoverTip";
import { PanelSettingsMenu } from "../components/PanelSettingsMenu.jsx";
import { resolvePanelHelpItems } from "../components/panels/chartHelp.js";
import { PanelTitleGroup } from "./PanelTitleGroup.jsx";
import { resolvePanelDisplayName, resolvePanelModuleId } from "./panelInstances.js";
import { resolvePanelDefinition } from "./registry.jsx";
import { getPanelControls } from "./panelControlInstances.js";
import { IconAction } from "@/components/ui/icon-action";
import { useUiNavigationTarget } from "../uiNavigation/UiNavigationContext.jsx";

// ---------------------------------------------------------------------------
// TabPill
// ---------------------------------------------------------------------------

function TabPill({ tabId, isActive, path, slotTabIndex, showClose }) {
  const { state, setActiveTab, removePanel } = useWorkspaceStore();
  const { dragState, onTabMouseDown } = useDrag();
  const def = resolvePanelDefinition(state, tabId);
  if (!def) return null;
  const title = resolvePanelDisplayName(state, tabId);

  const isSourceTab = dragState?.payload?.kind === "move" && dragState.payload.id === tabId;

  return (
    <div
      data-tab-pill
      data-tab-pill-index={slotTabIndex}
      data-ui-target={`panel:${tabId}:tab`}
      className={cn(
        // `min-w-0` lets the title truncate before the header actions are pushed out of a narrow
        // panel, where they would be clipped and unreachable.
        "group flex min-w-0 items-center rounded-t-xs",
        isActive
          ? "text-foreground"
          : "text-muted-foreground hover:text-foreground hover:bg-ui-hover",
        isSourceTab && "opacity-35"
      )}
    >
      <PanelTitleGroup
        icon={def.Icon}
        title={title}
        className="select-none cursor-pointer"
        onMouseDown={(e) => onTabMouseDown(e, tabId)}
        onClick={() => !dragState && setActiveTab(path, tabId)}
      />
      {/* Close Panel already covers single-tab slots. */}
      {showClose ? (
        <IconAction
          aria-label={`Close ${title}`}
          tip="Close Tab"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            removePanel(tabId);
          }}
          className={cn(
            PANEL_HEADER_ACTION_BUTTON,
            "mr-1 shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
            isActive && "opacity-100"
          )}
        >
          <X className="size-[length:var(--ui-icon)]" />
        </IconAction>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Zone hint helpers
// ---------------------------------------------------------------------------

function getZoneHint(hoverDrop, path) {
  if (!hoverDrop) return null;
  const pathStr = JSON.stringify(path);
  const dropStr = JSON.stringify(hoverDrop.targetPath);
  if (pathStr !== dropStr) return null;
  return hoverDrop.zone;
}

const DROP_ZONE_PRESENTATION = {
  above: { label: "Place Above", Icon: ArrowUp },
  below: { label: "Place Below", Icon: ArrowDown },
  left: { label: "Place Left", Icon: ArrowLeft },
  right: { label: "Place Right", Icon: ArrowRight },
};

/** @param {{ Icon: (...args: any[]) => any, label: string, panelTitle: string, className?: string }} props */
function DropHint({ Icon, label, panelTitle, className }) {
  return (
    <div
      data-drop-hint
      className={cn(
        "pointer-events-none flex max-w-[calc(100%_-_1rem)] flex-col items-center px-2 py-1 text-center leading-tight",
        className
      )}
    >
      <div className="max-w-full truncate text-[length:var(--ui-font-m)] font-semibold text-foreground">
        {panelTitle}
      </div>
      <div className="mt-0 flex items-center gap-1 whitespace-nowrap text-[length:var(--ui-font-s)] font-normal text-primary">
        <Icon className="size-[length:var(--ui-icon)] shrink-0" />
        <span>{label}</span>
      </div>
    </div>
  );
}

function DropPlacementPreview({ zone, panelTitle, pinned }) {
  const presentation = DROP_ZONE_PRESENTATION[zone];
  if (!presentation) return null;
  const { Icon, label } = presentation;
  const placementClass = {
    above: "inset-x-0 top-0 h-1/2 rounded-t-md",
    below: "inset-x-0 bottom-0 h-1/2 rounded-b-md",
    left: "inset-y-0 left-0 w-1/2 rounded-l-md",
    right: "inset-y-0 right-0 w-1/2 rounded-r-md",
  }[zone];

  return (
    <div
      data-drop-preview={pinned ? undefined : true}
      data-drop-blocked={pinned || undefined}
      data-drop-zone={zone}
      className={cn(
        "pointer-events-none absolute z-20 flex items-center justify-center",
        placementClass
      )}
      style={{
        backgroundColor: pinned ? undefined : "color-mix(in srgb, var(--primary) 10%, transparent)",
      }}
    >
      <DropHint
        Icon={pinned ? Pin : Icon}
        label={pinned ? "Panel Size Is Pinned" : label}
        panelTitle={panelTitle}
        className={pinned ? POPOVER_SURFACE_CLASS : undefined}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// LeafView
// ---------------------------------------------------------------------------

/** @param {{ node: import("./types.js").LeafNode, path: number[], style?: import("react").CSSProperties }} props */
export function LeafView({ node, path, style }) {
  const {
    state,
    removePanel,
    setFullscreen,
    setPanelControlsForPanel,
    resetPanelControlsForPanel,
    setPanelPinned,
    hoveredPanelId,
  } = useWorkspaceStore();
  const leafRef = useRef(null);
  const { dragState, dragLabel, hoverDrop } = useDrag();
  const chromeData = usePanelChromeData();
  const hidePanelHeaders = (chromeData?.hidePanelHeaders ?? chromeData?.compactPanels) === true;

  const visibleTabs = node.tabs.filter((id) => state.panelsById[id]);
  const activeTab = visibleTabs.includes(node.activeTab) ? node.activeTab : visibleTabs[0];
  const ActiveComponent = activeTab ? resolvePanelDefinition(state, activeTab)?.Component : null;
  const activeModuleId = activeTab ? resolvePanelModuleId(state, activeTab) : null;
  const panelControls = activeTab ? getPanelControls(state, activeTab) : null;
  const onPanelControlsChange = useCallback(
    (nextPanelControls) => {
      if (!activeTab) return;
      setPanelControlsForPanel(activeTab, nextPanelControls);
    },
    [activeTab, setPanelControlsForPanel]
  );
  const onPanelControlsReset = useCallback(() => {
    if (!activeTab) return;
    resetPanelControlsForPanel(activeTab);
  }, [activeTab, resetPanelControlsForPanel]);
  const zoneHint = getZoneHint(hoverDrop, path);
  const isDragging = !!dragState;
  const isPanelHoverHighlighted = hoveredPanelId != null && visibleTabs.includes(hoveredPanelId);
  const pinnedPanelsById = state.pinnedPanelsById ?? {};
  const slotPinnedId = visibleTabs.find((id) => pinnedPanelsById[id]) ?? null;
  const slotPinnedSize = slotPinnedId ? pinnedPanelsById[slotPinnedId] : null;
  const isActivePinned = activeTab ? Boolean(pinnedPanelsById[activeTab]) : false;
  const slotPinnedByOther = Boolean(slotPinnedId && slotPinnedId !== activeTab);
  const slotPinnedTitle = slotPinnedId ? resolvePanelDisplayName(state, slotPinnedId) : "";
  const pathAttr = JSON.stringify(path);
  const axisViewportData = usePanelAxisViewports(activeTab);
  const isSnapshot = useSnapshotMode();
  const isFile = useFileMode();
  // A zero-width flex item measures the space left for the plot after the axis row,
  // panel padding and gap. Its size is independent of the plot, so hiding labels
  // cannot start a resize loop. CSS tracks font/profile changes even with no header.
  const axisProbe = useRef(null);
  const [axesFit, setAxesFit] = useState(true);
  const needsAxisRow = [
    "loudness",
    "spectrum",
    "stereo-map",
    "spectrogram",
    "waveform",
    "vectorscope",
  ].includes(activeModuleId);
  const polar = activeModuleId === "vectorscope" && panelControls?.vectorscopeMode !== "lissajous";
  useLayoutEffect(() => {
    const probe = axisProbe.current;
    if (!probe || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setAxesFit(entry.contentRect.height >= 1));
    observer.observe(probe);
    return () => observer.disconnect();
  }, [needsAxisRow]);
  const axesCollapsed = needsAxisRow && !axesFit;
  const helpItems = activeModuleId
    ? resolvePanelHelpItems(activeModuleId, panelControls, {
        isSnapshot,
        isFile,
        hideAxesAndLabels: chromeData?.hideAxesAndLabels || axesCollapsed,
      })
    : null;
  const panelInstanceData = useMemo(
    () => ({
      panelControls,
      onPanelControlsChange: activeTab ? onPanelControlsChange : undefined,
      ...axisViewportData,
      axesCollapsed,
      panelVisible: !state.fullscreenId,
      panelInFullscreen: Boolean(activeTab && activeTab === state.fullscreenId),
      panelId: activeTab,
    }),
    [
      activeTab,
      axesCollapsed,
      axisViewportData,
      onPanelControlsChange,
      panelControls,
      state.fullscreenId,
    ]
  );

  function getCurrentLeafSize() {
    const el = leafRef.current;
    if (!el) return { width: 0, height: 0 };
    const rect = el.getBoundingClientRect();
    return {
      width: rect.width || el.offsetWidth || 0,
      height: rect.height || el.offsetHeight || 0,
    };
  }

  function togglePin() {
    if (!activeTab) return;
    setPanelPinned(activeTab, isActivePinned ? null : getCurrentLeafSize(), {
      splitSnapshots: measurePinSplits(
        state,
        path,
        leafRef.current,
        isActivePinned ? "unpin" : "pin"
      ),
    });
  }

  function handlePinClick(e) {
    e.stopPropagation();
    togglePin();
  }

  // Agent Control reaches the header's Pin and Fullscreen through the same functions as the
  // buttons, so a pin measures the rendered size exactly as a click does.
  useUiNavigationTarget(
    "panelPin",
    activeTab ?? "",
    activeTab ? { pinned: isActivePinned, toggle: togglePin } : {}
  );
  useUiNavigationTarget(
    "panelFullscreen",
    activeTab ?? "",
    activeTab ? { show: () => setFullscreen(activeTab) } : {}
  );

  const content = (
    <div
      ref={leafRef}
      data-leaf
      data-leaf-path={pathAttr}
      data-visual-panel-id={activeTab}
      data-ui-panel={activeTab}
      data-visual-capture-ready={activeTab ? "true" : undefined}
      className={cn(
        "relative flex min-h-0 flex-col overflow-hidden rounded-md",
        PANEL_SURFACE_CLASS,
        isPanelHoverHighlighted && "ring-2 ring-primary ring-offset-0",
        isDragging && zoneHint && "ring-1 ring-primary ring-offset-0"
      )}
      style={{
        ...style,
        ...(slotPinnedSize
          ? {
              width: slotPinnedSize.width,
              height: slotPinnedSize.height,
              alignSelf: "flex-start",
            }
          : null),
      }}
    >
      {isDragging && DROP_ZONE_PRESENTATION[zoneHint] ? (
        <DropPlacementPreview
          zone={zoneHint}
          panelTitle={dragLabel}
          pinned={Boolean(slotPinnedSize)}
        />
      ) : null}

      {/* Panel Header: tabs and actions */}
      {!hidePanelHeaders && (
        <div data-leaf-tabs className={PANEL_HEADER_BAR} onPointerDown={dismissOnHeaderPress}>
          {/* Tab placement hint */}
          {isDragging && zoneHint === "tabs" && (
            <DropHint
              Icon={Plus}
              label="Add as Tab"
              panelTitle={dragLabel}
              className="absolute left-1/2 top-full z-20 mt-1 -translate-x-1/2"
            />
          )}

          {visibleTabs.map((tabId, i) => (
            <TabPill
              key={tabId}
              tabId={tabId}
              isActive={tabId === activeTab}
              path={path}
              slotTabIndex={i}
              showClose={visibleTabs.length > 1}
            />
          ))}

          <div className={PANEL_HEADER_ACTIONS}>
            <PanelInstanceProvider value={panelInstanceData}>
              <PanelSettingsMenu
                panelId={activeTab}
                presentation="normal"
                activeTab={activeModuleId}
                panelTitle={activeTab ? resolvePanelDisplayName(state, activeTab) : undefined}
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
            <HoverTip
              tip={
                slotPinnedByOther
                  ? `Slot size locked by ${slotPinnedTitle}`
                  : isActivePinned
                    ? "Unpin Panel Size"
                    : "Pin Panel Size"
              }
            >
              <IconAction
                aria-label={isActivePinned ? "Unpin panel size" : "Pin panel size"}
                data-ui-part="pin"
                aria-pressed={isActivePinned}
                className={cn(
                  PANEL_HEADER_ACTION_BUTTON,
                  (isActivePinned || slotPinnedByOther) && "text-foreground"
                )}
                onClick={handlePinClick}
              >
                {isActivePinned ? (
                  <PinOff className={PANEL_HEADER_PIN_ICON} />
                ) : (
                  <Pin className={PANEL_HEADER_PIN_ICON} />
                )}
              </IconAction>
            </HoverTip>
            <IconAction
              aria-label="Fullscreen"
              tip="Enter Fullscreen"
              data-ui-part="fullscreen"
              className={PANEL_HEADER_ACTION_BUTTON}
              onClick={() => activeTab && setFullscreen(activeTab)}
            >
              <Maximize2 className="size-[length:var(--ui-icon)]" />
            </IconAction>
            {helpItems ? (
              <HelpPopover key={activeTab} items={helpItems} panelId={activeTab} />
            ) : null}
            <IconAction
              aria-label="close panel"
              tip="Close Panel"
              data-ui-part="close"
              className={PANEL_HEADER_ACTION_BUTTON}
              onClick={() => visibleTabs.forEach((id) => removePanel(id))}
            >
              <X className="size-[length:var(--ui-icon)]" />
            </IconAction>
          </div>
        </div>
      )}
      {/* Panel body */}
      <div data-leaf-body data-ui-part="body" className="flex min-h-0 flex-1 overflow-hidden">
        {needsAxisRow && (
          <span
            aria-hidden
            ref={axisProbe}
            className="pointer-events-none invisible w-0 shrink-0"
            style={{
              // Vectorscope also needs the correlation rail, a gap, and (in Polar) the pair label.
              height:
                activeModuleId === "vectorscope"
                  ? polar
                    ? "calc(100% - var(--ui-chart-x-axis-row-h) - var(--ui-font-s) - 32px)"
                    : "calc(100% - var(--ui-chart-x-axis-row-h) - 28px)"
                  : "calc(100% - var(--ui-chart-x-axis-row-h) - 12px)",
            }}
          />
        )}
        {ActiveComponent && shouldMountSplitBody(activeModuleId, state.fullscreenId) && (
          <PanelInstanceProvider value={panelInstanceData}>
            <ActiveComponent />
          </PanelInstanceProvider>
        )}
      </div>
    </div>
  );
  return (
    <PanelHistoryScope
      moduleId={activeModuleId}
      axisViewportData={axisViewportData}
      controls={panelControls}
    >
      {content}
    </PanelHistoryScope>
  );
}
