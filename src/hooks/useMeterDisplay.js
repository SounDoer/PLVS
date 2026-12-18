import { useCallback, useEffect, useRef, useState } from "react";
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

export function useMeterDisplay() {
  const [audio, setAudioState] = useState({ ...INITIAL_METER_AUDIO });
  const [selectedOffset, setSelectedOffsetState] = useState(-1);
  const [requestedTimestampMs, setRequestedTimestampMs] = useState(null);
  const [selectedSnapshotTimeMs, setSelectedSnapshotTimeMs] = useState(null);
  const [notice, setNotice] = useState(null);
  const [mixCaptureStatus, setMixCaptureStatus] = useState(null);
  const mixEpisodeRef = useRef(0);
  const mixClearTimeRef = useRef(0);
  const [showClock, setShowClock] = useState(false);
  const selectedOffsetRef = useRef(-1);
  const latestAudioRef = useRef(audio);
  const snapshotBaseElapsedMsRef = useRef(null);
  const frameRef = useRef(0);
  const guardTimerRef = useRef(null);
  const clock = useSessionTimer();
  const { getElapsedMs } = clock;

  const setAudio = useCallback((nextAudio) => {
    const next = typeof nextAudio === "function" ? nextAudio(latestAudioRef.current) : nextAudio;
    latestAudioRef.current = next;
    setAudioState(next);
  }, []);

  const setSelectedOffset = useCallback(
    (nextOffset, cursor = null) => {
      const previous = selectedOffsetRef.current;
      const value = typeof nextOffset === "function" ? nextOffset(previous) : nextOffset;
      selectedOffsetRef.current = value;
      setRequestedTimestampMs(value >= 0 ? (cursor?.timestampMs ?? null) : null);
      if (value >= 0) {
        if (!Number.isFinite(snapshotBaseElapsedMsRef.current)) {
          // Derived from the start time, not the rAF-published value, which stops while the
          // window is hidden (for example during an Agent Control Snapshot selection).
          snapshotBaseElapsedMsRef.current = getElapsedMs();
        }
        // The capture timeline and the UI clock have different origins. Measure the
        // cursor's age from the frozen edge, even beyond the final scalar row.
        const ageMs = cursor ? cursor.edgeMs - cursor.timestampMs : value * 1000;
        setSelectedSnapshotTimeMs(Math.max(0, snapshotBaseElapsedMsRef.current - ageMs));
      } else {
        snapshotBaseElapsedMsRef.current = null;
        setSelectedSnapshotTimeMs(null);
      }
      setSelectedOffsetState(value);
      if (previous >= 0 && value < 0) {
        setAudio(latestAudioRef.current);
      }
    },
    [getElapsedMs, setAudio]
  );

  const selectSnapshot = useCallback(
    (offsetSec, cursor = null) => {
      setSelectedOffset(offsetSec, cursor);
    },
    [setSelectedOffset]
  );

  const clearSnapshot = useCallback(() => {
    setSelectedOffset(-1);
  }, [setSelectedOffset]);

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
    selectSnapshot,
    clearSnapshot,
    requestedTimestampMs,
    selectedSnapshotTimeMs,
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
