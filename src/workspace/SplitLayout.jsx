import { memo, useCallback } from "react";
import { dismissOnHeaderPress } from "../lib/popoverDismissal.js";
import { useWorkspaceStore } from "./WorkspaceContext.jsx";
import { WorkspaceLayout } from "./WorkspaceSurface.jsx";
import { LeafView } from "./LeafView.jsx";
import { PanelView } from "./PanelBody.jsx";
import { useDesktopPanel } from "./useDesktopPanel.js";
import { DesktopPanelActions } from "./DesktopPanelActions.jsx";
import { PanelHeader } from "./PanelHeader.jsx";
import { LAYER_FLOATING } from "../components/ui/layers.js";
export { getSplitSizingContext, getSplitChildStyle, getPinnedSizeForNode } from "./SplitView.jsx";
import { useUiNavigationTarget, useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";

import { ResizeDivider } from "./ResizeDivider.jsx";
export { getSubtreeMinSize, resolveSplitDragDelta } from "./ResizeDivider.jsx";

function SplitDivider(props) {
  const { state, resizeChildren } = useWorkspaceStore();
  return <ResizeDivider {...props} state={state} resizeChildren={resizeChildren} />;
}

// ---------------------------------------------------------------------------
// FullscreenOverlay
// ---------------------------------------------------------------------------

function FullscreenOverlay() {
  const { state, setFullscreen } = useWorkspaceStore();
  const { fullscreenId } = state;
  const { view, onReset } = useDesktopPanel(fullscreenId);
  const isPinned = Boolean(fullscreenId && state.pinnedPanelsById?.[fullscreenId]);
  const showing = Boolean(fullscreenId && view.ActiveComponent);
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

  return (
    <PanelView
      view={view}
      fullscreen
      data-visual-panel-id={fullscreenId}
      data-visual-capture-ready="true"
      className={LAYER_FLOATING}
      tabIndex={-1}
      header={
        <PanelHeader
          state={state}
          tabs={[fullscreenId]}
          activeId={fullscreenId}
          onPointerDown={dismissOnHeaderPress}
        >
          <DesktopPanelActions
            fullscreen
            state={state}
            instance={view.instance}
            onReset={onReset}
            onFullscreen={() => setFullscreen(null)}
          />
        </PanelHeader>
      }
    />
  );
}

// ---------------------------------------------------------------------------
// SplitLayout

export const SplitLayout = memo(function SplitLayout() {
  const { state, setFullscreen } = useWorkspaceStore();
  const restore = useCallback(() => setFullscreen(null), [setFullscreen]);
  return (
    <WorkspaceLayout
      data-visual-capture-surface="workspace"
      data-visual-capture-ready="true"
      state={state}
      Leaf={LeafView}
      Divider={SplitDivider}
      onRestore={state.fullscreenId ? restore : null}
      overlay={state.fullscreenId ? <FullscreenOverlay /> : null}
    />
  );
});
