import { useEffect, useState } from "react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "./ui/dialog.jsx";
import { Button } from "./ui/button.jsx";
import { LAYER_CONFLICT } from "./ui/layers.js";
import {
  establishDevelopmentLibraryConflict,
  matchesDevelopmentLibraryConflict,
  resetDevelopmentLibraryConflict,
  resolveLibraryConflict,
  subscribeLibraryConflicts,
} from "../persistence/index.js";
import { useDevelopmentEventFixtureAdapter } from "../dev/DevelopmentEventFixturesContext.jsx";
import { DEVELOPMENT_LIBRARY_CONFLICT } from "../dev/developmentEventFixtureData.js";
import { useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";
import { useBlockingEditor } from "../hooks/BlockingEditorsContext.jsx";

const LABELS = {
  preset: "Preset",
  theme: "Theme",
  loudnessProfile: "Loudness Profile",
  sourceMix: "Mix",
};

export function useLibraryConflict() {
  const [conflict, setConflict] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useBlockingEditor("libraryConflict", conflict !== null);

  useEffect(() => subscribeLibraryConflicts(setConflict), []);
  useDevelopmentEventFixtureAdapter("library-conflict.pending", {
    establish: (fixtureId) =>
      establishDevelopmentLibraryConflict(fixtureId, DEVELOPMENT_LIBRARY_CONFLICT),
    reset: resetDevelopmentLibraryConflict,
    matches: matchesDevelopmentLibraryConflict,
    canReset: () => !busy,
    surface: { kind: "libraryConflict", target: { phase: "decision" } },
  });

  /**
   * @param {string} action
   */
  async function resolve(action) {
    setBusy(true);
    setError(null);
    try {
      await resolveLibraryConflict(action);
    } catch (reason) {
      setError(reason?.message || String(reason));
    } finally {
      setBusy(false);
    }
  }

  return { conflict, busy, error, onResolve: resolve };
}

export function LibraryConflictDialog() {
  return <LibraryConflictContent {...useLibraryConflict()} />;
}

export function LibraryConflictContent({ conflict, busy, error, onResolve, docked = false }) {
  const label = LABELS[conflict?.kind] || "Library item";
  const deleting = conflict?.operation === "delete";
  const collection = conflict?.operation === "collection";
  const reloadOnly = deleting || collection;
  let description = "Another Workbench saved changes to this item while you were editing it.";
  if (deleting) {
    description =
      "The saved item changed while you were deleting it. Reload the Library before trying again.";
  } else if (collection) {
    description =
      "Another PLVS workbench changed this list first. Reload to get its order and save your compatible edits. If an item also conflicts, you can keep your version as a copy.";
  }
  useUiSurface({
    active: conflict !== null,
    kind: "libraryConflict",
    origin: "event",
    developmentFixture: "library-conflict.pending",
    blocking: true,
    busy,
    dismissible: false,
    supportedActions: [],
    choices: [
      { id: "reload", label: "Reload", run: () => onResolve("reload") },
      { id: "copy", label: "Save as Copy", run: () => onResolve("copy"), disabled: reloadOnly },
    ],
    target: { phase: error ? "error" : busy ? "busy" : "decision" },
  });
  return (
    <Dialog open={conflict !== null}>
      <DialogContent
        layer={LAYER_CONFLICT}
        dimmed={!docked}
        data-dock-authoring-dialog={docked || undefined}
        className={
          docked
            ? "max-h-[calc(100vh-16px)] w-[min(var(--ui-width-m),calc(100vw-16px))] overflow-y-auto"
            : undefined
        }
      >
        <DialogTitle>
          {label}
          {collection ? " List" : ""} Changed Elsewhere
        </DialogTitle>
        <DialogBody data-ui-target="scroll:library-conflict" className="mt-0">
          <DialogDescription>{description}</DialogDescription>
          {!reloadOnly && (
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-2">
              <dt>Reload</dt>
              <dd className="text-[color:var(--ui-text-annotation)]">
                Use the saved version and discard your edits.
              </dd>
              <dt>Save as Copy</dt>
              <dd className="text-[color:var(--ui-text-annotation)]">
                Keep your edits in a new copy.
              </dd>
            </dl>
          )}
          {error ? (
            <p className="mt-2 text-[length:var(--ui-font-m)] text-destructive">{error}</p>
          ) : null}
        </DialogBody>
        <DialogFooter divided={!reloadOnly}>
          <Button
            variant={reloadOnly ? "default" : "ghost"}
            disabled={busy}
            onClick={() => void onResolve("reload")}
          >
            Reload
          </Button>
          {reloadOnly ? null : (
            <Button disabled={busy} onClick={() => void onResolve("copy")}>
              Save as Copy
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
