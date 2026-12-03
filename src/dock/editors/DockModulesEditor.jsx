import { useEffect, useMemo, useState } from "react";
import { Check, Pencil, Plus, Settings2, Trash2, X } from "lucide-react";
import { InlineConfirm } from "../../components/InlineConfirm.jsx";
import {
  MANAGEMENT_ROW_ACTIONS_CLASS,
  MANAGEMENT_ROW_CLASS,
  ManagementIconAction,
} from "../../components/ManagementRow.jsx";
import { AddButton } from "../../components/AddButton.jsx";
import { TruncatingLabel } from "../../components/TruncatingLabel.jsx";
import { MODULE_REGISTRY } from "../../workspace/registry.jsx";
import { resolvePanelDisplayName } from "../../workspace/panelInstances.js";
import { SortableList } from "@/components/ui/sortable-list.jsx";
import {
  DOCK_PANEL_MODULE_IDS,
  dockModuleIdForPanelModuleId,
  panelModuleIdForDockModuleId,
} from "../dockLayout.js";
import { DOCK_MODULE_REGISTRY } from "../registry.jsx";
import { DockEditorShell } from "./DockEditorShell.jsx";
import { PanelsMenuHeader } from "../../components/PanelsMenuHeader.jsx";
import { DragHandle } from "@/components/ui/drag-handle";
import { MenuRow } from "@/components/ui/row";
import { useUiNavigationTarget, useUiSurface } from "../../uiNavigation/UiNavigationContext.jsx";

const DOCK_ONLY_PANEL_META = {};

function DockModuleRow({
  panel,
  title,
  handle,
  onRename,
  onRemove,
  onHover,
  onOpenSettings,
  vectorscopeSettingsAvailable,
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const def = MODULE_REGISTRY[panel.moduleId] ?? DOCK_ONLY_PANEL_META[panel.moduleId];
  const dockEntry = DOCK_MODULE_REGISTRY[dockModuleIdForPanelModuleId(panel.moduleId)];

  const startRename = () => {
    setDraft(panel.customTitle ?? title);
    setEditing(true);
  };

  const commitRename = () => {
    onRename(panel.id, draft);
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
          // `size={1}`, not the default 20: keeps the input's intrinsic width from widening the
          // shrink-to-fit editor; `flex-1` fills the width the module rows already set.
          size={1}
          className="flex h-[var(--ui-control-h)] min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 py-1 text-xs"
          autoFocus
        />
        <ManagementIconAction
          icon={<Check className="size-[length:var(--ui-icon-management-action)]" />}
          label={`Save ${title} name`}
          tip="Save"
          onClick={commitRename}
        />
        <ManagementIconAction
          icon={<X className="size-[length:var(--ui-icon-management-action)]" />}
          label={`Cancel ${title} rename`}
          tip="Cancel"
          onClick={() => setEditing(false)}
        />
      </div>
    );
  }

  return (
    <div
      data-testid={`dock-panel-row-${panel.id}`}
      className={MANAGEMENT_ROW_CLASS}
      onMouseEnter={() => onHover?.(panel.id)}
      onMouseLeave={() => onHover?.(null)}
    >
      <DragHandle aria-label={`Reorder ${title}`} {...handle} className="-ml-1" />
      {def?.Icon ? (
        <span className="flex shrink-0 text-muted-foreground">
          <def.Icon className="size-[1.25em]" />
        </span>
      ) : null}
      <TruncatingLabel text={title} className="min-w-0 flex-1 text-left text-foreground" />
      <span className={MANAGEMENT_ROW_ACTIONS_CLASS}>
        {dockEntry?.settingsFamily &&
        (panel.moduleId !== "vectorscope" || vectorscopeSettingsAvailable) ? (
          <ManagementIconAction
            icon={<Settings2 className="size-[length:var(--ui-icon-management-action)]" />}
            label={`${title} settings`}
            tip="Settings"
            onClick={() => onOpenSettings(panel.id)}
          />
        ) : null}
        <ManagementIconAction
          icon={<Pencil className="size-[length:var(--ui-icon-management-action)]" />}
          label={`Rename ${title}`}
          tip="Rename"
          onClick={startRename}
        />
        <InlineConfirm
          onConfirm={() => onRemove(panel.id)}
          confirmLabel={`Confirm delete ${title}`}
          cancelLabel={`Cancel delete ${title}`}
          trigger={(arm) => (
            <ManagementIconAction
              icon={<Trash2 className="size-[length:var(--ui-icon-management-action)]" />}
              label={`Delete ${title}`}
              tip="Delete"
              onClick={arm}
              className="hover:text-destructive"
            />
          )}
        />
      </span>
    </div>
  );
}

