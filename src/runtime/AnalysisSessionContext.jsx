import { flushPersistence } from "../persistence/index.js";
import { isTauri } from "../ipc/env.js";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { setHistoryRetention } from "../ipc/commands.js";
import { useWorkspaceStore } from "../workspace/WorkspaceContext.jsx";
import { useSharedTimeViewport } from "../workspace/useSharedTimeViewport.js";
import { useAppSettings } from "../settings/SettingsContext.jsx";
import { useDock } from "../dock/DockContext.jsx";
import { mergeDockRetainedKeys } from "../dock/dockAnalysisRequest.js";
import {
  spectrumHoldSubscriptions,
  livePanelSubscriptions,
  reconcileFilePanels,
  deriveRetainedAnalysisKeys,
  unionRetainedAnalysisKeys,
} from "../analysis/analysisRequests.js";
import { buildVectorscopePairOptions } from "../math/vectorscopePairMath.js";
import { CHANNEL_ROLE_VOCABULARY, seedTokensFromLabels } from "../math/channelRoles.js";
import { layoutIdForRoles, rolesForLayout } from "../math/channelLayoutTable.js";
import { resolveMixFormat } from "../lib/mixRouting.js";
import {
  deriveChannelLabelRuntime,
  deriveSpectrumChannelOptions,
  deriveDisplayAnalysis,
} from "./appRuntimeDerivations.js";
import { useMeterDisplayState, useMeterRuntime } from "./MeterRuntimeContext.jsx";
import { useSource } from "./SourceContext.jsx";
import { useSourceActions } from "./SourceActionsContext.jsx";
import { useDisplayChannels } from "./DisplaySnapshotContext.jsx";
import { useRuntimeBackendSync } from "./useRuntimeBackendSync.js";
import { UI_PREFERENCES } from "../uiPreferences.js";

/**
 * @typedef {ReturnType<typeof useRuntimeBackendSync> & {
 *   channelCount: number,
 *   channelLayoutLocked: boolean,
 *   channelLabelRuntime: ReturnType<typeof deriveChannelLabelRuntime>,
 *   sourceChannels: { channelCount: number, layoutId: string | null, roles: string[], locked: boolean, canReset: boolean, expanded: boolean },
 *   setSourceChannelsExpanded: (expanded: boolean) => void,
 *   peakLabelContext: any,
 *   setChannelLabelToken: (index: number, token: string) => void,
 *   setChannelLayout: (layoutId: string) => void,
 *   resetChannelLabels: () => void,
 *   vectorscopePairOptions: any[],
 *   spectrumChannelOptions: any[],
 *   channelTopology: import("../analysis/effectiveChannels.js").ChannelTopology,
 *   derivedAnalysisRequests: ReturnType<typeof deriveDisplayAnalysis>["derived"],
 *   analysisRequests: ReturnType<typeof deriveDisplayAnalysis>["requests"],
 *   fileDurationMs: number | undefined,
 * }} AnalysisSession
 */
const AnalysisSessionContext = createContext(/** @type {AnalysisSession | null} */ (null));

/**
 * What is being analysed and how its channels are named: the channel count and labels, and the
 * analysis requests derived from the open panels -- with each panel's requested channels resolved
 * against what the source offers -- and their synchronization to the Rust engine.
 *
 * Subscribe to displayed channel metadata so ordinary level changes leave the session alone.
 *
 * Its effects stay in this one component in a fixed order.
 */
