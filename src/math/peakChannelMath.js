import { getPeakMeterChannelLabels } from "./peakMeterChannelLabels.js";

/**
 * Channel view-model for Peak-family Level Meter modes.
 * Uses `field` when available; otherwise falls back to stereo sample L/R for Peak.
 *
 * @param {any} displayAudio
 * @param {import("./peakMeterChannelLabels.js").PeakMeterChannelLabelsContext} [labelCtx]
 * @returns {{ label: string, valueDb: number }[]}
 */
export function getPeakChannels(displayAudio, labelCtx, field = "peakDb") {
  const channelDb = Array.isArray(displayAudio?.[field]) ? displayAudio[field] : null;
  if (channelDb && channelDb.length > 0) {
    const labels = getPeakMeterChannelLabels(channelDb.length, labelCtx || {});
    return channelDb.map((v, i) => ({
      label: labels[i] ?? `Ch ${i + 1}`,
      valueDb: Number.isFinite(v) ? v : -Infinity,
    }));
  }

  if (field !== "peakDb") return [];

  const l = Number.isFinite(displayAudio?.sampleL) ? displayAudio.sampleL : -Infinity;
  const r = Number.isFinite(displayAudio?.sampleR) ? displayAudio.sampleR : -Infinity;
  const labels = getPeakMeterChannelLabels(2, labelCtx || {});
  return [
    { label: labels[0] ?? "Ch 1", valueDb: l },
    { label: labels[1] ?? "Ch 2", valueDb: r },
  ];
}

function linearPeakToDb(v) {
  return Number.isFinite(v) && v > 0 ? 20 * Math.log10(v) : -Infinity;
}

export function peakDbFromWaveformExtents(minValues, maxValues) {
  const n = Math.max(minValues?.length ?? 0, maxValues?.length ?? 0);
  if (n === 0) return [];
  const out = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const lo = Number.isFinite(minValues?.[i]) ? Math.abs(minValues[i]) : 0;
    const hi = Number.isFinite(maxValues?.[i]) ? Math.abs(maxValues[i]) : 0;
    out[i] = linearPeakToDb(Math.max(lo, hi));
  }
  return out;
}
