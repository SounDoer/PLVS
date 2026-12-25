import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { PanelInstanceProvider } from "./AudioDataContext.jsx";
import { PanelFrame } from "./PanelFrame.jsx";
import { PanelHistoryScope } from "./PanelHistoryScope.jsx";
import { resolvePanelDefinition } from "./registry.jsx";
import { getPanelControls } from "./panelControlInstances.js";
import { resolvePanelAxes } from "./axisViewports.js";
import { shouldMountSplitBody } from "./panelVisibility.js";

function usePanelFit(activeModuleId, panelControls) {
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
  return { axesCollapsed, axisProbe, needsAxisRow, polar };
}

// A viewer omits the editor entirely. Local enlargement keeps its own panel
// visible and only suspends siblings that can rebuild from shared data.
export function usePanelView(state, panelId, hiddenBy = null, editor = null) {
  const definition = resolvePanelDefinition(state, panelId);
  const moduleId = definition?.id;
  const panelControls = useMemo(
    () => (panelId ? getPanelControls(state, panelId) : null),
    [panelId, state]
  );
  const axisViewports = useMemo(() => resolvePanelAxes(state, panelId), [panelId, state]);
  const fit = usePanelFit(moduleId, panelControls);
  const { axesCollapsed } = fit;
  const instance = useMemo(
    () => ({
      ...editor,
      readOnly: !editor,
      panelId,
      panelControls,
      axisViewports,
      axesCollapsed,
      panelVisible: !hiddenBy,
      panelInFullscreen: !!hiddenBy && hiddenBy === panelId,
    }),
    [editor, panelId, panelControls, axisViewports, axesCollapsed, hiddenBy]
  );
  const ActiveComponent = shouldMountSplitBody(moduleId, hiddenBy) ? definition?.Component : null;
  return { moduleId, fit, instance, ActiveComponent };
}

export function PanelView({ view, header, ...frameProps }) {
  const { moduleId, fit, instance, ActiveComponent } = view;
  return (
    <PanelHistoryScope
      moduleId={moduleId}
      axisViewportData={instance}
      controls={instance.panelControls}
    >
      <PanelFrame header={header} data-ui-panel={instance.panelId} {...frameProps}>
        <PanelBody
          fit={fit}
          activeModuleId={moduleId}
          panelInstanceData={instance}
          ActiveComponent={ActiveComponent}
        />
      </PanelFrame>
    </PanelHistoryScope>
  );
}

function PanelBody({ fit, activeModuleId, panelInstanceData, ActiveComponent }) {
  const { axisProbe, needsAxisRow, polar } = fit;
  return (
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
      {ActiveComponent && (
        <PanelInstanceProvider value={panelInstanceData}>
          <ActiveComponent />
        </PanelInstanceProvider>
      )}
    </div>
  );
}
