import { Button } from "./ui/button.jsx";
import { useMemo, useRef, useState } from "react";
import { Check, Download, Pencil, RefreshCw, Trash2, X } from "lucide-react";
import { AddButton } from "@/components/AddButton";
import { InlineConfirm } from "@/components/InlineConfirm.jsx";
import {
  LIST_ACTIONS_CLASS,
  MANAGEMENT_ROW_ACTIONS_CLASS,
  ManagementIconAction,
} from "@/components/ManagementRow.jsx";
import { NamedOptionContent } from "@/components/NamedOptionContent.jsx";
import { POPOVER_HEADER_CLASS, POPOVER_TITLE_CLASS } from "@/components/ui/surfaceStyles.js";
import { cn } from "@/lib/utils";
import { SortableList } from "@/components/ui/sortable-list.jsx";
import { DragHandle } from "@/components/ui/drag-handle";
import { RowAction } from "@/components/ui/row";
import { SharesetsBrowseButton } from "./SharesetsBrowseButton.jsx";

const NOOP_PRESETS = {
  list: [],
  activeId: null,
  save: () => {},
  apply: () => {},
  update: () => {},
  rename: () => {},
  remove: () => {},
  reorder: () => {},
};

/**
 * Popover body for preset management. Receives the `presets` controller
 * from usePresets(). Whole-row click applies; row-tail icons do
 * Update / Rename / Delete. Rename is inline.
 * @param {{ presets?: import("../hooks/usePresets.js").PresetsEditor, showTitle?: boolean, onExport?: (...args: any[]) => any }} props
 */
