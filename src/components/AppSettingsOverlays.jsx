import { chooseHardwarePreset } from "../hardwareDisplay/layout/preset.js";
import { useCallback, useMemo, useEffect, useState } from "react";
import { useDockSettingsWindow } from "../dock/useDockSettingsWindow.js";
import { openExternalUrl, PRIVACY_POLICY_URL } from "../ipc/openExternal.js";
import { useAgentControlSettings } from "../hooks/useAgentControlSettings.js";
import { useConfigurationProfileActions } from "../hooks/useConfigurationProfileActions.js";
import { getAdapter } from "../transfer/libraryAdapters.js";
import { usePackTransfer } from "../transfer/usePackTransfer.js";
import { FeedbackContent } from "./FeedbackDialog.jsx";
import { useFeedbackDraft } from "../hooks/useFeedbackDraft.js";
import { CrashReportDialog } from "./CrashReportDialog.jsx";
import { CloseConfirmDialog } from "./CloseConfirmDialog.jsx";
import { LibraryConflictContent, useLibraryConflict } from "./LibraryConflictDialog.jsx";
import { ItemPickerDialog } from "./ItemPickerDialog.jsx";
import { LibraryExportDialog } from "./LibraryExportDialog.jsx";
import { LoudnessProfileEditor } from "./LoudnessProfileEditor.jsx";
import { SettingsPanel } from "./SettingsPanel.jsx";
import { LazyThemeEditor } from "./LazyThemeEditor.jsx";
import { LAYER_PRIORITY } from "./ui/layers.js";
import { BUILTIN_THEMES_V2 } from "../theme/builtinThemesV2.js";
import { createUiNavigationError } from "../uiNavigation/uiNavigationModel.js";
import { useUiNavigationTarget, useUiSurface } from "../uiNavigation/UiNavigationContext.jsx";
import { useDevelopmentEventFixtureAdapter } from "../dev/DevelopmentEventFixturesContext.jsx";
import { useEditorDraftSurface } from "../agentControl/EditorDraftContext.jsx";
import {
  mixEditorState,
  useMixDraftGeneration,
  useMixEditorDraftControl,
} from "../agentControl/useMixEditorDraftControl.js";
import { randomUuid } from "../lib/randomUuid.js";

/**
 * @param {{
 *   presentationEnabled?: boolean,
 *   updateSetupPending?: boolean,
 *   dockPresentation?: any,
 *   dockMixEditor?: any,
 *   closeConfirmation?: import("react").ComponentProps<typeof CloseConfirmDialog>,
 *   settings: ReturnType<typeof import("../hooks/useSettings.js").useSettings> &
 *     Partial<ReturnType<typeof import("../hooks/useKeyboardShortcuts.js").useKeyboardShortcuts>>,
 *   onLiveDialogueDetectionChange?: (value: boolean) => any,
 *   onDialogueVadEngineChange?: (value: string) => any,
 *   tourMode?: string,
 *   tourInterruptsFile?: boolean,
 *   hasLiveMeasurement?: boolean,
 *   onHistoryRetentionChange?: (value: string | number) => boolean | Promise<boolean>,
 *   firmwareControls?: ReturnType<typeof import("../hardwareDisplay/firmware/useFirmwareUpdates.js").useFirmwareUpdates>,
 *   updateControls: { updateInfo: { status: string, [key: string]: any }, refreshUpdateCheck: (...args: any[]) => any, details?: any, openDetails: () => void, enabled?: boolean, installationSupported?: boolean, installationUnavailableReason?: string | null },
 *   appVersion: string,
 *   loudnessProfile: ReturnType<typeof import("../hooks/LoudnessProfileContext.jsx").useLoudnessProfile>,
 *   presets: ReturnType<typeof import("../hooks/usePresets.js").usePresets>,
 *   crashReportSetting: ReturnType<typeof import("../hooks/useCrashReportSetting.js").useCrashReportSetting>,
 *   crashReporting: Pick<ReturnType<typeof import("../hooks/useCrashReporting.js").useCrashReporting>, "pendingReport" | "dismissPending">,
 *   packTransfer?: ReturnType<typeof import("../transfer/usePackTransfer.js").usePackTransfer>,
 *   onAgentControlEnabledChange?: (...args: any[]) => any,
 *   onOpenQuickTour?: () => void,
 * }} props
 */
