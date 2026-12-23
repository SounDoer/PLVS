import { useCallback, useEffect, useRef, useState } from "react";
import { freezeSnapshot } from "../lib/freezeSnapshot.js";
import { isTauri } from "../ipc/env.js";
import { readHistoryGap } from "../ipc/historyGap.js";
import { restoreSnapshot } from "../lib/restoreSnapshot.js";
import { liveSnapshot, onLiveSnapshot } from "../ipc/liveSnapshot.js";
import { createSnapshotController } from "../lib/snapshotController.js";
import { historyTimestampAt, latestHistoryTimestampMs } from "../lib/historyTimestamps.js";
import { useSessionTimer } from "./useSessionTimer.js";

/**
 * Owner of the shared metering display layer: the meter frame snapshot, history
 * scrub offset, transport notice, session clock, and frame counter. Both engines
 * (live capture, file analysis) write into this layer; panels read it. See
 * https://github.com/SounDoer/PLVS/blob/39a710db60eca7d478627d9e24806a45b10c0ba6/docs/history/specs/2026-07-08-c2-app-state-ownership-design.md.
 *
 * All setters/refs returned here are identity-stable; the wrapper object is not.
 * Engine effects must keep reading fields inside the effect body and must not
 * list the wrapper in dependency arrays.
 */

export const INITIAL_METER_AUDIO = {
  peakDb: [],
  rmsDb: [],
  momentary: -Infinity,
  shortTerm: -Infinity,
  integrated: -Infinity,
  mMax: -Infinity,
  stMax: -Infinity,
  lra: -Infinity,
  tpL: -Infinity,
  tpR: -Infinity,
  truePeakL: -Infinity,
  truePeakR: -Infinity,
  tpMax: -Infinity,
  samplePeakMaxL: -Infinity,
  samplePeakMaxR: -Infinity,
  sampleL: -Infinity,
  sampleR: -Infinity,
  samplePeak: -Infinity,
  correlation: -Infinity,
  sideToMidDb: -Infinity,
  vectorscopePairX: 0,
  vectorscopePairY: 1,
  spectrumResultsByKey: {},
  vectorscopeResultsByKey: {},
};

// Clear-time snapshot, kept verbatim from App's clearMeterDisplayState: it is a
// deliberate full replacement with FEWER keys than INITIAL_METER_AUDIO (e.g. no
// spectrumResultsByKey), preserving the pre-refactor behavior exactly.
export const CLEARED_METER_AUDIO = {
  peakDb: [],
  rmsDb: [],
  momentary: -Infinity,
  shortTerm: -Infinity,
  integrated: -Infinity,
  mMax: -Infinity,
  stMax: -Infinity,
  lra: -Infinity,
  tpL: -Infinity,
  tpR: -Infinity,
  truePeakL: -Infinity,
  truePeakR: -Infinity,
  tpMax: -Infinity,
  samplePeakMaxL: -Infinity,
  samplePeakMaxR: -Infinity,
  sampleL: -Infinity,
  sampleR: -Infinity,
  samplePeak: -Infinity,
  correlation: -Infinity,
};