function buildDisplayState(panels) {
  const panelsById = Object.fromEntries(panels.map((panel) => [panel.id, panel]));
  const panelOrder = panels.map((panel) => panel.id);
  return { panelsById, panelOrder };
}

/**
 * @param {string} panelId
 */
const resolveDockPanelDisplayName = resolvePanelDisplayName;

/**
 * @param {{
 *   panels: any[],
 *   modules?: any[],
 *   vectorscopeSettingsAvailable?: boolean,
 *   onAdd: (...args: any[]) => any,
 *   onRename: (...args: any[]) => any,
 *   onRemove: (...args: any[]) => any,
 *   onReorder: (...args: any[]) => any,
 *   onReset: (...args: any[]) => any,
 *   isDefault?: boolean,
 *   onHover: (...args: any[]) => any,
 *   onOpenSettings: (...args: any[]) => any,
 * }} props
 */
export function DockModulesEditor({
  panels,
  modules,
  vectorscopeSettingsAvailable = false,
  onAdd,
  onRename,
  onRemove,
  onReorder,
  onReset,
  isDefault = false,
  onHover,
  onOpenSettings,
}) {
  const panelList = useMemo(
    () =>
      panels ??
      (modules ?? []).map((moduleId) => ({
        id: moduleId,
        moduleId: panelModuleIdForDockModuleId(moduleId),
      })),
    [modules, panels]
  );
  const panelIds = useMemo(() => panelList.map((panel) => panel.id), [panelList]);
  const [adding, setAdding] = useState(false);
  const [resetArmed, setResetArmed] = useState(false);
  useUiNavigationTarget("addPanel", { show: () => setAdding(true) });
  useUiNavigationTarget("dockPanelReset", {
    show: () => {
      setAdding(false);
      setResetArmed(true);
    },
  });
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

  useEffect(() => () => onHover?.(null), [onHover]);

  const panelsById = useMemo(
    () => new Map(panelList.map((panel) => [panel.id, panel])),
    [panelList]
  );
  const displayState = buildDisplayState(panelList);

  if (adding) {
    return (
      <DockEditorShell title="Add Panel" onBack={() => setAdding(false)}>
        <div className="mt-1 grid grid-cols-1 gap-0">
          {DOCK_PANEL_MODULE_IDS.map((id) => {
            const entry = MODULE_REGISTRY[id] ?? DOCK_ONLY_PANEL_META[id];
            return (
              <MenuRow
                key={id}
                onClick={() => onAdd(id)}
                className="group px-2 text-foreground focus-within:bg-ui-hover"
              >
                <span className="flex shrink-0 text-muted-foreground">
                  {entry?.Icon ? (
                    <entry.Icon className="size-[1.25em]" />
                  ) : (
                    <Plus className="size-[1.25em]" />
                  )}
                </span>
                <span className="truncate">{entry?.title ?? id}</span>
              </MenuRow>
            );
          })}
        </div>
      </DockEditorShell>
    );
  }

  return (
    <DockEditorShell
      header={
        <PanelsMenuHeader
          isDefault={isDefault}
          resetConfirmation={{ armed: resetArmed, setArmed: setResetArmed }}
          onReset={onReset}
          resetDescription="This will restore the default Dock panels, layout, panel settings, and Dock height."
        />
      }
    >
      <div className="flex min-h-full min-w-0 flex-col">
        {panelList.length ? (
          <SortableList
            ids={panelIds}
            onReorder={onReorder}
            data-testid="dock-module-order-list"
            className="grid grid-cols-1 gap-0"
            renderRow={(id, _index, handle) => (
              <DockModuleRow
                panel={panelsById.get(id)}
                title={resolveDockPanelDisplayName(displayState, id)}
                handle={handle}
                onRename={onRename}
                onRemove={onRemove}
                onHover={onHover}
                onOpenSettings={onOpenSettings}
                vectorscopeSettingsAvailable={vectorscopeSettingsAvailable}
              />
            )}
          />
        ) : (
          <p className="px-2 py-1 text-[length:var(--ui-fs-control)] text-muted-foreground">
            No panels
          </p>
        )}

        <div className="mt-1 pt-1">
          <AddButton label="Add Panel" onClick={() => setAdding(true)} />
        </div>
      </div>
    </DockEditorShell>
  );
}
