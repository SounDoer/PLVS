import { parseCssRgb, waveformFrequencyScale } from "../../math/spectralWaveformMath.js";

export function waveformColorScale({ lowMidSplitHz, midHighSplitHz, selected, themeColors }) {
  const spectralPalette = {
    low: parseCssRgb(selected ? themeColors.frequencyLowHistory : themeColors.frequencyLow),
    mid: parseCssRgb(selected ? themeColors.frequencyMidHistory : themeColors.frequencyMid),
    high: parseCssRgb(selected ? themeColors.frequencyHighHistory : themeColors.frequencyHigh),
    neutral: parseCssRgb(
      selected ? themeColors.frequencyNeutralHistory : themeColors.frequencyNeutral
    ),
  };
  return waveformFrequencyScale({ lowMidSplitHz, midHighSplitHz }, spectralPalette);
}
