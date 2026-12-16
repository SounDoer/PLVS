import {
  centroidYFraction,
  parseCssRgb,
  waveformFrequencyRgbInto,
} from "../../math/spectralWaveformMath.js";
import { waveformColorScale } from "./waveformColorScale.js";

// One RGBA32F texel per time bucket. Coordinates run from top to bottom
// before orientation. RGB24 fits exactly in Float32, leaving -1 for gaps.
// The caller owns the reusable buffer and supplies an offset in floats.
export function writeWaveformColumns(target, offset, lane) {
  const {
    amplitudeScale = 1,
    bucketCount,
    firstBucket,
    lastBucket,
    mins,
    maxes,
    gaps,
    frequencyColor,
    selected,
    themeColors,
  } = lane;
  const scale = frequencyColor ? waveformColorScale(lane) : null;
  const rgb = scale ? [0, 0, 0] : parseCssRgb(selected ? themeColors.snapshot : themeColors.trace);
  for (let j = 0; j < bucketCount; j++) {
    const i = offset + 4 * j;
    if (firstBucket < 0 || j < firstBucket || j > lastBucket || gaps?.[j]) {
      target[i + 3] = -1;
      continue;
    }
    // Frequency Color fills to zero. Classic preserves a one-sided signal.
    target[i] = (1 - amplitudeScale * (scale ? Math.max(0, maxes[j]) : maxes[j])) / 2;
    target[i + 1] = (1 - amplitudeScale * (scale ? Math.min(0, mins[j]) : mins[j])) / 2;
    target[i + 2] = lane.centroid ? (centroidYFraction(lane.spectralCentroidHz?.[j]) ?? -1) : -1;
    if (scale)
      waveformFrequencyRgbInto(scale, lane.dominantFrequencyHz?.[j], lane.tonality?.[j], rgb);
    target[i + 3] = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
  }
}
