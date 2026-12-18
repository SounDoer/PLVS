import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { setHistoryProbeRetention } from "../ipc/commands.js";
import { EVICTION_GRACE_MS } from "../lib/FrameIntake.js";
import { useWorkspaceStore } from "../workspace/WorkspaceContext.jsx";
import { useSharedTimeViewport } from "../workspace/useSharedTimeViewport.js";
import { useAppSettings } from "../settings/SettingsContext.jsx";
import { useDock } from "../dock/DockContext.jsx";
import { mergeDockAnalysisRequests, mergeDockRetainedKeys } from "../dock/dockAnalysisRequest.js";
import {
  deriveAnalysisRequests,
  spectrumHoldSubscriptions,
  livePanelSubscriptions,
  reconcileFilePanels,
  deriveRetainedAnalysisKeys,
  unionRetainedAnalysisKeys,
} from "../analysis/analysisRequests.js";
import { effectiveWorkspaceState } from "../analysis/effectiveChannels.js";
import { buildVectorscopePairOptions } from "../math/vectorscopePairMath.js";
import { CHANNEL_ROLE_VOCABULARY, seedTokensFromLabels } from "../math/channelRoles.js";
import { layoutIdForRoles, rolesForLayout } from "../math/channelLayoutTable.js";
import { resolveMixFormat } from "../lib/mixRouting.js";
import {
  deriveBackendAnalysisRequests,
  deriveChannelLabelRuntime,
  deriveSpectrumChannelOptions,
  resolveDockAnalysisPanels,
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
 *   derivedAnalysisRequests: ReturnType<typeof mergeDockAnalysisRequests>,
 *   analysisRequests: ReturnType<typeof deriveBackendAnalysisRequests>,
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

  const previousHistoryRetentionSecRef = useRef(historyRetentionSec);
  useEffect(() => {
    if (previousHistoryRetentionSecRef.current === historyRetentionSec) return;
    previousHistoryRetentionSecRef.current = historyRetentionSec;
    if (sourceMode !== "live") return;
    setSelectedOffset(-1);
    // Each panel clamps the persisted viewport against the new retention at render time. Keep the
    // stored shared and dormant local values intact so increasing retention can reveal them again.
  }, [historyRetentionSec, sourceMode, setSelectedOffset]);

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
  const effectiveWorkspace = useMemo(
    () => effectiveWorkspaceState(workspaceState, channelTopology),
    [workspaceState, channelTopology]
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
  const effectiveDockPanelInstances = useMemo(
    () => resolveDockAnalysisPanels(dockPanelInstances, channelTopology),
    [dockPanelInstances, channelTopology]
  );
  const derivedAnalysisRequests = useMemo(
    () =>
      mergeDockAnalysisRequests(
        deriveAnalysisRequests(effectiveWorkspace, { channelCount }),
        docked ? effectiveDockPanelInstances : false
      ),
    [effectiveWorkspace, channelCount, docked, effectiveDockPanelInstances]
  );
  useLayoutEffect(() => {
    if (sourceMode === "file")
      reconcileFilePanels(fileSession.intake, effectiveWorkspace, derivedAnalysisRequests);
  }, [sourceMode, fileSession.intake, effectiveWorkspace, derivedAnalysisRequests]);
  const liveTopologyRef = useRef(null);
  const displayingLive = sourceMode === "live" && selectedOffset < 0;
  useLayoutEffect(() => {
    // File and the empty display during source switches have their own channel
    // choices. Still honor edits and closes against the last Live topology.
    if (displayingLive && channelCount > 0) liveTopologyRef.current = channelTopology;
    const topology = liveTopologyRef.current;
    const liveWorkspace =
      topology && topology !== channelTopology
        ? effectiveWorkspaceState(workspaceState, topology)
        : effectiveWorkspace;
    const liveRequests =
      liveWorkspace === effectiveWorkspace
        ? derivedAnalysisRequests
        : deriveAnalysisRequests(liveWorkspace, { channelCount: topology.channelCount });
    const { peaks, levels } = livePanelSubscriptions(liveWorkspace, liveRequests);
    liveIntakeRef.current?.livePanelPeaks?.reconcile(peaks);
    liveIntakeRef.current?.peakRuntime?.reconcile(levels, measurementResetEpoch);
    liveIntakeRef.current?.liveSpectrumHolds?.reconcile(
      spectrumHoldSubscriptions(liveWorkspace, liveRequests.spectrumRequests)
    );
  }, [
    liveIntakeRef,
    effectiveWorkspace,
    derivedAnalysisRequests,
    measurementResetEpoch,
    channelCount,
    displayingLive,
    channelTopology,
    workspaceState,
  ]);
  const analysisRequests = useMemo(
    () => deriveBackendAnalysisRequests(derivedAnalysisRequests),
    [derivedAnalysisRequests]
  );
  useLayoutEffect(() => {
    fileRequestInputsRef.current = {
      workspaceState,
      dockPanels: docked ? dockPanelInstances : null,
    };
  }, [fileRequestInputsRef, workspaceState, docked, dockPanelInstances]);
  // Which histories survive is a different question from what Rust computes, so this is derived
  // from the open panels rather than from `analysisRequests` -- and deliberately without `docked`,
  // because AppShell renders the strip or the panels and whichever is hidden comes back intact.
  // A panel falling back keeps both keys: its request's history returns with the wider source.
  const retainedAnalysisKeys = useMemo(
    () =>
      mergeDockRetainedKeys(
        unionRetainedAnalysisKeys(
          deriveRetainedAnalysisKeys(workspaceState),
          effectiveWorkspace === workspaceState
            ? null
            : deriveRetainedAnalysisKeys(effectiveWorkspace)
        ),
        [
          ...dockPanelInstances,
          ...effectiveDockPanelInstances.filter(
            (panel, index) => panel !== dockPanelInstances[index]
          ),
        ]
      ),
    [workspaceState, effectiveWorkspace, dockPanelInstances, effectiveDockPanelInstances]
  );
  // Live follows the open panels and its own rolling window even when File is displayed.
  // A File attempt owns the complete histories of its accepted requests; applying current Live
  // settings here would silently truncate a long file or discard the very data being restored.
  useEffect(() => {
    const windowMs = historyRetentionSec * 1000;
    liveIntakeRef.current?.setRetainedVisualKeys(retainedAnalysisKeys, windowMs);
    if (import.meta.env.VITE_PLVS_HISTORY_PROBE === "1") {
      void setHistoryProbeRetention(
        retainedAnalysisKeys.spectrum,
        EVICTION_GRACE_MS,
        windowMs
      ).catch((error) => console.error("History probe retention update failed", error));
    }
  }, [liveIntakeRef, retainedAnalysisKeys, historyRetentionSec]);
  const { channelRoles } = channelLabelRuntime;
  const { channelRolesRef, dialogueGatingRef, dialogueVadEngineRef, applyMeasurementRules } =
    useRuntimeBackendSync({
      analysisRequests,
      channelRoles,
      dialogueGating,
      dialogueVadEngine,
      running,
      ready: liveLifecycle === "running",
      channelCount,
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
        return true;
      } catch (error) {
        raiseNotice("error", "Could not apply the Live measurement settings", error?.message, {
          requiresAttention: true,
        });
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
