import { dockPanelIdentity } from "../../analysis/analysisRequests.js";
import { dockFrequencyViewport } from "../dockFrequencyViewport.js";
import { usePanelChromeData } from "../../workspace/AudioDataContext.jsx";
import { StereoMapPanel } from "../../components/panels/StereoMapPanel.jsx";
import { normalizeDockModuleControls } from "../dockModuleControls.js";
import { PanelInstanceProvider } from "../../workspace/AudioDataContext.jsx";

/**
 * The shared chart keeps its interactions and snapshot state at every Dock height.
 * @param {{ controls?: any }} props
 */
export function DockStereoMap({ controls }) {
  const panelControls = normalizeDockModuleControls("stereoMap", controls);
  return (
    <div className="flex h-full min-h-0 min-w-0" data-testid="dock-stereo-map">
      <PanelInstanceProvider
        value={{
          panelId: controls?.panelId ? dockPanelIdentity(controls.panelId) : undefined,
          ...dockFrequencyViewport(
            "stereo-map",
            panelControls,
            controls?.sharedFrequencyViewport,
            controls?.onSharedFrequencyChange,
            (next) => controls?.onDockPanelControlsChange?.(controls.panelId, next)
          ),
          panelControls,
          onPanelControlsChange: (next) =>
            controls?.onDockPanelControlsChange?.(controls.panelId, next),
        }}
      >
        <StereoMapPanel
          showAxes={usePanelChromeData()?.hideAxesAndLabels !== true}
          className="px-[var(--ui-space-2)] py-[var(--ui-space-1)] [--ui-chart-inset-top:0px]"
        />
      </PanelInstanceProvider>
    </div>
  );
}
