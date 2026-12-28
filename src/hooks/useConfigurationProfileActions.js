import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTransientStatus } from "./useTransientStatus.js";
import { readProfileFile, writeProfileFile } from "../ipc/commands.js";
import { isTauri } from "../ipc/env.js";
import { pickConfigurationProfileFile, saveConfigurationProfileFile } from "../ipc/fileDialog.js";
import {
  configurationRestartPending,
  exportProfile,
  importProfile,
  readProfileForReview,
  reloadAfterProfileChange,
  resetProfile,
  subscribeConfigurationRestart,
} from "../persistence/profile.js";
import { normalizeImportedProfile, ProfileValidationError } from "../persistence/profileShape.js";

function counts(profile) {
  return {
    Presets: profile.presets.list.length,
    Themes: Object.keys(profile.themes.themes).length,
    "Loudness Profiles": profile.settings.loudnessProfiles?.profiles?.length ?? 0,
    Mixes: profile.sourceMixes?.list.length ?? null,
  };
}

function librarySignature(profile) {
  return JSON.stringify([
    profile.presets.list,
    profile.themes,
    profile.settings.loudnessProfiles?.profiles,
    profile.sourceMixes,
  ]);
}

export function useConfigurationProfileActions(onRestartRequired = () => {}, settingsOpen = true) {
  const [configurationReview, setReview] = useState(null);
  const pending = useRef(null);
  const sequence = useRef(0);
  if (!settingsOpen && configurationReview) setReview(null);
  useEffect(() => {
    if (!settingsOpen) {
      sequence.current++;
      pending.current = null;
    }
  }, [settingsOpen]);
  const [configurationBusy, setConfigurationBusy] = useState(false);
  const [configurationStatus, setConfigurationStatus] = useTransientStatus();
  const restartPending = useSyncExternalStore(
    subscribeConfigurationRestart,
    configurationRestartPending
  );
  // Native file dialogs already block interaction. Keep a separate synchronous guard so a dialog
  // cannot be opened twice without presenting the whole configuration section as disabled while
  // the user is only choosing a path.
  const operationActiveRef = useRef(false);

  const restart = useCallback(async () => {
    try {
      await reloadAfterProfileChange();
    } catch (error) {
      console.warn("Unable to restart after saving the configuration:", error);
      onRestartRequired();
    }
  }, [onRestartRequired]);

  const exportConfiguration = useCallback(async () => {
    if (pending.current || operationActiveRef.current || configurationRestartPending()) return;
    operationActiveRef.current = true;
    setConfigurationBusy(true);
    setConfigurationStatus("");
    try {
      const profile = await exportProfile();
      const contents = `${JSON.stringify(profile, null, 2)}\n`;
      if (isTauri()) {
        setConfigurationBusy(false);
        const path = await saveConfigurationProfileFile("plvs-configuration.plvsconfig");
        if (!path) {
          setConfigurationStatus("");
          return;
        }
        setConfigurationBusy(true);
        await writeProfileFile(path, contents);
      } else {
        const blob = new Blob([contents], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "plvs-configuration.plvsconfig";
        a.click();
        URL.revokeObjectURL(url);
      }
      setConfigurationStatus("Configuration exported");
    } catch (_) {
      setConfigurationStatus("Export failed");
    } finally {
      operationActiveRef.current = false;
      setConfigurationBusy(false);
    }
  }, [setConfigurationStatus]);

  const importConfiguration = useCallback(async () => {
    if (pending.current || operationActiveRef.current || configurationRestartPending()) return;
    operationActiveRef.current = true;
    setConfigurationStatus("");
    try {
      if (!isTauri()) {
        setConfigurationStatus("Import is available in the desktop app");
        return;
      }
      const id = ++sequence.current;
      const path = await pickConfigurationProfileFile();
      if (!path) {
        setConfigurationStatus("");
        return;
      }
      setConfigurationBusy(true);
      const raw = await readProfileFile(path);
      const profile = normalizeImportedProfile(JSON.parse(raw));
      const { profile: current, libraryRevisions } = await readProfileForReview();
      if (sequence.current !== id || configurationRestartPending()) return;
      // Keep the exact file reviewed in the owning window. Dock receives counts only.
      pending.current = { id, profile, libraryRevisions, signature: librarySignature(current) };
      setReview({ id, current: counts(current), backup: counts(profile) });
    } catch (error) {
      setConfigurationStatus(
        error instanceof ProfileValidationError ? error.message : "Import failed"
      );
    } finally {
      operationActiveRef.current = false;
      setConfigurationBusy(false);
    }
  }, [setConfigurationStatus]);

  const decideConfigurationImport = useCallback(
    async (id, confirmed) => {
      const review = pending.current;
      if (!review || review.id !== id) return;
      pending.current = null;
      setReview(null);
      if (confirmed !== true || operationActiveRef.current || configurationRestartPending()) return;
      operationActiveRef.current = true;
      setConfigurationBusy(true);
      try {
        if (librarySignature(await exportProfile()) !== review.signature) {
          setConfigurationStatus("Library changed. Choose the file again.");
          return;
        }
        await importProfile(review.profile, review.libraryRevisions);
        await restart();
      } catch (error) {
        setConfigurationStatus(
          error === "configurationLibraryChanged"
            ? "Library changed. Choose the file again."
            : "Import failed"
        );
      } finally {
        operationActiveRef.current = false;
        setConfigurationBusy(false);
      }
    },
    [restart, setConfigurationStatus]
  );

  const resetConfiguration = useCallback(async () => {
    if (pending.current || operationActiveRef.current || configurationRestartPending()) return;
    operationActiveRef.current = true;
    setConfigurationBusy(true);
    setConfigurationStatus("");
    try {
      await resetProfile();
      await restart();
    } catch (_) {
      setConfigurationStatus("Reset failed");
    } finally {
      setConfigurationBusy(false);
      operationActiveRef.current = false;
    }
  }, [restart, setConfigurationStatus]);

  return {
    configurationBusy: configurationBusy || restartPending || !!configurationReview,
    configurationReview,
    decideConfigurationImport,
    configurationStatus,
    exportConfiguration,
    importConfiguration,
    resetConfiguration,
  };
}
