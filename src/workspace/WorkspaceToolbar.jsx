import { Check, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { InlineConfirm } from "@/components/InlineConfirm.jsx";
import {
  MANAGEMENT_ROW_ACTIONS_CLASS,
  MANAGEMENT_ROW_CLASS,
  ManagementIconAction,
} from "@/components/ManagementRow.jsx";
import { AddButton } from "@/components/AddButton";
import { ConfirmDialog } from "@/components/ConfirmDialog.jsx";
import { PanelSettingsHeader } from "@/components/PanelSettingsHeader.jsx";
import { TruncatingLabel } from "@/components/TruncatingLabel.jsx";
import { POPOVER_HEADER_CLASS, POPOVER_TITLE_CLASS } from "@/components/ui/surfaceStyles.js";
import { cn } from "@/lib/utils";
import { useDrag } from "./DragContext.jsx";
import { MODULE_REGISTRY, resolvePanelDefinition } from "./registry.jsx";
import { useWorkspaceStore } from "./WorkspaceContext.jsx";
import { resolvePanelDisplayName } from "./panelInstances.js";
import { workspaceUsesDefaults } from "./constants.js";
import { useUiNavigationTarget, useUiSurface } from "@/uiNavigation/UiNavigationContext.jsx";
import { DragHandle } from "@/components/ui/drag-handle";
import { HoverTip } from "@/components/HoverTip";
import { RowAction } from "@/components/ui/row";

function PanelRow({ panelId }) {
  const { state, removePanel, renamePanel, setHoveredPanelId } = useWorkspaceStore();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const title = resolvePanelDisplayName(state, panelId);
  const def = resolvePanelDefinition(state, panelId);

  const startRename = () => {
    setDraft(state.panelsById[panelId]?.customTitle ?? title);
    setEditing(true);
  };

  const commitRename = () => {
    renamePanel(panelId, draft);
    setEditing(false);
  };

  if (editing) {
    return (
      <div className="flex w-full items-center gap-1 rounded-xs px-2 py-1">
        <input
          type="text"
          aria-label={`Rename ${title}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") commitRename();
            if (event.key === "Escape") setEditing(false);
          }}
          // `size={1}` + `flex-1`: fill the row without the input's text inflating the `w-max`
          // popover; `min-w-0` scrolls a long value inside the field instead of pushing the
          // shrink-0 confirm/cancel buttons off-panel.
          size={1}
          className="h-[var(--ui-control-h)] min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 py-1 text-[length:var(--ui-fs-control)]"
          autoFocus
        />
        <ManagementIconAction
          label={`Save ${title} name`}
          tip="Save"
          icon={<Check className="size-[length:var(--ui-icon-management-action)]" />}
          className="shrink-0"
          onClick={commitRename}
        />
        <ManagementIconAction
          label={`Cancel ${title} rename`}
          tip="Cancel"
          icon={<X className="size-[length:var(--ui-icon-management-action)]" />}
          className="shrink-0"
          onClick={() => setEditing(false)}
        />
      </div>
    );
  }

  return (
    <div
      data-ui-target={`panels-menu:${panelId}`}
      className={cn(MANAGEMENT_ROW_CLASS, "min-w-44")}
      onMouseEnter={() => setHoveredPanelId(panelId)}
      onMouseLeave={() => setHoveredPanelId(null)}
    >
      {def?.Icon ? (
        <span className="flex shrink-0 text-muted-foreground">
          <def.Icon className="size-[1.25em]" />
        </span>
      ) : null}
      <TruncatingLabel text={title} className="min-w-0 flex-1 text-left text-foreground" />
      <span className={MANAGEMENT_ROW_ACTIONS_CLASS}>
        <ManagementIconAction
          label={`Rename ${title}`}
          tip="Rename"
          icon={<Pencil className="size-[length:var(--ui-icon-management-action)]" />}
          onClick={startRename}
        />
        <InlineConfirm
          onConfirm={() => removePanel(panelId)}
          confirmLabel={`Confirm delete ${title}`}
          cancelLabel={`Cancel delete ${title}`}
          trigger={(arm) => (
            <ManagementIconAction
              label={`Delete ${title}`}
              tip="Delete"
              icon={<Trash2 className="size-[length:var(--ui-icon-management-action)]" />}
              className="hover:text-destructive"
              onClick={arm}
            />
          )}
        />
      </span>
    </div>
  );
}

function AddModuleRow({ id, title, Icon, onAdd }) {
  const { onCreateMouseDown } = useDrag();

  return (
    <div data-ui-target={`add-panel:${id}`} className={cn(MANAGEMENT_ROW_CLASS, "text-foreground")}>
      <RowAction onClick={() => onAdd(id)}>
        <span className="flex shrink-0 text-muted-foreground">
          <Icon className="size-[1.25em]" />
        </span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
      </RowAction>
      <span className={MANAGEMENT_ROW_ACTIONS_CLASS}>
        <DragHandle
          aria-label={`Drag ${title} to place`}
          tip="Drag to Place"
          tipSide="bottom"
          onMouseDown={(e) => onCreateMouseDown(e, id)}
        />
      </span>
    </div>
  );
}

function AddModuleView({ onAdd, onBack }) {
  return (
    <>
      <PanelSettingsHeader title="Add Panel" onBack={onBack} />
      {/* `grid-cols-1` (= minmax(0,1fr)) constrains the column to the popover width; a bare grid
          makes an implicit auto column that sizes to the longest name and overflows the max-w cap,
          so `truncate` on the rows never kicks in. */}
      <div className="mt-1 grid w-full min-w-0 grid-cols-1 gap-0">
        {Object.values(MODULE_REGISTRY).map(({ id, title, Icon }) => (
          <AddModuleRow key={id} id={id} title={title} Icon={Icon} onAdd={onAdd} />
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Panels Popover - manage panel instances from the header
// ---------------------------------------------------------------------------

/** @param {{ resetConfirmation?: { armed: boolean, setArmed: (armed: boolean) => void } }} [props] */
export function ModulesPopoverContent({ resetConfirmation } = {}) {
  const { state, addPanel, resetWorkspace, setHoveredPanelId } = useWorkspaceStore();
  const panelIds = state.panelOrder.filter((id) => state.panelsById[id]);
  const isDefault = workspaceUsesDefaults(state);
  const [adding, setAdding] = useState(false);
  const [internalConfirmingReset, setInternalConfirmingReset] = useState(false);
  const confirmingReset = resetConfirmation?.armed ?? internalConfirmingReset;
  const setConfirmingReset = resetConfirmation?.setArmed ?? setInternalConfirmingReset;

  useEffect(() => () => setHoveredPanelId(null), [setHoveredPanelId]);
  // `ui show add-panel` opens the list the Add Panel button opens; the Panels menu must be open.
  useUiNavigationTarget("addPanel", { show: () => setAdding(true) });
  useUiSurface({
    active: adding,
    kind: "addPanel",
    origin: "navigable",
    blocking: false,
    dismissible: true,
    supportedActions: ["close"],
    target: {},
    onClose: () => setAdding(false),
  });

  if (adding) {
    return <AddModuleView onAdd={addPanel} onBack={() => setAdding(false)} />;
  }

  return (
    <>
      <header className={`${POPOVER_HEADER_CLASS} justify-between`}>
        <p className={POPOVER_TITLE_CLASS}>Panels</p>
        <HoverTip tip={isDefault ? "Using Defaults" : "Reset Layout"} align="end">
          <ManagementIconAction
            label="Reset layout"
            icon={<RotateCcw className="size-[length:var(--ui-icon-management-action)]" />}
            disabled={isDefault}
            onClick={() => setConfirmingReset(true)}
          />
        </HoverTip>
      </header>
      {/* `grid-cols-1` (= minmax(0,1fr)) constrains the column to the popover width; a bare grid
          makes an implicit auto column that sizes to the longest name and overflows the max-w cap,
          so `truncate` on the rows never kicks in. */}
      <div className="grid grid-cols-1 w-full min-w-0 gap-0">
        {panelIds.map((panelId) => (
          <PanelRow key={panelId} panelId={panelId} />
        ))}
        {panelIds.length === 0 ? (
          <p className="px-2 py-1 text-[length:var(--ui-fs-control)] text-muted-foreground">
            No panels
          </p>
        ) : null}
      </div>
      <div className="mt-1 pt-1">
        <AddButton
          label="Add Panel"
          data-ui-target="panels-menu:add"
          onClick={() => setAdding(true)}
        />
      </div>
      <ConfirmDialog
        open={confirmingReset}
        onOpenChange={setConfirmingReset}
        title="Reset Panel Layout?"
        description="This will restore the default panels, layout, and panel settings."
        confirmLabel="Reset Layout"
        onConfirm={resetWorkspace}
      />
    </>
  );
}
