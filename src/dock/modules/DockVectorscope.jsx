import { dockPanelIdentity } from "../../analysis/analysisRequests.js";
import { usePanelChromeData } from "../../workspace/AudioDataContext.jsx";
import { VectorscopePanel } from "../../components/panels/VectorscopePanel.jsx";
import { PanelInstanceProvider } from "../../workspace/AudioDataContext.jsx";
import { normalizeDockModuleControls } from "../dockModuleControls.js";

/** @param {{ controls?: import("../dockModuleControls.js").DockModuleProps<"correlation"> }} props */
export function DockVectorscope({ controls = {} }) {
  const panelControls = normalizeDockModuleControls("correlation", controls);
  return (
    <div className="flex h-full min-h-0 min-w-0" data-testid="dock-vectorscope">
      <PanelInstanceProvider
        value={{
          panelId: controls?.panelId ? dockPanelIdentity(controls.panelId) : undefined,
          panelControls,
        }}
      >
        <VectorscopePanel
          showAxes={usePanelChromeData()?.hideAxesAndLabels !== true}
          compact
          className="px-[var(--ui-space-2)] py-[var(--ui-space-1)] [--ui-chart-x-axis-row-h:var(--ui-font-s)]"
        />
      </PanelInstanceProvider>
    </div>
  );
}
