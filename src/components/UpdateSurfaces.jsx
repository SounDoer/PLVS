import { useUiNavigationTarget } from "../uiNavigation/uiTargetRegistry.js";
import { displayModelName } from "../hardwareDisplay/hardwareDisplay.js";
import { targetId } from "../hardwareDisplay/firmware/controller.js";
import { firmwareErrorLabel } from "../hardwareDisplay/firmware/useFirmwareUpdates.js";
import { randomUuid } from "../lib/randomUuid.js";
import { useEffect, useMemo, useState } from "react";
import { useAppLifecycle } from "../hooks/AppLifecycleContext.jsx";
import { useAppSettings } from "../settings/SettingsContext.jsx";
import { useDock } from "../dock/DockContext.jsx";
import { useBlockingEditor } from "../hooks/BlockingEditorsContext.jsx";
import { useCoordinatorRole } from "../lib/runtimeRole.js";
import { sliceChangelogSince } from "../lib/changelogAggregate.js";
import { releaseUrlForVersion } from "../lib/updateController.js";
import { openExternalUrl } from "../ipc/openExternal.js";
import { updateDetailsChoices } from "./UpdateDetailsContent.jsx";
import { UpdateDialog } from "./UpdateDialog.jsx";
import { UpdateSetupContent } from "./UpdatePreferencesControls.jsx";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { useDockUpdateWindow } from "../dock/useDockUpdateWindow.js";
import { useDockAccessories } from "../dock/DockAccessoriesContext.jsx";
import { useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";
import { useDevelopmentEventFixtureAdapter } from "../dev/DevelopmentEventFixturesContext.jsx";
import {
  EditorDraftRegistryError,
  useEditorDraftSurface,
} from "../agentControl/EditorDraftContext.jsx";
import { INTERFACE_SIZE_OPTIONS } from "../preferences/interfaceSize.js";

const DETAILS_FIXTURES = {
  firmware: {
    none: "Firmware confirmation depends on a verified package and a connected display.",
  },
  event: "update.available",
};

const DEFAULT_SETUP_DRAFT = Object.freeze({ autoCheck: true, autoDownload: false });

export function UpdateSurfaces({ currentVersion }) {
  const {
    updateControls: updates,
    firmwareControls,
    crashReportSetting,
    windowVisible,
  } = useAppLifecycle();
  const settings = useAppSettings();
  const { docked, dockEdge, dockSuspended, exitDockRestoringAttributes } = useDock();
  const coordinator = useCoordinatorRole();
  const { setUpdateGeometry } = useDockAccessories();
  const [setupDraft, setSetupDraft] = useState(() => ({
    ...DEFAULT_SETUP_DRAFT,
    askToSendCrashReports: crashReportSetting.enabled,
    generation: 0,
  }));
  const { autoCheck, autoDownload, askToSendCrashReports, generation } = setupDraft;
  const draft = { autoCheck, autoDownload };
  const dirty =
    autoCheck !== DEFAULT_SETUP_DRAFT.autoCheck ||
    autoDownload !== DEFAULT_SETUP_DRAFT.autoDownload ||
    askToSendCrashReports !== crashReportSetting.enabled;
  function updateSetupDraft(patch) {
    setSetupDraft((previous) => {
      const next = { ...previous, ...patch };
      if (!next.autoCheck) next.autoDownload = false;
      return next.autoCheck === previous.autoCheck &&
        next.autoDownload === previous.autoDownload &&
        next.askToSendCrashReports === previous.askToSendCrashReports
        ? previous
        : { ...next, generation: previous.generation + 1 };
    });
  }
  const setAskToSendCrashReports = (enabled) =>
    updateSetupDraft({ askToSendCrashReports: enabled });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // A development fixture shows the first-run dialog without clearing the persisted choice.
  const [setupFixtureId, setSetupFixtureId] = useState(null);
  const firstRunSetup = coordinator && updates.enabled && !settings.updatePreferences.choiceMade;
  const setup = firstRunSetup || setupFixtureId !== null;
  useBlockingEditor("updatePreferences", setup);
  function changeAppearance(value) {
    if (busy) return;
    if (value === "system") settings.setAppearanceMode("system");
    else if (["plvs-light", "plvs-dark"].includes(value)) settings.setFixedThemeIdFromPicker(value);
  }
  function changeInterfaceSize(value) {
    if (!busy && INTERFACE_SIZE_OPTIONS.some((option) => option.id === value))
      settings.setInterfaceSize(value);
  }
  async function save() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      // Settle the native crash preference before enabling any automatic update requests.
      await crashReportSetting.setEnabled(askToSendCrashReports);
      await settings.setUpdatePreferences(draft);
      setSetupFixtureId(null);
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  }
  const releaseNotes = sliceChangelogSince(updates.details?.target.manifest?.notes, currentVersion);
  // A tutorial preview shows what an installed copy offers; the fixture refuses installing anyway.
  const installationShown =
    updates.details?.target.preview === true ? true : updates.installationSupported;
  const desktopPayload = {
    key: setup
      ? "setup"
      : updates.details
        ? `details:${updates.details.target.id}:${updates.details.presentation ?? 0}`
        : null,
    kind: setup ? "setup" : "details",
    preferences: draft,
    appearance: settings.appearance === "system" ? "system" : settings.resolvedThemeId,
    askToSendCrashReports,
    interfaceSize: settings.interfaceSize,
    installationSupported: installationShown,
    busy: busy || ["installing", "restarting"].includes(updates.installStatus),
    error: setup ? error : updates.error,
    targetId: updates.details?.target.id,
    targetVersion: updates.details?.target.version,
    manualDownloadUrl:
      updates.details?.origin === "fixture"
        ? null
        : releaseUrlForVersion(updates.details?.target.version),
    currentVersion,
    installationUnavailableReason: updates.installationUnavailableReason,
    ready: updates.details?.staged === true,
    releaseNotes,
    installStatus: updates.installStatus,
    downloading: updates.downloading,
    downloadProgress: updates.downloadProgress,
  };
  const firmwareState = firmwareControls?.state;
  const showFirmware =
    !setup &&
    (firmwareState?.details || firmwareState?.failure) &&
    (firmwareState.busy || !updates.details);
  const payload = showFirmware
    ? { ...firmwareDetails(firmwareState), interfaceSize: settings.interfaceSize }
    : { ...desktopPayload, firmware: null };
  const confirm = (id) => {
    if (id !== payload.targetId) return;
    if (showFirmware) return firmwareControls.confirm(id);
    return updates.confirmInstall(id);
  };
  const cancel = showFirmware ? firmwareControls.dismiss : updates.dismissDetails;
  // Only the host knows when a review has been hidden and shown again.
  const reviewTarget =
    showFirmware && (docked ? !dockSuspended : windowVisible) ? payload.targetId : null;
  const review = useMemo(
    () =>
      reviewTarget
        ? { target: reviewTarget, form: docked ? "dock" : "normal", id: randomUuid() }
        : null,
    [reviewTarget, docked]
  );
  const dockWindow = useDockUpdateWindow({
    onGeometry: setUpdateGeometry,
    active: docked && !dockSuspended && Boolean(payload.key),
    prepare: docked && (Boolean(payload.key) || updates.updateInfo.hasUpdate === true),
    edge: dockEdge,
    payload: docked && review ? { ...payload, reviewId: review.id } : payload,
    onAction: ({ type, payload }) => {
      if (type === "update-confirm") void confirm(payload.targetId);
      if (type === "update-dismiss") cancel();
      if (type === "update-link" && typeof payload.url === "string")
        void openExternalUrl(payload.url);
      if (!setup || busy) return;
      if (type === "welcome-appearance-change") changeAppearance(payload.value);
      if (type === "welcome-interface-size-change") changeInterfaceSize(payload.value);
      if (type === "welcome-crash-report-change" && typeof payload.value === "boolean")
        setAskToSendCrashReports(payload.value);
      if (type === "update-preferences-change") {
        const patch = payload.patch;
        updateSetupDraft({
          ...(typeof patch?.autoCheck === "boolean" && { autoCheck: patch.autoCheck }),
          ...(typeof patch?.autoDownload === "boolean" &&
            updates.installationSupported && {
              autoDownload: patch.autoDownload,
            }),
        });
      }
      if (type === "update-preferences-save") void save();
    },
  });
  const presented = review && (!docked || dockWindow.presented);
  useUiNavigationTarget(presented ? "firmwareReview" : null, presented ? review : null);
  useEffect(() => {
    if (docked && payload.key && dockWindow.error) {
      // Preserve the owner's draft/target and expose it through the normal host if the
      // native accessory cannot open. Returning from Dock does not discard an editor.
      void exitDockRestoringAttributes();
    }
  }, [docked, payload.key, dockWindow.error, exitDockRestoringAttributes]);
  const setupSurfaceId = useUiSurface({
    active: setup,
    choices: [
      { id: "save", label: "Continue", run: save },
      ...(!firstRunSetup
        ? [{ id: "cancel", label: "Cancel", run: () => setSetupFixtureId(null) }]
        : []),
    ],
    kind: "update",
    origin: "event",
    developmentFixture: "update-preferences.pending",
    blocking: true,
    busy,
    dismissible: !firstRunSetup && !busy,
    supportedActions: firstRunSetup || busy ? [] : ["cancel"],
    target: { phase: "preferences" },
    generationKey: generation,
    dirty,
    onCancel: () => {
      if (!firstRunSetup && !busy) setSetupFixtureId(null);
    },
  });
  useEditorDraftSurface({
    active: setup,
    kind: "welcome",
    surfaceId: setupSurfaceId,
    controller: {
      inspectDraft: () => ({
        document: {
          ...draft,
          askToSendCrashReports,
          autoDownloadAvailable: updates.installationSupported,
        },
        draftGeneration: generation,
        dirty,
        canUndo: false,
        canRedo: false,
      }),
      commitDraftDocument: ({ autoCheck, autoDownload, askToSendCrashReports }) => {
        if (busy) throw new EditorDraftRegistryError("draftActionUnavailable", { action: "patch" });
        updateSetupDraft({ autoCheck, autoDownload, askToSendCrashReports });
        return true;
      },
    },
  });
  useUiSurface({
    active: docked && Boolean(showFirmware || updates.details),
    choices: updateDetailsChoices({
      ...payload,
      onConfirm: () => updates.confirmInstall(payload.targetId),
      onRestart: () => updates.confirmInstall(payload.targetId),
      onCancel: updates.dismissDetails,
      openExternalUrl,
    }),
    kind: "update",
    origin: "event",
    developmentFixture: DETAILS_FIXTURES[showFirmware ? "firmware" : "event"],
    lifetimeKey: payload.targetId,
    blocking: false,
    busy: payload.busy,
    dismissible: !payload.busy,
    supportedActions: payload.busy ? [] : ["cancel"],
    target: { phase: payload.installStatus },
    onCancel: cancel,
  });
  useDevelopmentEventFixtureAdapter("update.available", {
    establish: updates.openFixture,
    matches: (id) => updates.details?.origin === "fixture" && updates.details.target.id === id,
    reset: (id) => {
      if (updates.details?.origin === "fixture" && updates.details.target.id === id)
        updates.dismissDetails();
    },
    canEstablish: () => coordinator && !payload.busy && !setup,
    canReset: () => !payload.busy,
    surface: { kind: "update", target: { phase: "idle" } },
  });
  // Tutorial recording: the status entry reports an ordinary-looking update, and View Update Details
  // opens the real dialog for it; installing is refused like any fixture.
  useDevelopmentEventFixtureAdapter("tutorial.update-available", {
    establish: (id) => updates.previewUpdate(id, currentVersion),
    matches: (id) => updates.candidate?.preview === true && updates.candidate.id === id,
    reset: (id) => updates.clearPreview(id),
    canEstablish: () =>
      coordinator &&
      updates.enabled &&
      !updates.candidate &&
      !updates.ready &&
      !updates.details &&
      !payload.busy &&
      !setup,
    canReset: () => !payload.busy,
    settled: (inspection) =>
      inspection.status?.find((item) => item.id === "update" && item.kind === "update"),
  });
  useDevelopmentEventFixtureAdapter("update-preferences.pending", {
    establish: (id) => {
      updateSetupDraft({
        ...DEFAULT_SETUP_DRAFT,
        askToSendCrashReports: crashReportSetting.enabled,
      });
      setError(null);
      setSetupFixtureId(id);
    },
    matches: (id) => setupFixtureId === id,
    reset: (id) => {
      if (setupFixtureId === id) setSetupFixtureId(null);
    },
    canEstablish: () => coordinator && !firstRunSetup && !updates.details && !busy,
    canReset: () => !busy,
    surface: { kind: "update", target: { phase: "preferences" } },
  });
  if (docked) return null;
  return (
    <>
      <Dialog open={setup}>
        <DialogContent
          size="sm"
          data-ui-target="scroll:update"
          className="overflow-y-auto"
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogTitle>Welcome to PLVS</DialogTitle>
          <UpdateSetupContent
            preferences={draft}
            appearance={desktopPayload.appearance}
            interfaceSize={settings.interfaceSize}
            askToSendCrashReports={askToSendCrashReports}
            onAppearanceChange={changeAppearance}
            onInterfaceSizeChange={changeInterfaceSize}
            onCrashReportChange={setAskToSendCrashReports}
            onChange={updateSetupDraft}
            onSave={() => void save()}
            installationSupported={updates.installationSupported}
            installationUnavailableReason={updates.installationUnavailableReason}
            busy={busy}
            error={error ?? dockWindow.error}
          />
        </DialogContent>
      </Dialog>
      <UpdateDialog
        open={Boolean(showFirmware || updates.details) && !setup}
        targetId={payload.key}
        firmware={payload.firmware}
        tutorialPreview={!showFirmware && updates.details?.target.preview === true}
        currentVersion={payload.currentVersion}
        targetVersion={payload.targetVersion}
        manualDownloadUrl={payload.manualDownloadUrl}
        releaseNotes={payload.releaseNotes}
        ready={payload.ready}
        installStatus={payload.installStatus}
        downloading={payload.downloading}
        downloadProgress={payload.downloadProgress}
        onConfirm={() => confirm(payload.targetId)}
        onCancel={cancel}
        onRestart={() => confirm(payload.targetId)}
        installationSupported={payload.installationSupported}
        error={payload.error}
        openExternalUrl={openExternalUrl}
      />
    </>
  );
}

export function firmwareDetails(state) {
  const target = state.failure ?? state;
  const { device, offer, phase, busy, progress, error } = target;
  const id = targetId(target);
  return {
    key: id,
    kind: "details",
    targetId: id,
    firmware: {
      detached: Boolean(state.failure),
      name: displayModelName(device.model),
      serial: device.displayId,
      currentVersion: device.firmware,
      phase,
      errorLabel: error ? `Firmware ${firmwareErrorLabel(target)}` : null,
    },
    currentVersion: device.firmware,
    targetVersion: offer.version,
    manualDownloadUrl: null,
    releaseNotes: sliceChangelogSince(offer.notes, device.firmware),
    installationSupported: true,
    ready: offer.ready === true,
    busy,
    error,
    installStatus: busy ? "installing" : phase === "failed" ? "install-error" : "idle",
    downloading: phase === "download",
    downloadProgress: phase !== "reboot" && Number.isFinite(progress) ? progress / 100 : null,
  };
}
