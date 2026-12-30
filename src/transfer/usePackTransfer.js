/// Wiring for per-item import and export: file dialogs, JSON, and the two-step import (parse and
/// plan, then append on confirm). The rules themselves live in `mergeIntoLibrary.js`; this module
/// only sequences them.
///
/// Unlike `useConfigurationProfileActions.js`, failures keep their message: a shared file lands on
/// a machine whose user did not make it, and "Import failed" tells them nothing they can act on.

import { useCallback, useRef, useState } from "react";
import { developmentImportPackText } from "../dev/developmentEventFixtureData.js";
import { useTransientStatus } from "../hooks/useTransientStatus.js";
import { readProfileFile, writeProfileFile } from "../ipc/commands.js";
import { isTauri } from "../ipc/env.js";
import {
  pickPackFile,
  pickSharedPackFile,
  savePackFile,
  saveLibraryPacks,
} from "../ipc/fileDialog.js";
import { collectPackItems } from "./collectPackItems.js";
import { preparePackImport } from "./libraryAdapters.js";
import {
  PackValidationError,
  buildPack,
  packDescriptor,
  parseClipboardItem,
  parsePackText,
  parseSharedPackText,
  serializePackText,
} from "./packShape.js";

/** @typedef {{type: "presets" | "loudness" | "themes", ids: string[]}} PackSelection */

/** @param {PackSelection} selection */
function prepareExport({ type, ids }) {
  const descriptor = packDescriptor(type);
  const { items, options, missingIds } = collectPackItems(type, ids);
  if (missingIds.length) {
    throw new PackValidationError(
      "Some selected items are no longer available. Review your selection before exporting."
    );
  }
  return {
    type,
    descriptor,
    fileName: defaultFileName(descriptor, items),
    contents: serializePackText(buildPack(type, items, options)),
  };
}

