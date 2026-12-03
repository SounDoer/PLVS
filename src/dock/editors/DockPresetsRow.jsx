import { PresetsPopoverContent } from "../../components/PresetsPopover.jsx";
import { SharesetsBrowseButton } from "../../components/SharesetsBrowseButton.jsx";
import { DockEditorShell } from "./DockEditorShell.jsx";

export function DockPresetsRow({ presets, onExport = undefined, onBrowse = undefined }) {
  return (
    <DockEditorShell
      title="Presets"
      headerAction={<SharesetsBrowseButton category="presets" onOpen={onBrowse} />}
    >
      <PresetsPopoverContent presets={presets} showTitle={false} onExport={onExport} />
    </DockEditorShell>
  );
}