export function AnalysisSessionProvider({ children }) {
  const { state: workspaceState } = useWorkspaceStore();
  const { setHistoryWindowSec, setHistoryOffsetSec } = useSharedTimeViewport();
  const {
    sourceMode,
    liveIntakeRef,
    fileRequestInputsRef,
    running,
    liveLifecycle,
    clearLiveForControl,
    liveClearTarget,
    deferLiveClear,
  } = useMeterRuntime();
  const { selectedOffset, setSelectedOffset, raiseNotice } = useMeterDisplayState();
  const { channelCount, autoChannelRoles, hasCustomLayout } = useDisplayChannels();
  const {
    selectedSource,
    captureDeviceId,
    sourceMixes,
    audioOutputs,
    defaultOutputReference,
    mixRouting,
  } = useSource();
  const [sourceChannelsExpanded, setSourceChannelsExpanded] = useState(false);
  const channelLayoutLocked = sourceMode === "live" && selectedSource?.type === "Mix";
  const selectedMix = channelLayoutLocked
    ? sourceMixes.list.find(({ id }) => id === captureDeviceId)
    : null;
  const { fileSession, dialogueGating, resetLiveDisplayControls, measurementResetEpoch } =
    useSourceActions();
  const { docked, layout: dockLayout } = useDock();
  const {
    historyRetentionSec,
    dialogueVadEngine,
    channelLabelOverrides,
    setChannelLabelOverrides,
    setLiveDialogueDetection,
    setDialogueVadEngine,
  } = useAppSettings();

  const fileDurationMs = fileSession.summary?.durationMs ?? fileSession.metadata?.durationMs;
  // Once a file's duration is known (probe metadata while analyzing, or the final summary), fit the
  // shared time window to the whole file and reset scrub so the full analyzed curve shows over
  // an absolute media-time axis. selectedOffset is intentionally not a dependency so user scrubbing
  // afterwards is preserved; getHistoryViewport clamps the window to [MIN, MAX].
  useEffect(() => {
    if (sourceMode !== "file") return;
    if (fileSession.state !== "analyzing" && fileSession.state !== "complete") return;
    setHistoryWindowSec(
      Number.isFinite(fileDurationMs)
        ? fileDurationMs / 1000
        : UI_PREFERENCES.modules.loudness.history.defaultWindowSec
    );
    setHistoryOffsetSec(0);
    setSelectedOffset(-1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceMode, fileSession.id, fileDurationMs]);

  const channelLabelRuntime = useMemo(
    () =>
      deriveChannelLabelRuntime({
        channelCount,
        channelLabelOverrides:
          sourceMode === "live" && !channelLayoutLocked ? channelLabelOverrides : {},
        autoChannelRoles,
      }),
    [channelCount, channelLabelOverrides, autoChannelRoles, channelLayoutLocked, sourceMode]
  );
  const peakLabelContext = channelLabelRuntime.peakLabelContext;
  const channelAutoTokens = useMemo(
    () => seedTokensFromLabels(channelLabelRuntime.channelAutoLabels),
    [channelLabelRuntime.channelAutoLabels]
  );
  const sourceChannels = useMemo(() => {
    const mixRoles = channelLayoutLocked
      ? (mixRouting?.roles ??
        (selectedMix
          ? resolveMixFormat(selectedMix, audioOutputs, defaultOutputReference).roles
          : null))
      : null;
    return {
      channelCount: mixRoles?.length ?? channelCount,
      layoutId: mixRoles
        ? (layoutIdForRoles(mixRoles) ?? "custom")
        : (channelLabelRuntime.selectedLayoutId ?? (hasCustomLayout ? "custom" : null)),
      roles: mixRoles ?? channelLabelRuntime.channelLabelTokens,
      locked: channelLayoutLocked,
      canReset:
        channelLabelRuntime.channelLabelOverride !== null &&
        JSON.stringify(channelLabelRuntime.channelLabelOverride) !==
          JSON.stringify(channelAutoTokens),
      expanded: sourceChannelsExpanded,
    };
  }, [
    audioOutputs,
    channelAutoTokens,
    channelCount,
    channelLabelRuntime,
    channelLayoutLocked,
    defaultOutputReference,
    hasCustomLayout,
    mixRouting,
    selectedMix,
    sourceChannelsExpanded,
  ]);

  /** Use stereo (2ch) choices when idle so Settings shows default L/R instead of an empty state. */
  const vectorscopePairOptions = useMemo(() => {
    const n = channelCount >= 2 ? channelCount : channelCount === 0 ? 2 : 1;
    return buildVectorscopePairOptions(n, peakLabelContext);
  }, [channelCount, peakLabelContext]);

  const spectrumChannelOptions = useMemo(
    () => deriveSpectrumChannelOptions(channelCount, peakLabelContext),
    [channelCount, peakLabelContext]
  );

  // What the current source offers. Panels keep their requested channels; requests and history
  // keys use the effective ones resolved against this, so a narrower source never rewrites a panel.
  const channelTopology = useMemo(
    () => ({ channelCount, spectrumChannelOptions, peakLabelContext }),
    [channelCount, spectrumChannelOptions, peakLabelContext]
  );
  const dockPanelInstances = useMemo(
    () =>
      dockLayout.panels.map((panel) => ({
        panelId: panel.id,
        moduleId: panel.moduleId,
        controls: dockLayout.controlsByPanelId[panel.id],
      })),
    [dockLayout.panels, dockLayout.controlsByPanelId]
  );
  const view = useMemo(
    () => deriveDisplayAnalysis(workspaceState, channelTopology, dockPanelInstances, docked),
    [workspaceState, channelTopology, dockPanelInstances, docked]
  );
  const {
    workspace: effectiveWorkspace,
    dock: effectiveDockPanelInstances,
    derived: derivedAnalysisRequests,
    requests: analysisRequests,
  } = view;
  useLayoutEffect(() => {
    if (sourceMode === "file")
      reconcileFilePanels(fileSession.intake, effectiveWorkspace, derivedAnalysisRequests);
  }, [sourceMode, fileSession.intake, effectiveWorkspace, derivedAnalysisRequests]);
  const [input, setInput] = useState(null);
  useLayoutEffect(() => liveIntakeRef.current?.subscribeLiveTopology?.(setInput), [liveIntakeRef]);
  const liveTopology = useMemo(() => {
    if (
      !input ||
      (sourceMode === "live" && selectedOffset < 0 && channelCount === input.channelCount)
    )
      return channelTopology;
    const { peakLabelContext } = deriveChannelLabelRuntime({
      ...input,
      channelLabelOverrides: channelLayoutLocked ? {} : channelLabelOverrides,
    });
    return {
      channelCount: input.channelCount,
      peakLabelContext,
      spectrumChannelOptions: deriveSpectrumChannelOptions(input.channelCount, peakLabelContext),
    };
  }, [
    input,
    sourceMode,
    selectedOffset,
    channelCount,
    channelTopology,
    channelLayoutLocked,
    channelLabelOverrides,
  ]);
  const live = useMemo(
    () =>
      liveTopology === channelTopology
        ? view
        : deriveDisplayAnalysis(workspaceState, liveTopology, dockPanelInstances, docked),
    [view, liveTopology, channelTopology, workspaceState, dockPanelInstances, docked]
  );
  useLayoutEffect(() => {
    const { workspace: liveWorkspace, derived: liveRequests } = live;
    const { peaks, levels } = livePanelSubscriptions(liveWorkspace, liveRequests);
    liveIntakeRef.current?.livePanelPeaks?.reconcile(peaks);
    liveIntakeRef.current?.peakRuntime?.reconcile(levels, measurementResetEpoch);
    liveIntakeRef.current?.liveSpectrumHolds?.reconcile(
      spectrumHoldSubscriptions(liveWorkspace, liveRequests.spectrumRequests)
    );
  }, [liveIntakeRef, live, measurementResetEpoch]);
  useLayoutEffect(() => {
    fileRequestInputsRef.current = {
      workspaceState,
      dockPanels: docked ? dockPanelInstances : null,
    };
  }, [fileRequestInputsRef, workspaceState, docked, dockPanelInstances]);
  // Keep append buffers warm and request Snapshot pages for open panels and
  // their channel fallbacks. The recording itself ages only with measurement time.
  const retainedAnalysisKeys = useMemo(
    () =>
      mergeDockRetainedKeys(
        unionRetainedAnalysisKeys(
          unionRetainedAnalysisKeys(
            deriveRetainedAnalysisKeys(workspaceState),
            live.workspace === effectiveWorkspace
              ? null
              : deriveRetainedAnalysisKeys(live.workspace)
          ),
          effectiveWorkspace === workspaceState
            ? null
            : deriveRetainedAnalysisKeys(effectiveWorkspace)
        ),
        [
          ...dockPanelInstances,
          ...live.dock.filter(
            (panel, index) =>
              panel !== dockPanelInstances[index] && panel !== effectiveDockPanelInstances[index]
          ),
          ...effectiveDockPanelInstances.filter(
            (panel, index) => panel !== dockPanelInstances[index]
          ),
        ]
      ),
    [workspaceState, effectiveWorkspace, dockPanelInstances, effectiveDockPanelInstances, live]
  );
  // Live follows the open panels and its own rolling window even when File is displayed.
  // A File attempt owns the complete histories of its accepted requests; applying current Live
  // settings here would silently truncate a long file or discard the very data being restored.
  useEffect(() => {
    const windowMs = historyRetentionSec * 1000;
    liveIntakeRef.current?.setRetainedVisualKeys(retainedAnalysisKeys, windowMs);
  }, [liveIntakeRef, retainedAnalysisKeys, historyRetentionSec]);
  useEffect(() => {
    if (isTauri()) {
      void setHistoryRetention(historyRetentionSec * 1000).catch((error) =>
        console.error("History retention update failed", error)
      );
    }
  }, [historyRetentionSec]);
  const { channelRoles } = channelLabelRuntime;
  const { channelRolesRef, dialogueGatingRef, dialogueVadEngineRef, applyMeasurementRules } =
    useRuntimeBackendSync({
      analysisRequests: live.requests,
      channelRoles:
        input && sourceMode === "live" && !channelLayoutLocked
          ? (channelLabelOverrides[input.channelCount] ?? null)
          : channelRoles,
      dialogueGating,
      dialogueVadEngine,
      running,
      ready: liveLifecycle === "running",
      channelCount: liveTopology.channelCount,
      clearLiveForControl,
      liveClearTarget,
      deferLiveClear,
      resetLiveDisplayControls,
      raiseNotice,
    });
  const applyMeasurementEdit = useCallback(
    async (patch, commit) => {
      try {
        await applyMeasurementRules(patch);
        commit();
      } catch (error) {
        raiseNotice("error", "Could not apply the Live measurement settings", error?.message, {
          requiresAttention: true,
        });
        return false;
      }
      // A reload reads the leased Workspace. Wait for the queued change
      // before reporting success. A failed save cannot undo a meter reset.
      try {
        await flushPersistence();
        return true;
      } catch (error) {
        raiseNotice(
          "error",
          "Could not confirm the Live measurement settings were saved",
          error?.message,
          {
            requiresAttention: true,
          }
        );
        return false;
      }
    },
    [applyMeasurementRules, raiseNotice]
  );

  const changeLiveDialogueDetection = useCallback(
    (enabled) =>
      applyMeasurementEdit({ dialogueGating: enabled }, () => setLiveDialogueDetection(enabled)),
    [applyMeasurementEdit, setLiveDialogueDetection]
  );
  const changeDialogueVadEngine = useCallback(
    (engine) =>
      applyMeasurementEdit({ dialogueVadEngine: engine }, () => setDialogueVadEngine(engine)),
    [applyMeasurementEdit, setDialogueVadEngine]
  );

  const commitChannelRoles = useCallback(
    (roles) => {
      const next = JSON.stringify(roles) === JSON.stringify(channelAutoTokens) ? null : roles;
      if (
        sourceMode !== "live" ||
        channelCount <= 0 ||
        channelLayoutLocked ||
        JSON.stringify(next) === JSON.stringify(channelRoles)
      )
        return;
      return applyMeasurementEdit({ channelRoles: next }, () =>
        setChannelLabelOverrides((current) => {
          const updated = { ...current };
          if (next) updated[channelCount] = next;
          else delete updated[channelCount];
          return updated;
        })
      );
    },
    [
      applyMeasurementEdit,
      channelAutoTokens,
      channelCount,
      channelLayoutLocked,
      channelRoles,
      setChannelLabelOverrides,
      sourceMode,
    ]
  );

  const setChannelLabelToken = useCallback(
    (index, token) => {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= channelCount ||
        !CHANNEL_ROLE_VOCABULARY.some(({ id }) => id === token)
      )
        return;
      const next = (channelLabelOverrides[channelCount] ?? channelAutoTokens).slice();
      next[index] = token;
      return commitChannelRoles(next);
    },
    [channelCount, channelLabelOverrides, channelAutoTokens, commitChannelRoles]
  );

  const setChannelLayout = useCallback(
    (/** @type {string} */ layoutId) => {
      if (layoutId === "custom") return;
      const roles = rolesForLayout(layoutId);
      if (roles.length !== channelCount) return;
      return commitChannelRoles(roles);
    },
    [channelCount, commitChannelRoles]
  );

  const resetChannelLabels = useCallback(() => commitChannelRoles(null), [commitChannelRoles]);

  const value = useMemo(
    () => ({
      channelCount,
      channelLayoutLocked,
      channelLabelRuntime,
      sourceChannels,
      setSourceChannelsExpanded,
      peakLabelContext,
      changeLiveDialogueDetection,
      changeDialogueVadEngine,
      setChannelLabelToken,
      setChannelLayout,
      resetChannelLabels,
      vectorscopePairOptions,
      spectrumChannelOptions,
      channelTopology,
      derivedAnalysisRequests,
      analysisRequests,
      fileDurationMs,
      channelRolesRef,
      dialogueGatingRef,
      dialogueVadEngineRef,
      applyMeasurementRules,
    }),
    [
      channelCount,
      channelLayoutLocked,
      channelLabelRuntime,
      sourceChannels,
      peakLabelContext,
      changeLiveDialogueDetection,
      changeDialogueVadEngine,
      setChannelLabelToken,
      setChannelLayout,
      resetChannelLabels,
      vectorscopePairOptions,
      spectrumChannelOptions,
      channelTopology,
      derivedAnalysisRequests,
      analysisRequests,
      fileDurationMs,
      channelRolesRef,
      dialogueGatingRef,
      dialogueVadEngineRef,
      applyMeasurementRules,
    ]
  );
  return (
    <AnalysisSessionContext.Provider value={value}>{children}</AnalysisSessionContext.Provider>
  );
}

export function useAnalysisSession() {
  const session = useContext(AnalysisSessionContext);
  if (!session) throw new Error("useAnalysisSession must be used inside AnalysisSessionProvider");
  return session;
}
