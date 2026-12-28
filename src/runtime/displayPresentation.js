import { deriveSourceTransportState } from "../lib/sourceTransportState.js";

// The accepted reader owns the Profile and association. Resolve names against
// the Library separately so a rename never reconfigures analysis or resets Hold.
export function displayFooter(
  { followDesktop, profileDocument = null, presetId = null, sourceMode = "live" },
  sourceLabel,
  presets
) {
  const id = followDesktop ? presets?.activeId : presetId;
  const preset = id ? presets?.list?.find((item) => item.id === id) : null;
  return {
    sourceLabel: sourceMode === "file" ? "" : sourceLabel || "Not connected",
    loudnessProfileName: profileDocument ? profileDocument.name || "Untitled" : null,
    activePresetName: preset ? preset.name + (followDesktop && presets.dirty ? " *" : "") : null,
  };
}

// The caller supplies authorization for this connection. These are presentation
// hints only. Recheck every request against the current Workbench before acting.
export function displayLiveControls(
  { sourceMode, liveLifecycle, snapshotActive, canClear },
  authorized
) {
  const live = sourceMode === "live";
  const running = liveLifecycle === "running";
  const busy = live && !running && liveLifecycle !== "stopped" && liveLifecycle !== "error";
  const allowed = live && authorized === true && !busy;
  return {
    busy,
    canClear: allowed && !!canClear,
    primary: allowed
      ? snapshotActive
        ? "returnToLive"
        : running
          ? "stopLive"
          : "startLive"
      : null,
  };
}

export function displayTransport(
  {
    sourceMode,
    liveLifecycle,
    selectedOffset,
    selectedSnapshotTimeMs = null,
    targetTimestampMs = null,
    elapsedMs = null,
    readState = null,
    fileSession = null,
    preparingFileId = null,
    importing = false,
    fileTaskBusy = false,
    canClear,
  },
  authorized = false
) {
  const live = sourceMode === "live";
  const snapshotActive = selectedOffset >= 0;
  const controls = displayLiveControls(
    { sourceMode, liveLifecycle, snapshotActive, canClear },
    authorized
  );
  const running = live && liveLifecycle === "running";
  const selected = live ? selectedSnapshotTimeMs : targetTimestampMs;
  const timeMs = snapshotActive
    ? selected
    : live
      ? elapsedMs
      : (fileSession?.successfulResult?.summary?.durationMs ?? fileSession?.summary?.durationMs);
  const state = deriveSourceTransportState({
    sourceMode,
    running,
    liveLifecycle,
    selectedOffset,
    elapsedMs,
    selectedSnapshotTimeMs,
    selectedMediaTimeMs: targetTimestampMs,
    fileSession,
    preparingFileId,
    fileImportBusy: importing && !fileSession?.fileName,
  });
  const pending = live && snapshotActive && readState === "pending";
  // Never fall back to the moving Live clock while a frozen page is loading.
  if ((snapshotActive || running) && !Number.isFinite(timeMs)) state.statusLabel = "—";
  if (live && liveLifecycle === "starting") state.statusLabel = "Starting…";
  if (!controls.primary) {
    state.actionKind = null;
    state.actionLabel = null;
    state.primaryActionDisabled = true;
  }
  return {
    sourceMode,
    sourceLocked: true,
    running,
    state,
    elapsedMs: Number.isFinite(elapsedMs) ? elapsedMs : null,
    snapshotMs:
      snapshotActive && Number.isFinite(selectedSnapshotTimeMs) ? selectedSnapshotTimeMs : null,
    timeMs: Number.isFinite(timeMs) ? Math.max(0, timeMs) : null,
    busy: live
      ? controls.busy || pending
      : Boolean(fileTaskBusy || importing || preparingFileId || fileSession?.state === "analyzing"),
    canClear: controls.canClear,
  };
}
