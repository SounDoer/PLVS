import { useEffect, useMemo, useReducer } from "react";
import { effectiveWorkspaceState } from "../analysis/effectiveChannels.js";
import { deriveAnalysisRequests } from "../analysis/analysisRequests.js";
import { createFileViewInstruments, fileSubscriptions } from "./fileViewInstruments.js";

// A Preset resolves against the recording's channels. Followers use the
// Desktop publication, including its catch-up notification at EOF.
export function useFileViewInstruments(file, display, topology) {
  const requested = display?.followDesktop ? null : display?.requestedWorkspace;
  const channelCount = file?.channelCount;
  const { spectrumChannelOptions, peakLabelContext } = topology;
  const view = useMemo(() => {
    if (!file?.intake || !requested) return null;
    const workspace = effectiveWorkspaceState(requested, {
      channelCount,
      spectrumChannelOptions,
      peakLabelContext,
    });
    return { workspace, derived: deriveAnalysisRequests(workspace, { channelCount }) };
  }, [file?.intake, requested, channelCount, spectrumChannelOptions, peakLabelContext]);
  const own = useFileInstruments(file, view);
  return own ?? file?.instruments;
}

export function useFileInstruments(file, view) {
  const intake = file?.intake;
  // Only scalar subscription fields affect recovery. Scrubbing, layout edits
  // and new frame objects must not restart a long replay.
  const signature = useMemo(
    () => (intake && view ? JSON.stringify(fileSubscriptions(view)) : null),
    [intake, view]
  );
  const owner = useMemo(
    () => (signature ? createFileViewInstruments(intake, JSON.parse(signature)) : null),
    [intake, signature]
  );
  const [version, refresh] = useReducer((n) => n + 1, 0);
  const audio = file?.displayAudio;
  const frozen = file?.selectedOffset >= 0;
  useEffect(() => {
    if (!owner || frozen || !owner.pending()) return;
    let timer;
    function step() {
      const end = performance.now() + 4;
      if (!owner.advance(() => performance.now() >= end)) timer = setTimeout(step, 0);
      else refresh();
    }
    step();
    return () => clearTimeout(timer);
  }, [owner, audio, frozen]);
  // Publish a new read handle so memoized panels also observe catch-up at EOF.
  return useMemo(
    () => (owner ? { ...owner, version, livePanelPeaks: { ...owner.livePanelPeaks } } : null),
    [owner, version]
  );
}