function defaultFileName(descriptor, items) {
  const base = items.length === 1 ? items[0].name : descriptor.defaultBaseName;
  const safe =
    String(base)
      .replace(/[\\/:*?"<>|]/g, "-")
      .trim() || descriptor.defaultBaseName;
  return `${safe}.${descriptor.extension}`;
}

/**
 * @param {string} fileName
 */
function downloadInBrowser(fileName, contents) {
  const blob = new Blob([contents], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function usePackTransfer() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useTransientStatus();
  const [review, setReview] = useState(null);
  const [completion, setCompletion] = useState(null);
  // A native picker is already modal. This guard prevents re-entry without making every Saved
  // Items action look unavailable while the user is only choosing a file or destination.
  const operationActiveRef = useRef(false);

  /**
   * @returns {Promise<"written" | "cancelled" | "failed">} what happened, so the caller can decide
   * whether to close its picker. Cancelling the save dialog must not discard the selection: the
   * user was still choosing, and re-checking the same rows to try again is pure busywork.
   */
  const exportPacks = useCallback(
    async (/** @type {PackSelection[]} */ selections) => {
      if (!selections.length || operationActiveRef.current) return "cancelled";
      operationActiveRef.current = true;
      setStatus("");
      try {
        // Validate every category before opening a picker or writing the first file.
        const packs = selections.map(prepareExport);
        const { descriptor, fileName, contents } = packs[0];
        if (!isTauri()) {
          // Browsers may silently refuse every download after the first one.
          if (packs.length > 1) {
            setStatus("Choose one category at a time in the browser.");
            return "failed";
          }
          setBusy(true);
          downloadInBrowser(fileName, contents);
        } else if (packs.length > 1) {
          const saved = await saveLibraryPacks(
            Object.fromEntries(packs.map((pack) => [pack.type, pack.contents]))
          );
          if (!saved) return "cancelled";
          if (saved.length !== packs.length) {
            setStatus(
              saved.length ? `Export incomplete. Only ${saved.join(", ")} saved.` : "Export failed"
            );
            return "failed";
          }
          setStatus(`Exported ${saved.join(", ")}`);
          return "written";
        } else {
          const path = await savePackFile(descriptor, fileName);
          if (!path) return "cancelled";
          setBusy(true);
          await writeProfileFile(path, contents);
        }
        setStatus(`${descriptor.label} exported`);
        return "written";
      } catch (error) {
        setStatus(error instanceof PackValidationError ? error.message : "Export failed");
        return "failed";
      } finally {
        operationActiveRef.current = false;
        setBusy(false);
      }
    },
    [setStatus]
  );

  const exportSelection = useCallback(
    (type, selectedIds) => exportPacks([{ type, ids: [...selectedIds] }]),
    [exportPacks]
  );

  const beginImport = useCallback(
    async (/** @type {"presets" | "loudness" | "themes"} */ type) => {
      if (operationActiveRef.current) return;
      operationActiveRef.current = true;
      setStatus("");
      setReview(null);
      setCompletion(null);
      try {
        if (!isTauri()) {
          setStatus("Import is available in the desktop app");
          return;
        }
        const descriptor = packDescriptor(type);
        const path = await pickPackFile(descriptor);
        if (!path) return;

        setBusy(true);
        const text = await readProfileFile(path);
        const pack = parsePackText(text, type);
        const planned = preparePackImport(type, pack);
        setReview({ type, origin: "file", pack, ...planned });
      } catch (error) {
        // The specific messages cover problems with the file's *contents* -- what a recipient of
        // a shared file actually hits. A filesystem failure here (deleted between picking and
        // reading, permission denied, disk full) is rare, self-explanatory, and its underlying OS
        // string is implementation detail, not user-facing copy, so it falls back to the generic
        // message on purpose rather than by omission.
        setStatus(error instanceof PackValidationError ? error.message : "Import failed");
      } finally {
        operationActiveRef.current = false;
        setBusy(false);
      }
    },
    [setStatus]
  );

  const beginSharedImport = useCallback(async () => {
    if (operationActiveRef.current) return;
    operationActiveRef.current = true;
    setStatus("");
    setReview(null);
    setCompletion(null);
    try {
      if (!isTauri()) {
        setStatus("Import is available in the desktop app");
        return;
      }
      const path = await pickSharedPackFile();
      if (!path) return;
      setBusy(true);
      const text = await readProfileFile(path);
      const { type, pack } = parseSharedPackText(text);
      const planned = preparePackImport(type, pack);
      setReview({ type, origin: "file", pack, ...planned });
    } catch (error) {
      setStatus(error instanceof PackValidationError ? error.message : "Import failed");
    } finally {
      operationActiveRef.current = false;
      setBusy(false);
    }
  }, [setStatus]);

  const beginPaste = useCallback(
    async (/** @type {string} */ text) => {
      if (operationActiveRef.current || review || completion) return;
      operationActiveRef.current = true;
      setBusy(true);
      setStatus("");
      try {
        const { type, pack } = parseClipboardItem(text);
        const planned = preparePackImport(type, pack);
        setReview({ type, origin: "clipboard", pack, ...planned });
      } catch (error) {
        setStatus(
          error instanceof PackValidationError
            ? error.message
            : "PLVS couldn't read the clipboard. Use Import to choose the file instead."
        );
      } finally {
        operationActiveRef.current = false;
        setBusy(false);
      }
    },
    [setStatus, review, completion]
  );

  const confirmImport = useCallback(async () => {
    if (!review || operationActiveRef.current) return;
    operationActiveRef.current = true;
    setBusy(true);
    setStatus("");
    try {
      await review.commit();
      setCompletion({ type: review.type, origin: review.origin, itemPlan: review.itemPlan });
      setReview(null);
    } catch (error) {
      setStatus(error?.message || "Import failed");
    } finally {
      operationActiveRef.current = false;
      setBusy(false);
    }
  }, [review, setStatus]);

  const cancelImport = useCallback(() => {
    if (operationActiveRef.current) return;
    setReview(null);
    setStatus("");
  }, [setStatus]);

  const runCompletionAction = useCallback(
    async (action) => {
      if (!completion || completion.itemPlan.length !== 1 || operationActiveRef.current)
        return false;
      // A fixture completion names an item that was never written, so its follow-up is refused.
      if (completion.fixtureId) return false;
      operationActiveRef.current = true;
      setBusy(true);
      setStatus("");
      const entry = completion.itemPlan[0];
      try {
        const applied = await action(completion.type, entry.finalId);
        if (applied === false) {
          setStatus(`${entry.name} was imported, but the follow-up action was refused.`);
          return false;
        }
        setCompletion(null);
        return true;
      } catch (error) {
        const reason = error instanceof Error ? ` ${error.message}` : "";
        setStatus(`${entry.name} was imported.${reason}`);
        return false;
      } finally {
        operationActiveRef.current = false;
        setBusy(false);
      }
    },
    [completion, setStatus]
  );

  const runReviewAction = useCallback(
    async (action) => {
      if (
        !review ||
        review.itemPlan.length !== 1 ||
        review.itemPlan[0].disposition !== "skipped" ||
        review.itemAdditions.length ||
        review.profileAdditions.length ||
        operationActiveRef.current
      )
        return false;
      operationActiveRef.current = true;
      setBusy(true);
      setStatus("");
      const entry = review.itemPlan[0];
      try {
        try {
          await review.verifyExisting();
        } catch (error) {
          if (error?.reason !== "conflict") throw error;
          setReview({ ...review, ...preparePackImport(review.type, review.pack) });
          setStatus("The Library changed. Review the updated import before continuing.");
          return false;
        }
        if ((await action(review.type, entry.finalId)) === false) {
          setStatus(`${entry.name} could not be used.`);
          return false;
        }
        setReview(null);
        return true;
      } catch (error) {
        setStatus(
          `${entry.name} could not be used. ${error instanceof Error ? error.message : ""}`.trim()
        );
        return false;
      } finally {
        operationActiveRef.current = false;
        setBusy(false);
      }
    },
    [review, setStatus]
  );

  const dismissCompletion = useCallback(() => {
    setCompletion(null);
    setStatus("");
  }, [setStatus]);

  // Development fixtures show the real review and completion dialogs for a fixed sample pack.
  // Neither writes to the library; Add on the review stays an ordinary user action.
  function fixturePlan(multiple = false) {
    const { type, pack } = parseClipboardItem(developmentImportPackText(multiple));
    return {
      type,
      pack,
      ...preparePackImport(type, pack),
    };
  }
  const developmentFixtures = {
    review: {
      establish(fixtureId) {
        setCompletion(null);
        setReview({ ...fixturePlan(), origin: "clipboard", fixtureId });
      },
      matches: (fixtureId) => review?.fixtureId === fixtureId,
      reset(fixtureId) {
        setReview((current) => (current?.fixtureId === fixtureId ? null : current));
      },
    },
    completion: {
      establish(fixtureId, multiple = false) {
        const { type, itemPlan } = fixturePlan(multiple);
        setReview(null);
        setCompletion({ type, origin: "clipboard", itemPlan, fixtureId });
      },
      matches: (fixtureId) => completion?.fixtureId === fixtureId,
      reset(fixtureId) {
        setCompletion((current) => (current?.fixtureId === fixtureId ? null : current));
      },
    },
  };

  return {
    busy,
    status,
    review,
    completion,
    exportSelection,
    exportPacks,
    beginImport,
    beginSharedImport,
    beginPaste,
    confirmImport,
    cancelImport,
    runCompletionAction,
    runReviewAction,
    dismissCompletion,
    developmentFixtures,
  };
}
