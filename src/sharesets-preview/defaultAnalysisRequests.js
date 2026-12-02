import { deriveAnalysisRequests } from "../analysis/analysisRequests.js";
import { DEFAULT_WORKSPACE_STATE } from "../workspace/constants.js";

export function buildDefaultSharesetsPreviewAnalysisRequests(channelCount = 2) {
  const derived = deriveAnalysisRequests(DEFAULT_WORKSPACE_STATE, { channelCount });
  return {
    spectrum: derived.spectrumRequests.map(({ panelIds: _panelIds, ...request }) => request),
    vectorscope: derived.vectorscopeRequests.map(({ key, pair }) => ({
      key,
      x: pair.x,
      y: pair.y,
    })),
    stereoMap: derived.stereoMapRequests.map(({ panelIds: _panelIds, ...request }) => request),
    spatialFrequency: derived.spatialFrequency === true,
    spectralWaveform: derived.spectralWaveform,
  };
}
