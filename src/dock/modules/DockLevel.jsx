import { dockPanelIdentity } from "../../analysis/analysisRequests.js";
import { usePanelChromeData } from "../../workspace/AudioDataContext.jsx";
import { LevelMeterPanel } from "../../components/panels/LevelMeterPanel.jsx";
import { normalizeDockModuleControls } from "../dockModuleControls.js";
import { PanelInstanceProvider } from "../../workspace/AudioDataContext.jsx";

/**
 * The shared chart keeps its interactions and snapshot state at every Dock height.
 * @param {{ controls?: any }} props
 */
export function DockLevel({ controls }) {
  const panelControls = normalizeDockModuleControls("level", controls);
  return (
    <div className="flex h-full min-h-0 min-w-0" data-testid="dock-level">
      <PanelInstanceProvider
        value={{
          panelId: controls?.panelId ? dockPanelIdentity(controls.panelId) : undefined,
          panelControls,
          onPanelControlsChange: (next) =>
            controls?.onDockPanelControlsChange?.(controls.panelId, next),
        }}
      >
        <LevelMeterPanel
          showAxes={usePanelChromeData()?.hideAxesAndLabels !== true}
          className="px-[var(--ui-space-2)] py-[var(--ui-space-1)] [--ui-chart-inset-top:0px]"
        />
      </PanelInstanceProvider>
    </div>
  );
}
