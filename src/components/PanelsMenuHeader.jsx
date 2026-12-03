import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog.jsx";
import { HoverTip } from "@/components/HoverTip.jsx";
import { ManagementIconAction } from "@/components/ManagementRow.jsx";
import { POPOVER_HEADER_CLASS, POPOVER_TITLE_CLASS } from "@/components/ui/surfaceStyles.js";

/**
 * @param {{
 *   isDefault: boolean,
 *   onReset: () => void,
 *   resetDescription?: string,
 *   resetConfirmation?: { armed: boolean, setArmed: (armed: boolean) => void },
 * }} props
 */
export function PanelsMenuHeader({
  isDefault,
  onReset,
  resetDescription = "This will restore the default panels, layout, and panel settings.",
  resetConfirmation,
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = resetConfirmation?.armed ?? localOpen;
  const setOpen = resetConfirmation?.setArmed ?? setLocalOpen;

  return (
    <>
      <header className={`${POPOVER_HEADER_CLASS} justify-between`}>
        <h1 className={POPOVER_TITLE_CLASS}>Panels</h1>
        <HoverTip tip={isDefault ? "Using Defaults" : "Reset Layout"} align="end">
          <ManagementIconAction
            label="Reset layout"
            icon={<RotateCcw className="size-[length:var(--ui-icon-management-action)]" />}
            disabled={isDefault}
            onClick={() => setOpen(true)}
          />
        </HoverTip>
      </header>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Reset Panel Layout?"
        description={resetDescription}
        confirmLabel="Reset Layout"
        onConfirm={onReset}
      />
    </>
  );
}