export function AppSettingsOverlays({
  presentationEnabled = true,
  updateSetupPending = false,
  dockPresentation = null,
  dockMixEditor = null,
  closeConfirmation,
  settings,
  tourMode = "live",
  tourInterruptsFile = false,
  hasLiveMeasurement = false,
  onHistoryRetentionChange = settings.setHistoryRetentionSec,
  onLiveDialogueDetectionChange = settings.setLiveDialogueDetection,
  onDialogueVadEngineChange = settings.setDialogueVadEngine,
  updateControls,
  firmwareControls = null,
  appVersion,
  loudnessProfile,
  presets,
  crashReportSetting,
  crashReporting,
  packTransfer = null,
  onAgentControlEnabledChange = () => {},
  onOpenQuickTour,
}) {
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackDirty, setFeedbackDirty] = useState(false);
  // Held here, beside the theme editor's position, because both panels are floating overlays this
  // component owns; nothing outside it needs to know where they sit.
  const [loudnessProfilePos, setLoudnessProfilePos] = useState({ x: 120, y: 120 });
  const [libraryExportOpen, setLibraryExportOpen] = useState(false);
  const [libraryExportFixtureId, setLibraryExportFixtureId] = useState(null);
  const { setSettingsOpen } = settings;
  const closeSettingsForRestart = useCallback(() => setSettingsOpen(false), [setSettingsOpen]);
  const {
    configurationReview,
    decideConfigurationImport,
    configurationBusy,
    configurationStatus,
    exportConfiguration,
    importConfiguration,
    resetConfiguration,
  } = useConfigurationProfileActions(closeSettingsForRestart, settings.settingsOpen);
  const localPack = usePackTransfer();
  const pack = packTransfer ?? localPack;
  const exportDockLibraryItemRef = dockPresentation?.exportDockLibraryItemRef;
  const { exportSelection } = pack;
  useEffect(() => {
    if (!exportDockLibraryItemRef) return undefined;
    exportDockLibraryItemRef.current = (type, id) => exportSelection(type, [id]);
    return () => {
      exportDockLibraryItemRef.current = null;
    };
  }, [exportDockLibraryItemRef, exportSelection]);
  const { beginPaste } = pack;
  const applyImportedItem = async (type, id) => {
    if (type === "themes") {
      settings.setFixedThemeIdFromPicker(id);
      return true;
    }
    if (type === "loudness") {
      if (loudnessProfile.draftBlocksLibraryActions) return false;
      loudnessProfile.select(`profile:${id}`);
      return true;
    }
    return presets.apply(id);
  };
  const { agentControlStatus, agentControlBusy, setAgentControlEnabled } = useAgentControlSettings({
    settingsOpen: settings.settingsOpen,
  });
  const { updateInfo, refreshUpdateCheck, openDetails } = updateControls;
  const { editor, editorPos, moveEditor } = settings;
  const [settingsReady, setSettingsReady] = useState(null);
  const [authoringReady, setAuthoringReady] = useState(null);
  const [settingsGeometry, setSettingsGeometry] = useState(null);
  const [authoringGeometry, setAuthoringGeometry] = useState(null);
  const [previewState, setPreviewState] = useState(null);
  const [dockMixSurfaceId, setDockMixSurfaceId] = useState(null);
  const mixOwner = dockMixEditor?.owner;
  const mixDraft = mixOwner?.draft;
  const mixDraftGeneration = useMixDraftGeneration(mixDraft);
  const dockMixOpen = !presentationEnabled && Boolean(mixDraft);
  const libraryConflict = useLibraryConflict();
  const modalView = libraryConflict.conflict
    ? "libraryConflict"
    : closeConfirmation?.open
      ? "closeConfirmation"
      : null;
  const view =
    modalView ??
    (dockMixOpen
      ? "mix"
      : libraryExportOpen
        ? "libraryExport"
        : feedbackOpen
          ? "feedback"
          : editor.isEditing
            ? "theme"
            : loudnessProfile?.draft
              ? "profile"
              : settings.settingsOpen
                ? "settings"
                : null);
  const identity =
    view === "theme"
      ? `theme:${editor.authoring?.draftId ?? editor.draft?.id}`
      : view === "profile"
        ? `profile:${loudnessProfile.draft.authoring?.draftId}`
        : view;
  const handoff = Boolean(
    (!modalView &&
      (updateControls.details ||
        firmwareControls?.state.details ||
        firmwareControls?.state.failure ||
        pack.review ||
        pack.completion)) ||
    dockPresentation?.suspended
  );
  const session = useMemo(
    () => `${identity}:${handoff}:${presentationEnabled}:${randomUuid()}`,
    [identity, handoff, presentationEnabled]
  );
  const authoring = Boolean(modalView) || ["theme", "profile", "feedback", "mix"].includes(view);
  const presented = presentationEnabled || (authoring ? authoringReady : settingsReady) === session;
  const dockGeometry = authoring ? authoringGeometry : settingsGeometry;
  const publishDockGeometry = dockPresentation?.onGeometry;
  useEffect(() => {
    publishDockGeometry?.(dockGeometry);
  }, [dockGeometry, publishDockGeometry]);

  const themeAuthoring = editor.authoring;
  const themePreviewOpen = previewState?.draftId === identity && previewState.open;
  const setThemePreviewOpen = (open) => setPreviewState({ draftId: identity, open });
  useUiNavigationTarget("themeEditor", {
    blockingEditorId: "theme",
    matches: ({ intent, themeId }) =>
      editor.isEditing &&
      themeAuthoring?.mode === intent &&
      (themeAuthoring?.sourceId ?? null) === (themeId ?? null),
    show: ({ intent, themeId, page }) => {
      const matches =
        editor.isEditing &&
        themeAuthoring?.mode === intent &&
        (themeAuthoring?.sourceId ?? null) === (themeId ?? null);
      if (!matches) {
        if (intent === "create") settings.createCustomTheme();
        else if (intent === "edit") {
          if (!settings.customThemeOptions.some(({ id }) => id === themeId)) {
            throw createUiNavigationError("uiTargetNotFound", {
              kind: "themeEditor",
              themeId,
            });
          }
          settings.editCustomTheme(themeId);
        } else if (intent === "customize") {
          if (!BUILTIN_THEMES_V2[themeId]) {
            throw createUiNavigationError("uiTargetNotFound", {
              kind: "themeEditor",
              themeId,
            });
          }
          settings.customizeBuiltinTheme(themeId);
        } else if (intent === "duplicate") {
          if (!settings.customThemeOptions.some(({ id }) => id === themeId)) {
            throw createUiNavigationError("uiTargetNotFound", {
              kind: "themeEditor",
              themeId,
            });
          }
          settings.duplicateCustomTheme(themeId);
        }
      }
      if (page) editor.setPage(page);
    },
  });
  const themeEditorSurfaceId = useUiSurface({
    active: editor.isEditing && presented,
    lifetimeKey: themeAuthoring?.draftId,
    kind: "themeEditor",
    origin: "navigable",
    blocking: true,
    dirty: editor.dirty,
    stale: editor.stale,
    dismissible: true,
    supportedActions: ["cancel"],
    target: themeAuthoring
      ? {
          intent: themeAuthoring.mode,
          ...(themeAuthoring.sourceId ? { themeId: themeAuthoring.sourceId } : {}),
          draftId: themeAuthoring.draftId,
          page: editor.page,
        }
      : {},
    onCancel: editor.requestDismiss,
    choices: themePreviewOpen
      ? [
          {
            id: "close-preview",
            label: "Close Theme Preview",
            run: () => setThemePreviewOpen(false),
          },
        ]
      : [{ id: "open-preview", label: "Open Theme Preview", run: () => setThemePreviewOpen(true) }],
  });
  useEditorDraftSurface({
    active: editor.isEditing && presented,
    kind: "theme",
    surfaceId: themeEditorSurfaceId,
    controller: editor,
  });

  const profileAuthoring = loudnessProfile?.draft?.authoring;
  useUiNavigationTarget("loudnessProfileEditor", {
    blockingEditorId: "loudnessProfile",
    matches: ({ intent, profileId }) =>
      loudnessProfile?.draft != null &&
      profileAuthoring?.mode === intent &&
      (profileAuthoring?.sourceId ?? null) === (profileId ?? null),
    show: ({ intent, profileId }) => {
      const matches =
        loudnessProfile?.draft != null &&
        profileAuthoring?.mode === intent &&
        (profileAuthoring?.sourceId ?? null) === (profileId ?? null);
      if (matches) return;
      if (intent === "create") loudnessProfile.beginCreate();
      else {
        if (!loudnessProfile.profiles.some(({ id }) => id === profileId)) {
          throw createUiNavigationError("uiTargetNotFound", {
            kind: "loudnessProfileEditor",
            profileId,
          });
        }
        loudnessProfile.beginEdit(profileId);
      }
    },
  });
  const profileEditorSurfaceId = useUiSurface({
    active: loudnessProfile?.draft != null && presented,
    lifetimeKey: profileAuthoring?.draftId,
    kind: "loudnessProfileEditor",
    origin: "navigable",
    blocking: true,
    dirty: loudnessProfile?.draft?.dirty,
    stale: loudnessProfile?.draft?.stale,
    dismissible: true,
    supportedActions: ["cancel"],
    target: profileAuthoring
      ? {
          intent: profileAuthoring.mode,
          ...(profileAuthoring.sourceId ? { profileId: profileAuthoring.sourceId } : {}),
          draftId: profileAuthoring.draftId,
        }
      : {},
    onCancel: loudnessProfile?.requestDismiss,
  });
  useEditorDraftSurface({
    active: loudnessProfile?.draft != null && presented,
    kind: "loudnessProfile",
    surfaceId: profileEditorSurfaceId,
    controller: loudnessProfile,
  });

  useEffect(() => {
    if (!presentationEnabled) return undefined;
    const onPaste = (event) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable
      ) {
        return;
      }
      const text = event.clipboardData?.getData("text/plain");
      if (!text) return;
      event.preventDefault();
      void beginPaste(text);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [beginPaste, presentationEnabled]);

  useDevelopmentEventFixtureAdapter("library-export.pending", {
    establish: (fixtureId) => {
      setLibraryExportFixtureId(fixtureId);
      setLibraryExportOpen(true);
    },
    matches: (fixtureId) => libraryExportOpen && libraryExportFixtureId === fixtureId,
    reset: (fixtureId) => {
      if (libraryExportFixtureId !== fixtureId) return;
      setLibraryExportOpen(false);
      setLibraryExportFixtureId(null);
    },
    canEstablish: () => !libraryExportOpen,
    surface: { kind: "libraryExport", target: { phase: "chooseType" } },
  });
  const packIdle = () => !pack.busy && !pack.review && !pack.completion;
  useDevelopmentEventFixtureAdapter("import-review.pending", {
    ...pack.developmentFixtures.review,
    canEstablish: packIdle,
    surface: { kind: "importReview", target: { phase: "review" } },
  });
  useDevelopmentEventFixtureAdapter("import-complete.pending", {
    ...pack.developmentFixtures.completion,
    canEstablish: packIdle,
    surface: { kind: "importComplete", target: { phase: "complete" } },
  });
  useDevelopmentEventFixtureAdapter("import-complete.multiple", {
    ...pack.developmentFixtures.completion,
    establish: (fixtureId) => pack.developmentFixtures.completion.establish(fixtureId, true),
    canEstablish: packIdle,
    surface: { kind: "importComplete", target: { phase: "complete" } },
  });

  function openFeedback() {
    settings.setSettingsOpen(false);
    setFeedbackOpen(true);
  }

  function cancelFeedback() {
    setFeedbackOpen(false);
    setFeedbackDirty(false);
  }

  const feedback = useFeedbackDraft({
    active: feedbackOpen,
    onClose: cancelFeedback,
    onDirtyChange: setFeedbackDirty,
  });

  useUiNavigationTarget("feedback", {
    blockingEditorId: "feedback",
    matches: () => feedbackOpen,
    show: openFeedback,
  });
  const feedbackSurfaceId = useUiSurface({
    active: feedbackOpen && presented,
    kind: "feedback",
    origin: "navigable",
    blocking: true,
    dirty: feedbackDirty,
    busy: feedback.busy,
    dismissible: !feedback.busy,
    supportedActions: feedback.busy ? [] : ["cancel"],
    target: { phase: feedback.status === "idle" ? "editing" : feedback.status },
    generationKey: feedback.inspectDraft().draftGeneration,
    choices: [
      { id: "cancel", label: "Cancel", run: cancelFeedback },
      {
        id: "send",
        label: "Send",
        disabled: !feedback.canSubmit,
        run: feedback.handleSubmit,
        preview: feedback.previewSubmission,
      },
    ],
    onCancel: cancelFeedback,
  });
  useEditorDraftSurface({
    active: feedbackOpen && presented,
    kind: "feedback",
    surfaceId: feedbackSurfaceId,
    controller: feedback,
  });

  const views = {
    libraryConflict,
    closeConfirmation,
    settings: {
      sectionRequest: settings.settingsSectionRequest,
      hardwarePresets: presets?.list?.map(({ id, name }) => ({ id, name })) ?? [],
      hardwarePresetBlocked: !presets?.list || presets.blocked,
      firmwareSummary: firmwareControls?.summary,
      onDisplayFirmware: firmwareControls?.request,
      onHardwarePreset: (displayId, presetId) =>
        presets?.list &&
        chooseHardwarePreset(displayId, presetId, presets, loudnessProfile.profiles),
      settingsOpen: settings.settingsOpen,
      setSettingsOpen: settings.setSettingsOpen,
      appearance: settings.appearance,
      setAppearanceMode: settings.setAppearanceMode,
      interfaceSize: settings.interfaceSize,
      setInterfaceSize: settings.setInterfaceSize,
      fixedThemeSelectValue: settings.fixedThemeSelectValue,
      setFixedThemeIdFromPicker: settings.setFixedThemeIdFromPicker,
      appVersion: appVersion,
      latestVersion: updateInfo?.latestVersion,
      releaseUrl: updateInfo?.releaseUrl,
      hasUpdate: updateInfo?.hasUpdate,
      updateStatus: updateInfo?.status,
      updateActivity: updateInfo?.activity,
      onCheckForUpdate: refreshUpdateCheck,
      onInstallUpdate: () => openDetails(),
      updatePreferences: updateControls.enabled ? settings.updatePreferences : null,
      setUpdatePreferences: settings.setUpdatePreferences,
      updateInstallationSupported: updateControls.installationSupported,
      updateInstallationUnavailableReason: updateControls.installationUnavailableReason,
      openExternalUrl: openExternalUrl,
      autostartEnabled: settings.autostartEnabled,
      setAutostartEnabled: settings.setAutostartEnabled,
      autostartReady: settings.autostartReady,
      autostartError: settings.autostartError,
      retryAutostart: settings.retryAutostart,
      closeAction: settings.closeAction,
      setCloseAction: settings.setCloseAction,
      tourMode,
      tourInterruptsFile,
      hasLiveMeasurement,
      historyRetentionSec: settings.historyRetentionSec,
      setHistoryRetentionSec: onHistoryRetentionChange,
      liveDialogueDetection: settings.liveDialogueDetection,
      dialogueVadEngine: settings.dialogueVadEngine,
      setLiveDialogueDetection: onLiveDialogueDetectionChange,
      setDialogueVadEngine: onDialogueVadEngineChange,
      keyboardShortcuts: settings.keyboardShortcuts,
      setShortcutAccelerator: settings.setShortcutAccelerator,
      setShortcutGlobal: settings.setShortcutGlobal,
      resetShortcut: settings.resetShortcut,
      setShortcutCapturing: settings.setShortcutCapturing,
      shortcutsReady: settings.shortcutsReady,
      shortcutRegistrationErrors: settings.shortcutRegistrationErrors,
      shortcutSaveErrors: settings.shortcutSaveErrors,
      customThemeOptions: settings.customThemeOptions,
      createCustomTheme: settings.createCustomTheme,
      editCustomTheme: settings.editCustomTheme,
      customizeBuiltinTheme: settings.customizeBuiltinTheme,
      duplicateCustomTheme: settings.duplicateCustomTheme,
      deleteCustomTheme: settings.deleteCustomTheme,
      onExportTheme: (id) => pack.exportSelection("themes", [id]),
      themeControlsDisabled: editor.isEditing,
      onExportConfiguration: exportConfiguration,
      configurationReview,
      onDecideConfigurationImport: decideConfigurationImport,
      onImportConfiguration: importConfiguration,
      onResetConfiguration: resetConfiguration,
      configurationBusy: configurationBusy,
      configurationStatus: configurationStatus,
      onLibraryExport: () => setLibraryExportOpen(true),
      onSharedPackImport: pack.beginSharedImport,
      packBusy: pack.busy,
      packStatus: pack.status,
      agentControlStatus: agentControlStatus,
      agentControlBusy: agentControlBusy,
      onSetAgentControlEnabled: async (next) => {
        const status = await setAgentControlEnabled(next);
        onAgentControlEnabledChange(status?.enabled === true);
      },
      askToSendCrashReports: crashReportSetting.enabled,
      crashReportSettingBusy: crashReportSetting.busy,
      crashReportSettingError: crashReportSetting.error,
      onAskToSendCrashReports: crashReportSetting.setEnabled,
      onOpenFeedback: openFeedback,
      onOpenQuickTour: onOpenQuickTour,
    },
    libraryExport: {
      open: libraryExportOpen,
      itemsByType: {
        loudness: getAdapter("loudness").list(),
        presets: getAdapter("presets").list(),
        themes: getAdapter("themes").list(),
      },
      dependenciesByType: { presets: getAdapter("loudness").list() },
      status: pack.status,
      onExport: pack.exportSelection,
      onClose: () => {
        setLibraryExportOpen(false);
        setLibraryExportFixtureId(null);
      },
    },
    theme: {
      draft: editor.draft,
      original: editor.original,
      onGesture: editor.setGesture,
      onName: editor.setName,
      onColorScheme: editor.updateColorScheme,
      onCore: editor.updateCore,
      onResetCore: editor.resetCore,
      onPaletteColor: editor.updatePaletteColor,
      previewOpen: themePreviewOpen,
      onPreviewOpenChange: setThemePreviewOpen,
      onIntensityStop: editor.updateIntensityStop,
      onIntensityStops: editor.updateIntensityStops,
      onApplyPreset: editor.applyPreset,
      onOverride: editor.updateOverride,
      onResetOverrides: editor.resetOverrides,
      onUndo: editor.undo,
      onRedo: editor.redo,
      canUndo: editor.canUndo,
      canRedo: editor.canRedo,
      canSave: editor.canSave,
      onSave: editor.save,
      onCancel: editor.cancel,
      onDismiss: editor.requestDismiss,
      discardOpen: editor.discardOpen,
      onDiscardOpenChange: (open) => (open ? editor.requestDismiss() : editor.keepEditing()),
      onConfirmDiscard: editor.confirmDiscard,
      editorDraftDecision: {
        editorKind: "theme",
        editorSurfaceId: themeEditorSurfaceId,
      },
      page: editor.page,
      onPageChange: editor.setPage,
      onDelete: undefined,
      dirty: editor.dirty,
      stale: editor.stale,
      pos: editorPos,
      onMove: moveEditor,
    },
    profile: {
      draft: loudnessProfile?.draft,
      onEdit: loudnessProfile?.editDraft,
      onName: loudnessProfile?.setDraftName,
      onReference: loudnessProfile?.setDraftReference,
      onAddRule: loudnessProfile?.addDraftRule,
      onUpdateRule: loudnessProfile?.updateDraftRule,
      onRemoveRule: loudnessProfile?.removeDraftRule,
      onReorderRules: loudnessProfile?.reorderDraftRules,
      onSave: loudnessProfile?.saveDraft,
      onCancel: loudnessProfile?.cancelDraft,
      onDismiss: loudnessProfile?.requestDismiss,
      discardOpen: loudnessProfile?.discardOpen,
      onDiscardOpenChange: (open) =>
        open ? loudnessProfile?.requestDismiss() : loudnessProfile?.keepEditing(),
      onConfirmDiscard: loudnessProfile?.confirmDiscard,
      editorDraftDecision: {
        editorKind: "loudnessProfile",
        editorSurfaceId: profileEditorSurfaceId,
      },
      pos: loudnessProfilePos,
      onMove: setLoudnessProfilePos,
    },
  };
  const feedbackModel = {
    ...feedback,
    onClose: cancelFeedback,
    onPrivacy: () => openExternalUrl(PRIVACY_POLICY_URL),
  };
  const mixState = dockMixOpen
    ? mixEditorState(
        mixOwner,
        dockMixEditor.applications,
        dockMixEditor.outputs,
        dockMixEditor.defaultOutputReference
      )
    : null;
  useMixEditorDraftControl({
    ...dockMixEditor,
    owner: mixOwner ?? {},
    inputs: dockMixEditor?.inputs ?? [],
    surfaceId: dockMixOpen ? dockMixSurfaceId : null,
    draftGeneration: mixDraftGeneration,
    state: mixState,
  });
  const mixModel = dockMixOpen
    ? {
        applications: dockMixEditor.applications,
        inputs: dockMixEditor.inputs,
        outputs: dockMixEditor.outputs,
        defaultOutputReference: dockMixEditor.defaultOutputReference,
        mixPreviewActive: dockMixEditor.mixPreviewActive,
        draftGeneration: mixDraftGeneration,
        draft: mixDraft,
        routingDraft: mixOwner.routingDraft,
        routingApplications: mixOwner.routingApplications,
        saving: mixOwner.saving,
        stale: mixState.stale,
        rename: mixOwner.rename,
        cancel: mixOwner.cancel,
        saveMix: (throwOnError) => {
          if (!mixState.canSave || mixOwner.saving) return;
          return mixState.saveDraft(throwOnError === true);
        },
        toggle: mixOwner.toggle,
        toggleInputChannel: mixOwner.toggleInputChannel,
        replaceSource: mixOwner.replaceSource,
        toggleOutput: mixOwner.toggleOutput,
        setRoutes: mixOwner.setRoutes,
        setFormat: mixOwner.setFormat,
      }
    : null;
  const selectedModel =
    view === "mix" ? mixModel : view === "feedback" ? feedbackModel : views[view];
  const hostOptions = {
    ...dockPresentation,
    enabled: !presentationEnabled && Boolean(dockPresentation),
    active: Boolean(view) && !handoff,
    view,
    session,
    model: selectedModel,
    interfaceSize: settings.interfaceSize,
    focusEpoch: settings.settingsOpenEpoch,
    keyboard: {
      bindings: settings.keyboardShortcuts,
      capturing: settings.shortcutCapturing,
      canClear: dockPresentation?.canClear,
    },
    openSection: () => settings.setSettingsOpen(true),
  };
  useDockSettingsWindow({
    ...hostOptions,
    surface: "dock-settings",
    active: hostOptions.active && !authoring,
    onReady: setSettingsReady,
    onGeometry: setSettingsGeometry,
  });
  useDockSettingsWindow({
    ...hostOptions,
    surface: "dock-authoring",
    active: hostOptions.active && authoring,
    onMixSurface: setDockMixSurfaceId,
    onReady: setAuthoringReady,
    onGeometry: setAuthoringGeometry,
  });
  if (!presentationEnabled) return null;

  return (
    <>
      {closeConfirmation && <CloseConfirmDialog {...closeConfirmation} />}
      <LibraryConflictContent {...libraryConflict} />
      <SettingsPanel {...views.settings} />

      {feedbackOpen ? <FeedbackContent controller={feedback} onClose={cancelFeedback} /> : null}

      {!updateSetupPending && crashReporting.pendingReport ? (
        <CrashReportDialog
          report={crashReporting.pendingReport}
          onClose={crashReporting.dismissPending}
          onDisableAsking={() => crashReportSetting.setEnabled(false)}
        />
      ) : null}

      <LibraryExportDialog {...views.libraryExport} />

      {pack.review ? (
        <ItemPickerDialog
          open
          mode="review"
          type={pack.review.type}
          review={pack.review}
          onConfirm={pack.confirmImport}
          onAction={() => pack.runReviewAction(applyImportedItem)}
          status={pack.status}
          busy={pack.busy}
          onClose={pack.cancelImport}
        />
      ) : null}

      {pack.completion ? (
        <ItemPickerDialog
          open
          mode="complete"
          type={pack.completion.type}
          review={pack.completion}
          onAction={() => pack.runCompletionAction(applyImportedItem)}
          status={pack.status}
          busy={pack.busy}
          onClose={pack.dismissCompletion}
        />
      ) : null}

      {!settings.settingsOpen && !pack.review && !pack.completion && pack.status ? (
        <div
          role="status"
          className={`fixed bottom-4 left-1/2 ${LAYER_PRIORITY} -translate-x-1/2 rounded-md border border-border bg-popover px-3 py-2 text-[length:var(--ui-font-m)] text-popover-foreground shadow-raised`}
        >
          {pack.status}
        </div>
      ) : null}

      {editor.isEditing ? <LazyThemeEditor {...views.theme} /> : null}

      {loudnessProfile?.draft ? <LoudnessProfileEditor {...views.profile} /> : null}
    </>
  );
}
