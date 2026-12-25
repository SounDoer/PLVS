import { PanelSettingsMenu } from "../components/PanelSettingsMenu.jsx";
import { HelpPopover } from "../components/HelpPopover.jsx";
import { resolvePanelHelpItems } from "../components/panels/chartHelp.js";
import {
  PanelInstanceProvider,
  useFileMode,
  usePanelChromeData,
  useSnapshotMode,
} from "./AudioDataContext.jsx";
import { PanelExpandAction } from "./PanelHeader.jsx";
import { resolvePanelDisplayName, resolvePanelModuleId } from "./panelInstances.js";

// Keep editor imports and action registration out of the read-only viewer.
export function DesktopPanelActions({
  state,
  instance,
  onReset,
  onFullscreen,
  fullscreen = false,
  pin = null,
  children = null,
}) {
  const { panelId, panelControls, onPanelControlsChange, axesCollapsed } = instance;
  const moduleId = resolvePanelModuleId(state, panelId);
  const chrome = usePanelChromeData();
  const helpItems = resolvePanelHelpItems(moduleId, panelControls, {
    isSnapshot: useSnapshotMode(),
    isFile: useFileMode(),
    hideAxesAndLabels: chrome?.hideAxesAndLabels || axesCollapsed,
  });
  return (
    <>
      <PanelInstanceProvider value={instance}>
        <PanelSettingsMenu
          panelId={panelId}
          presentation={fullscreen ? "fullscreen" : "normal"}
          activeTab={moduleId}
          panelTitle={resolvePanelDisplayName(state, panelId)}
          channelCount={chrome?.channelCount ?? 0}
          vectorscopeOptions={chrome?.vectorscopePairOptions ?? []}
          stereoMapPairOptions={chrome?.stereoMapPairOptions ?? []}
          stereoMapPairDisplayLabel={chrome?.stereoMapPairDisplayLabel ?? ""}
          spectrumOptions={chrome?.spectrumChannelOptions ?? []}
          spectrumViewLegend={chrome?.spectrumViewLegend ?? null}
          panelControls={panelControls}
          onPanelControlsChange={onPanelControlsChange}
          onPanelControlsReset={onReset}
        />
      </PanelInstanceProvider>
      {pin}
      <PanelExpandAction
        expanded={fullscreen}
        label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
        tip={fullscreen ? "Exit Fullscreen" : "Enter Fullscreen"}
        onClick={onFullscreen}
      />
      {helpItems ? <HelpPopover key={panelId} items={helpItems} panelId={panelId} /> : null}
      {children}
    </>
  );
}
