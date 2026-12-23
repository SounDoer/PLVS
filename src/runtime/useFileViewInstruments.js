import { useEffect, useMemo, useReducer } from "react";
import { effectiveWorkspaceState } from "../analysis/effectiveChannels.js";
import { createFileViewInstruments } from "./fileViewInstruments.js";

// Only independent File results need their own instruments. Snapshot always
// uses the existing position resolvers. Keep the cursor over a round trip.
export function useFileViewInstruments(file, display, topology) {
  const intake = file?.intake;
  const workspace = display?.followDesktop ? null : display?.requestedWorkspace;
  const channelCount = file?.channelCount;
  const { spectrumChannelOptions, peakLabelContext } = topology;
  const owner = useMemo(() => {
    if (!intake || !workspace) return null;
    const effective = effectiveWorkspaceState(workspace, {
      channelCount,
      spectrumChannelOptions,
      peakLabelContext,
    });
    return createFileViewInstruments(intake, effective, channelCount);
  }, [intake, workspace, channelCount, spectrumChannelOptions, peakLabelContext]);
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
  const instruments = useMemo(
    () => (owner ? { ...owner, version, livePanelPeaks: { ...owner.livePanelPeaks } } : intake),
    [owner, intake, version]
  );
  return { instruments, version };
}