export function PresetsPopoverContent({
  presets = NOOP_PRESETS,
  showTitle = true,
  onExport = () => {},
}) {
  // Apply, Add and Update capture or replace the whole scene, so they are refused while a
  // draft-style editor is open. The controller refuses them whatever this renders; showing them
  // disabled is what makes the refusal legible, and the caption below says how to clear it.
  //
  // Deliberately not per-preset: a preset that carries no dock state is no safer to apply than one
  // that does, and a rule that depended on the row's contents could not be read off the screen.
  const blocked = presets.blocked === true;
  const blockedClass = "disabled:opacity-50";
  const [confirmToken, setConfirmToken] = useState(null);
  const input = useRef(null);
  const changed = presets.conflictToken && presets.list.find((p) => p.id === presets.activeId);
  const [name, setName] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [drafts, setDrafts] = useState({});
  const newPresetPlaceholder =
    presets.list.length === 0 ? "Name your first preset" : "New preset name";

  const presetIds = useMemo(() => presets.list.map((preset) => preset.id), [presets.list]);
  const presetsById = useMemo(
    () => new Map(presets.list.map((preset) => [preset.id, preset])),
    [presets.list]
  );

  // The Dock proxy returns no result. Refusals on Desktop leave the scene
  // untouched and the menu explains a block or a changed Preset.
  const runPresetAction = (result) => {
    if (result && typeof result.catch === "function") result.catch(() => {});
    return result;
  };

  const handleSave = () => {
    if (blocked) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    const result = runPresetAction(presets.save(trimmed));
    if (result && typeof result.then === "function") {
      result.then(
        (v) => {
          if (v !== false) setName("");
        },
        () => {}
      );
      return;
    }
    if (result !== false) setName("");
  };

  const startRename = (preset) => {
    setEditingId(preset.id);
    setDrafts((c) => ({ ...c, [preset.id]: preset.name ?? "" }));
  };

  const cancelRename = () => setEditingId(null);

  const commitRename = (id) => {
    const trimmed = (drafts[id] ?? "").trim();
    if (!trimmed) return;
    presets.rename(id, trimmed);
    setEditingId(null);
  };

  return (
    <div className="flex min-h-0 min-w-[min(calc(15em+4rem),100%)] flex-col overflow-y-auto text-[length:var(--ui-font-m)]">
      {showTitle ? (
        <header className={POPOVER_HEADER_CLASS}>
          <p className={`flex-1 ${POPOVER_TITLE_CLASS}`}>Presets</p>
          <SharesetsBrowseButton category="presets" />
        </header>
      ) : null}
      {presets.list.length > 0 ? (
        // `grid-cols-1` (= minmax(0,1fr)) constrains the column to the popover width; a bare grid
        // makes an implicit auto column that sizes to the longest name and overflows the max-w cap,
        // so `truncate` on the rows never kicks in.
        <SortableList
          ids={presetIds}
          onReorder={presets.reorder}
          className="grid min-h-0 grid-cols-1 gap-0 overflow-y-auto overscroll-contain p-1"
          renderRow={(id, _index, handle) => {
            const preset = presetsById.get(id);
            const isActive = preset.id === presets.activeId;
            const isDirty = isActive && presets.dirty === true;
            const isEditing = preset.id === editingId;
            return (
              <div className="group">
                {isEditing ? (
                  <div className={cn(LIST_ACTIONS_CLASS, "flex items-center rounded-xs px-2 py-1")}>
                    <input
                      type="text"
                      value={drafts[preset.id] ?? preset.name ?? ""}
                      aria-label={`Rename preset ${preset.name}`}
                      onChange={(e) => setDrafts((c) => ({ ...c, [preset.id]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitRename(preset.id);
                        if (e.key === "Escape") cancelRename();
                      }}
                      // `size={1}` + `flex-1`: fill the row without the input's text inflating the
                      // `w-max` popover; `min-w-0` scrolls a long value inside the field instead of
                      // pushing the shrink-0 confirm/cancel buttons off-panel.
                      size={1}
                      autoFocus
                      className="plvs-input mr-1 min-w-0 flex-1"
                    />
                    <ManagementIconAction
                      label="Save rename"
                      tip="Save"
                      icon={<Check className="size-[length:var(--ui-icon)]" />}
                      onClick={() => commitRename(preset.id)}
                      disabled={!(drafts[preset.id] ?? "").trim()}
                      className="shrink-0"
                    />
                    <ManagementIconAction
                      label="Cancel rename"
                      tip="Cancel"
                      icon={<X className="size-[length:var(--ui-icon)]" />}
                      onClick={cancelRename}
                      className="shrink-0"
                    />
                  </div>
                ) : (
                  <div
                    data-ui-target={`preset:${preset.id}`}
                    className="flex min-h-[var(--ui-height-m)] items-center gap-1 rounded-xs text-[length:var(--ui-font-m)] hover:bg-ui-hover focus-within:bg-ui-hover"
                  >
                    <DragHandle aria-label={`Reorder ${preset.name}`} {...handle} />
                    <RowAction
                      aria-label={`Apply preset ${preset.name}`}
                      onClick={() => runPresetAction(presets.apply(preset.id))}
                      disabled={blocked}
                      // `pl-1 pr-2`, not the shorthand `px-2`: this button sits right after
                      // the drag handle, so the left side doesn't need a second helping of the
                      // handle's own gap.
                      className={cn("pl-1 pr-2", blockedClass)}
                    >
                      <NamedOptionContent
                        text={`${preset.name}${isDirty ? " *" : ""}`}
                        selected={isActive}
                        className="text-foreground"
                        showTruncationTip
                        selectionLabel={
                          isActive
                            ? `Active preset ${preset.name}${isDirty ? " (modified)" : ""}`
                            : undefined
                        }
                      />
                    </RowAction>
                    <span className={cn(MANAGEMENT_ROW_ACTIONS_CLASS, "pr-2")}>
                      <ManagementIconAction
                        label={`Update preset ${preset.name}`}
                        tip="Update Preset"
                        icon={<RefreshCw className="size-[length:var(--ui-icon)]" />}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isActive && changed) setConfirmToken(presets.conflictToken);
                          else runPresetAction(presets.update(preset.id));
                        }}
                        disabled={blocked}
                      />
                      <ManagementIconAction
                        label={`Export preset ${preset.name}`}
                        tip="Export"
                        icon={<Download className="size-[length:var(--ui-icon)]" />}
                        onClick={(e) => {
                          e.stopPropagation();
                          onExport(preset.id);
                        }}
                      />
                      <ManagementIconAction
                        label={`Rename preset ${preset.name}`}
                        tip="Rename"
                        icon={<Pencil className="size-[length:var(--ui-icon)]" />}
                        onClick={(e) => {
                          e.stopPropagation();
                          startRename(preset);
                        }}
                      />
                      <InlineConfirm
                        onConfirm={() => presets.remove(preset.id)}
                        confirmLabel={`Confirm delete preset ${preset.name}`}
                        cancelLabel={`Cancel delete preset ${preset.name}`}
                        trigger={(arm) => (
                          <ManagementIconAction
                            label={`Delete preset ${preset.name}`}
                            tip="Delete"
                            icon={<Trash2 className="size-[length:var(--ui-icon)]" />}
                            onClick={(e) => {
                              e.stopPropagation();
                              arm();
                            }}
                            className="hover:text-destructive"
                          />
                        )}
                      />
                    </span>
                  </div>
                )}
              </div>
            );
          }}
        />
      ) : null}

      {changed && !blocked ? (
        <div className="px-2 py-1 text-[length:var(--ui-font-s)] text-muted-foreground">
          <p role="status" className="break-words">
            {changed.name} changed in the Library. Apply it again to load the saved version.
          </p>
          {confirmToken === presets.conflictToken ? (
            <div className="flex flex-wrap gap-1">
              <Button variant="ghost" onClick={() => setConfirmToken(null)}>
                Cancel
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setConfirmToken(null);
                  runPresetAction(presets.apply(changed.id));
                }}
              >
                Reload
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setConfirmToken(null);
                  if (!name.trim()) setName(changed.name + " Copy");
                  input.current?.focus();
                }}
              >
                Save as Copy
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  setConfirmToken(null);
                  runPresetAction(presets.update(changed.id, confirmToken));
                }}
              >
                Overwrite
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {blocked ? (
        <p className="px-2 py-1 text-[length:var(--ui-font-s)] leading-snug text-muted-foreground">
          Finish or cancel the active editor first.
        </p>
      ) : null}
      <div className="flex shrink-0 items-center gap-2 px-2 py-1">
        <input
          type="text"
          ref={input}
          aria-label="New preset name"
          data-ui-target="presets-menu:name"
          data-input-border="visible"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleSave();
          }}
          placeholder={newPresetPlaceholder}
          // `size={1}` + `flex-1`: fill the Presets surface without typed text growing it.
          size={1}
          className="plvs-input min-w-0 flex-1 placeholder:text-muted-foreground"
        />
        <AddButton
          label="Add Preset"
          aria-label="Add preset"
          data-ui-target="presets-menu:add"
          className={cn("w-auto shrink-0", blockedClass)}
          onClick={handleSave}
          disabled={blocked || !name.trim()}
        />
      </div>
    </div>
  );
}
