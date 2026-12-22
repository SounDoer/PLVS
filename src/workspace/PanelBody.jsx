import { useLayoutEffect, useRef, useState } from "react";
import { PanelInstanceProvider } from "./AudioDataContext.jsx";

export function usePanelFit(activeModuleId, panelControls) {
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

export function PanelBody({ fit, activeModuleId, panelInstanceData, ActiveComponent }) {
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