export function useMeterDisplay(liveIntakeRef = null, sourceSelectionRef = null) {
  const controller = useRef(null);
  const anchor = useRef(null);
  // A relative Transport command has no explicit chart timestamp. Keep
  // its accepted native position for rendering without changing that contract.
  const [snapshotTargetMs, setSnapshotTargetMs] = useState(null);
  const [snapshotPosition, setSnapshotPosition] = useState(null);
  const [acceptedSource, setAcceptedSource] = useState(null);
  const [snapshotIntake, setSnapshotIntake] = useState(null);
  const restore = useRef(null);
  const restored = useRef(null);
  const [audio, setAudioState] = useState({ ...INITIAL_METER_AUDIO });
  const [selectedOffset, setSelectedOffsetState] = useState(-1);
  const [requestedTimestampMs, setRequestedTimestampMs] = useState(null);
  const [snapshotBaseElapsedMs, setSnapshotBaseElapsedMs] = useState(null);
  const [notice, setNotice] = useState(null);
  const [mixCaptureStatus, setMixCaptureStatus] = useState(null);
  const mixEpisodeRef = useRef(0);
  const mixClearTimeRef = useRef(0);
  const [showClock, setShowClock] = useState(false);
  const selectedOffsetRef = useRef(-1);
  const latestAudioRef = useRef(audio);
  const frameRef = useRef(0);
  const guardTimerRef = useRef(null);
  const clock = useSessionTimer();
  const { getElapsedMs } = clock;

  const setAudio = useCallback(
    (nextAudio, drawing = undefined) => {
      const next = typeof nextAudio === "function" ? nextAudio(latestAudioRef.current) : nextAudio;
      if (
        liveIntakeRef &&
        sourceSelectionRef &&
        sourceSelectionRef.current.mode === "live" &&
        selectedOffsetRef.current < 0
      ) {
        liveIntakeRef.current?.observeLiveTopology?.(next);
      }
      latestAudioRef.current = next;
      // Snapshot and measurement consumers must never capture a carried drawing.
      setAudioState(drawing ?? next);
    },
    [liveIntakeRef, sourceSelectionRef]
  );

  const commitOffset = useCallback(
    (nextOffset, cursor = null) => {
      const previous = selectedOffsetRef.current;
      const value = typeof nextOffset === "function" ? nextOffset(previous) : nextOffset;
      selectedOffsetRef.current = value;
      setSnapshotPosition(cursor?.position ?? null);
      setSnapshotTargetMs(cursor?.targetMs ?? null);
      setSnapshotIntake(cursor?.intake ?? null);
      setAcceptedSource(cursor?.acceptedSource ?? null);
      setRequestedTimestampMs(value >= 0 ? (cursor?.timestampMs ?? null) : null);
      if (value >= 0 && previous < 0) {
        // Read the session clock even when a hidden window has paused animation frames.
        setSnapshotBaseElapsedMs(cursor?.elapsedMs ?? getElapsedMs());
      } else if (value < 0) {
        setSnapshotBaseElapsedMs(null);
      }
      setSelectedOffsetState(value);
      if (previous >= 0 && value < 0) {
        setAudio(latestAudioRef.current);
      }
    },
    [getElapsedMs, setAudio]
  );

  const setSelectedOffset = useCallback(
    (nextOffset, cursor = null) => {
      const offset =
        typeof nextOffset === "function" ? nextOffset(selectedOffsetRef.current) : nextOffset;
      const remote = controller.current;
      if (offset < 0) {
        restored.current = null;
        anchor.current = null;
        restore.current?.abort();
        commitOffset(offset);
        if (sourceSelectionRef?.current.mode === "live") return remote?.clear();
        return;
      }
      if (!liveIntakeRef || !sourceSelectionRef) return commitOffset(offset, cursor);
      const intake = liveIntakeRef.current;
      const generation = anchor.current?.generation ?? intake?.historyGeneration;
      if (!remote || sourceSelectionRef.current.mode !== "live" || generation == null) {
        return commitOffset(offset, cursor);
      }
      if (anchor.current?.generation !== generation) {
        const rows = intake.getLoudnessHistory();
        anchor.current = {
          generation,
          first: historyTimestampAt(rows, 0) ?? 0,
          edge: latestHistoryTimestampMs(rows) ?? intake.getWaveformBlocks()?.latestMs ?? 0,
          elapsedMs: getElapsedMs(),
        };
      }
      const { first, edge, elapsedMs } = anchor.current;
      const targetMs = cursor?.timestampMs ?? Math.max(first, edge - offset * 1000);
      return remote.select({
        generation,
        targetMs,
        offset,
        elapsedMs,
        relative: cursor?.timestampMs == null,
      });
    },
    [commitOffset, getElapsedMs, liveIntakeRef, sourceSelectionRef]
  );

  const changeDisplayedSource = useCallback(() => {
    // useSnapshot releases its committed backing views as soon as File
    // replaces Live. Keep the native cut, never reuse those detached views.
    restored.current = null;
    anchor.current = null;
    restore.current?.abort();
    commitOffset(-1);
    if (sourceSelectionRef && sourceSelectionRef.current.mode === "live")
      controller.current?.redisplay();
  }, [commitOffset, sourceSelectionRef]);

  const selectSnapshot = setSelectedOffset;
  const clearSnapshot = useCallback(() => setSelectedOffset(-1), [setSelectedOffset]);

  useEffect(() => {
    selectedOffsetRef.current = selectedOffset;
  }, [selectedOffset]);

  useEffect(
    () => () => {
      if (guardTimerRef.current) clearTimeout(guardTimerRef.current);
    },
    []
  );

  const clearGuardTimer = useCallback(() => {
    if (guardTimerRef.current) {
      clearTimeout(guardTimerRef.current);
      guardTimerRef.current = null;
    }
  }, []);

  const clearNotice = useCallback(() => {
    clearGuardTimer();
    setNotice(null);
  }, [clearGuardTimer]);

  const clearDialogueNotice = useCallback(() => {
    setNotice((current) => (current?.helpTopic === "dialogue-detection" ? null : current));
  }, []);

  const raiseNotice = useCallback(
    /** @param {string} kind @param {string} text @param {string} [details] */
    (
      kind,
      text,
      details,
      options = /** @type {{requiresAttention?: boolean, helpTopic?: string, persistent?: boolean}} */ ({})
    ) => {
      clearGuardTimer();
      setNotice({
        kind,
        text,
        ...(typeof details === "string" && details ? { details } : null),
        ...(options.helpTopic ? { helpTopic: options.helpTopic } : null),
        ...(options.requiresAttention === true ? { requiresAttention: true } : null),
      });
      // Refusals and informational notices describe a moment rather than a state to act on, so
      // they clear themselves; errors stay until the next action. A persistent informational
      // notice explains a state the user may only see later, such as Live stopped by sleep.
      if (kind === "guard" || (kind === "info" && options.persistent !== true)) {
        guardTimerRef.current = setTimeout(() => {
          guardTimerRef.current = null;
          setNotice(null);
        }, 5000);
      }
    },
    [clearGuardTimer]
  );

  useEffect(() => {
    if (!liveIntakeRef || !sourceSelectionRef || !isTauri()) return;
    let loading = null;
    const instance = createSnapshotController({
      request: liveSnapshot,
      publish(state, intent) {
        if (loading && loading.token !== state?.position?.token) {
          loading.abort.abort();
          loading = null;
        }
        if (sourceSelectionRef.current.mode !== "live") {
          if (restored.current?.token !== state?.position?.token) restored.current = null;
          return;
        }
        if (!state) {
          restored.current = null;
          anchor.current = null;
          if (selectedOffsetRef.current >= 0) commitOffset(-1);
          return;
        }
        const live = liveIntakeRef.current;
        const { generation } = state.stamp;
        if (live.historyGeneration != null && generation !== live.historyGeneration) return;
        const { token, targetMs, startMs, endMs } = state.position;
        anchor.current = { generation, first: startMs, edge: endMs, elapsedMs: endMs };
        const show = (intake) => {
          commitOffset(intent?.relative ? intent.offset : Math.max(0, endMs - targetMs) / 1000, {
            timestampMs: intent?.relative ? null : targetMs,
            targetMs,
            position: state.position,
            intake,
            acceptedSource: restored.current?.source,
            elapsedMs: endMs,
          });
        };
        if (restored.current?.token === token) return show(restored.current.intake);
        if (loading?.token === token && !loading.abort.signal.aborted) {
          loading.show = show;
          loading.selection = state;
          return;
        }
        if (intent && live.matchesPublication(state)) {
          // No render or await between checking the sequence and freezing.
          restored.current = {
            token,
            intake: null,
            source: freezeSnapshot(live, latestAudioRef.current),
          };
          return show(null);
        }
        const abort = new AbortController();
        restore.current = abort;
        loading = { token, show, abort, selection: state };
        void restoreSnapshot(
          state,
          Array.from(live.spectrumKeys() ?? []),
          readHistoryGap,
          abort.signal,
          live.createReviewIndex()
        )
          .then((view) => {
            if (!view || abort.signal.aborted || controller.current !== instance) return;
            if (live.historyGeneration != null && live.historyGeneration !== generation) return;
            instance.restored(loading.selection);
            restored.current = view;
            loading.show(view.intake);
          })
          .catch((error) => {
            if (abort.signal.aborted || loading?.abort !== abort) return;
            const { selection } = loading;
            loading = null;
            restored.current = null;
            anchor.current = null;
            commitOffset(-1);
            raiseNotice("error", "Snapshot Unavailable", String(error));
            void instance.restoreFailed(selection);
          })
          .finally(() => {
            if (loading?.abort === abort) loading = null;
          });
      },
      failed(error) {
        anchor.current = null;
        raiseNotice("error", "Snapshot Unavailable", String(error));
      },
    });
    controller.current = instance;
    let detach;
    void onLiveSnapshot(instance.observe)
      .then(async (release) => {
        if (controller.current !== instance) return release();
        detach = release;
        const initial = await liveSnapshot();
        if (initial.position) instance.observe(initial);
      })
      .catch(() => {});
    return () => {
      controller.current = null;
      restored.current = null;
      restore.current?.abort();
      instance.dispose();
      detach?.();
    };
  }, [liveIntakeRef, sourceSelectionRef, commitOffset, raiseNotice]);

  const clearAudio = useCallback(() => setAudio({ ...CLEARED_METER_AUDIO }), [setAudio]);
  const beginMixCapture = useCallback((sourceId, continued) => {
    if (!continued) mixClearTimeRef.current = Date.now();
    const episode = ++mixEpisodeRef.current;
    setMixCaptureStatus((current) =>
      sourceId
        ? {
            sourceId,
            unavailable: [],
            lastPartialAt:
              continued && current?.sourceId === sourceId ? current.lastPartialAt : null,
            incomplete: Boolean(continued && current?.sourceId === sourceId && current.incomplete),
            episode: continued && current?.sourceId === sourceId ? current.episode : episode,
          }
        : null
    );
  }, []);
  const updateMixCapture = useCallback((sourceId, { unavailable, partialAt }) => {
    const episode = ++mixEpisodeRef.current;
    setMixCaptureStatus((current) => {
      if (current?.sourceId !== sourceId) return current;
      const freshPartial =
        Number.isFinite(partialAt) &&
        partialAt >= mixClearTimeRef.current &&
        (current.lastPartialAt === null || partialAt > current.lastPartialAt);
      const incomplete = current.incomplete || freshPartial;
      if (!freshPartial && current.unavailable.join() === unavailable.join()) return current;
      const newEpisode =
        ((unavailable.length > 0 || freshPartial) && current.unavailable.length === 0) ||
        (incomplete && !current.incomplete);
      return {
        ...current,
        unavailable,
        lastPartialAt: freshPartial ? partialAt : current.lastPartialAt,
        incomplete,
        episode: newEpisode ? episode : current.episode,
      };
    });
  }, []);
  const clearMixMeasurement = useCallback(() => {
    mixClearTimeRef.current = Date.now();
    setMixCaptureStatus((current) =>
      current?.incomplete ? { ...current, incomplete: false, lastPartialAt: null } : current
    );
  }, []);

  return {
    audio,
    setAudio,
    latestAudioRef,
    selectedOffset,
    setSelectedOffset,
    changeDisplayedSource,
    selectSnapshot,
    clearSnapshot,
    requestedTimestampMs,
    snapshotTargetMs,
    acceptedSource,
    snapshotToken: snapshotPosition?.token ?? null,
    frozenHistorySec: snapshotPosition?.historyWindowSec ?? null,
    snapshotIntake,
    snapshotBaseElapsedMs,
    selectedOffsetRef,
    frameRef,
    notice,
    mixCaptureStatus,
    beginMixCapture,
    updateMixCapture,
    clearMixMeasurement,
    raiseNotice,
    clearNotice,
    clearDialogueNotice,
    showClock,
    setShowClock,
    clock,
    clearAudio,
  };
}
