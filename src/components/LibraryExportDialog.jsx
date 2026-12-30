import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogNotice,
  DialogTitle,
} from "@/components/ui/dialog";
import { MenuRow } from "@/components/ui/row";
import { MiddleTruncatedText } from "./MiddleTruncatedText.jsx";
import { useFloatingPanelDrag } from "../hooks/useFloatingPanelDrag.js";
import { floatingPosition } from "../lib/dragClamp.js";
import { referencedProfileIds } from "../transfer/packShape.js";
import { useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";

const LIBRARY_TYPES = [
  { type: "presets", label: "Presets" },
  { type: "themes", label: "Themes" },
  { type: "loudness", label: "Loudness Profiles" },
];

export function LibraryExportDialog({ open, ...props }) {
  return open ? <ExportPicker {...props} /> : null;
}

/**
 * @param {{
 *   itemsByType?: Record<string, any[]>,
 *   status?: string,
 *   onExport?: (...args: any[]) => any,
 *   onClose?: (...args: any[]) => any,
 * }} props
 */
function ExportPicker({ itemsByType = {}, status = "", onExport = () => {}, onClose = () => {} }) {
  const [selection, setSelection] = useState(/** @type {Record<string, Set<string>>} */ ({}));
  const [collapsed, setCollapsed] = useState({});
  const [changed, setChanged] = useState(false);
  const [failed, setFailed] = useState(false);
  const [failureDetail, setFailureDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState(null);
  const contentRef = useRef(null);
  const dragHandlers = useFloatingPanelDrag(contentRef, setPos);

  const groups = LIBRARY_TYPES.map(({ type, label }) => {
    const items = itemsByType[type] ?? [];
    const ids = items.filter((item) => selection[type]?.has(item.id)).map((item) => item.id);
    return { type, label, items, ids, all: items.length > 0 && ids.length === items.length };
  });
  const packs = groups.filter((group) => group.ids.length).map(({ type, ids }) => ({ type, ids }));
  const count = packs.reduce((sum, pack) => sum + pack.ids.length, 0);
  const required = referencedProfileIds(
    (itemsByType.presets ?? []).filter((item) => selection.presets?.has(item.id))
  );
  const bundled = (itemsByType.loudness ?? []).filter((item) => required.has(item.id));

  // Keep partial-write details after the global status notice expires.
  useEffect(() => {
    if (failed && status) setFailureDetail(status);
  }, [failed, status]);

  // A different Workbench can remove entries while the picker is open.
  useEffect(() => {
    const next = { ...selection };
    let missing = false;
    for (const { type } of LIBRARY_TYPES) {
      if (!selection[type]?.size) continue;
      const available = new Set((itemsByType[type] ?? []).map((item) => item.id));
      next[type] = new Set([...selection[type]].filter((id) => available.has(id)));
      if (next[type].size !== selection[type].size) missing = true;
    }
    if (missing) {
      setSelection(next);
      setChanged(true);
    }
  }, [selection, itemsByType]);

  function toggle(type, id) {
    setSelection((prev) => {
      const ids = new Set(prev[type]);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return { ...prev, [type]: ids };
    });
  }
  function toggleAll({ type, items, all }) {
    setSelection((prev) => ({ ...prev, [type]: new Set(all ? [] : items.map((item) => item.id)) }));
  }
  function fold(type) {
    setCollapsed((prev) => ({ ...prev, [type]: !prev[type] }));
  }
  function close() {
    if (!busy) onClose();
  }
  async function confirmExport() {
    if (busy || !count) return;
    setBusy(true);
    setChanged(false);
    setFailed(false);
    setFailureDetail("");
    try {
      const outcome = await onExport(packs);
      if (outcome === "written") onClose();
      else if (outcome === "failed") setFailed(true);
      else if (outcome === "cancelled") {
        setFailed(failed);
        setFailureDetail(failureDetail);
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  useUiSurface({
    active: true,
    kind: "libraryExport",
    origin: "nested",
    developmentFixture: "library-export.pending",
    blocking: false,
    busy,
    dismissible: !busy,
    supportedActions: busy ? [] : ["cancel"],
    target: { phase: "pick" },
    choices: [
      { id: "cancel", label: "Cancel", disabled: busy, run: close },
      ...groups.flatMap((group) => {
        const { type, label, items, all } = group;
        const disabled = busy || !items.length;
        return [
          {
            id: type,
            label,
            disabled,
            selected: !!items.length && !collapsed[type],
            run: () => fold(type),
          },
          {
            id: "all:" + type,
            label: "Select All " + label,
            disabled,
            selected: all,
            run: () => toggleAll(group),
          },
          ...(collapsed[type]
            ? []
            : items.map((item, index) => ({
                id: "toggle:" + type + ":" + index,
                label: item.name,
                disabled: busy,
                selected: !!selection[type]?.has(item.id),
                run: () => toggle(type, item.id),
              }))),
        ];
      }),
      // Acknowledge opening the native picker. Its lifetime can exceed the CLI timeout.
      { id: "export", label: "Export…", disabled: busy || !count, run: () => void confirmExport() },
    ],
    onCancel: close,
  });
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        ref={contentRef}
        centered={!pos}
        style={pos ? floatingPosition(pos) : undefined}
        aria-describedby={undefined}
        aria-busy={busy}
      >
        <DialogHeader className="cursor-move" {...dragHandlers}>
          <DialogTitle>Export Saved Items</DialogTitle>
        </DialogHeader>
        <DialogBody className="-mx-1 mt-2 px-1" data-ui-target="scroll:library-export">
          {groups.map((group) => {
            const { type, label, items, ids, all } = group;
            const disabled = busy || !items.length;
            const expanded = !!items.length && !collapsed[type];
            const Chevron = expanded ? ChevronDown : ChevronRight;
            return (
              <section
                key={type}
                aria-label={label}
                className="mt-2 border-t border-border pt-2 first:mt-0 first:border-0 first:pt-0"
              >
                <div className="flex items-center gap-2">
                  <Checkbox
                    aria-label={"select all " + label.toLowerCase()}
                    disabled={disabled}
                    checked={all}
                    indeterminate={!all && ids.length > 0}
                    onChange={() => toggleAll(group)}
                  />
                  <MenuRow
                    aria-expanded={expanded}
                    className="min-w-0 flex-1 px-0 disabled:opacity-50"
                    disabled={disabled}
                    onClick={() => fold(type)}
                  >
                    <span className="flex-1">{label}</span>
                    <span className="text-muted-foreground tabular-nums">
                      {ids.length} / {items.length}
                    </span>
                    <Chevron
                      aria-hidden
                      className="size-[var(--ui-icon)] shrink-0 text-muted-foreground"
                    />
                  </MenuRow>
                </div>
                {expanded && (
                  <ul>
                    {items.map((item) => (
                      <li key={item.id}>
                        <label className="flex min-h-[var(--ui-height-m)] items-center gap-2 rounded-xs pl-[calc(var(--ui-toggle)+var(--ui-space-2))] text-[color:var(--ui-text-annotation)] hover:bg-ui-hover has-[:checked]:text-foreground">
                          <Checkbox
                            aria-label={item.name}
                            disabled={busy}
                            checked={!!selection[type]?.has(item.id)}
                            onChange={() => toggle(type, item.id)}
                          />
                          <MiddleTruncatedText text={item.name} />
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
          {bundled.length > 0 && (
            <DialogNotice>
              The Preset file includes {bundled.map((item) => item.name).join(", ")}. Check Loudness
              Profiles to save them separately.
            </DialogNotice>
          )}
        </DialogBody>
        {(failed || changed) && (
          <p role="status" className="mt-2 [overflow-wrap:anywhere]">
            {changed
              ? "Some selected items are no longer available. Review your selection before exporting."
              : failureDetail || "Export failed"}
          </p>
        )}
        <DialogFooter divided>
          <span
            className="mr-auto text-[color:var(--ui-text-annotation)] tabular-nums"
            aria-live="polite"
          >
            {count} Selected
          </span>
          <Button variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button disabled={busy || !count} onClick={confirmExport}>
            Export…
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
