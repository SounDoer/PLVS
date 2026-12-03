import { SpatialScopePanel } from "../../components/panels/SpatialScopePanel.jsx";
import { PanelInstanceProvider } from "../../workspace/AudioDataContext.jsx";
import { normalizeDockModuleControls } from "../dockModuleControls.js";

/** @param {{ controls?: import("../dockModuleControls.js").DockModuleProps<"spatial-scope"> }} props */
export function DockSpatialScope({ controls }) {
  return (
    <div className="flex h-full min-h-0 min-w-0 px-[var(--ui-dock-pad-x)] py-[var(--ui-dock-pad-y)]">
      <PanelInstanceProvider
        value={{
          panelControls: normalizeDockModuleControls("spatial-scope", controls),
          onPanelControlsChange: (next) =>
            controls?.onDockPanelControlsChange?.(controls.panelId, next),
        }}
      >
        <SpatialScopePanel />
      </PanelInstanceProvider>
    </div>
  );
}
