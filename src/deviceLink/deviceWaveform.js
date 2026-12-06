/**
 * The Waveform panel's envelope for the hardware display (device protocol, PanelRows), built with
 * the panel's own bucketing (`sliceWaveformSubHistory`).
 *
 * The desktop decimates the visible history to one min/max bucket per pixel column, with bucket
 * boundaries anchored to absolute history positions, so bucket `k` always covers the same rows and
 * scrolling moves the envelope instead of re-bucketing it. The display draws the same buckets: each
 * PanelRows row is one bucket, its sequence number the bucket's absolute index, and the display
 * puts bucket `k` in plot column `k mod width`.
 *
 * Rows hold, per channel, the bucket's min and max as signed bytes (±127 is full scale). The newest
 * bucket is usually still filling, so it is sent again with each new history row until a later
 * bucket starts. A new epoch (connect, generation, Config, window, channel count or plot width)
 * backfills the window, newest first and marked `backfill`, which the link sends last.
 *
 * With Frequency Color or Centroid on, each channel adds its bucket's RGB565 colour and centroid
 * height, from the panel's own functions. Those come from the 40 ms visual history, whose rows
 * arrive apart from the meter history's, so the newest buckets are sent again for a few rows.
 */
import { HIST_SAMPLE_SEC } from "../hooks/useLoudnessHistory.js";
import { rowAt } from "../lib/historyRow.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import {
  centroidYFraction,
  parseCssRgb,
  sliceSpectralWaveformMetrics,
  waveformFrequencyRgbInto,
  waveformFrequencyScale,
} from "../math/spectralWaveformMath.js";
import { sliceWaveformSubHistory } from "../math/waveformMath.js";
import { DEFAULT_DISPLAY } from "./deviceDisplay.js";
import { deviceHistoryWindow } from "./deviceHistoryWindow.js";

/** Columns assumed when the panel's frame width is unknown. */
const DEFAULT_COLUMNS = 600;

/** Meter history rows whose buckets are sent again while their spectral rows may still arrive. */
const SPECTRAL_SETTLE_ROWS = 3;
const SPECTRAL_SETTLE_BUCKETS = 64;

/**
 * A Waveform panel's controls for the display.
 * @param {object} panelControls
 * @param {Record<string, any> | null} timeViewport `resolveAxisViewport(state, id, "time")`
 * @param {(css: string) => number} resolveColor
 * @param {boolean} snapshot
 * @param {string | null} centroidColor The Theme's centroid colour, a canvas role
 */
export function waveformDeviceControls(
  panelControls,
  timeViewport,
  resolveColor,
  snapshot = false,
  centroidColor = null
) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const { windowSec, offsetSec, timeTicks } = deviceHistoryWindow(panelControls, timeViewport);
  return {
    orientation: controls.waveformOrientation,
    windowSec,
    offsetSec,
    timeTicks,
    colors: {
      trace: resolveColor(snapshot ? "var(--ui-waveform-trace-snap)" : "var(--ui-waveform-trace)"),
      centroid: resolveColor(centroidColor ?? "var(--foreground)"),
    },
    frequencyColor: Boolean(controls.waveformFrequencyColor),
    centroid: Boolean(controls.waveformCentroid),
  };
}

// Never repeated, so that a display cannot take a new connection's epoch for one it still shows.
let nextEpoch = Math.floor(Date.now() / 1000) % 0x3fffffff;

/** Each Waveform panel's stream: its epoch and the oldest bucket that may still change. */
export function createWaveformStreams() {
  const streams = new Map();
  return {
    /**
     * Starts a panel's stream again, so its next rows begin a new epoch with a backfill: after
     * the link dropped rows that fell behind.
     */
    restart(panelId) {
      streams.delete(panelId);
    },
    /** Forgets panels no longer shown, whose buckets the display drops. */
    keep(panelIds) {
      const shown = new Set(panelIds);
      for (const id of streams.keys()) if (!shown.has(id)) streams.delete(id);
    },
    get(panelId, identity) {
      const previous = streams.get(panelId);
      if (previous && previous.identity === identity) return previous;
      const fresh = {
        identity,
        epoch: nextEpoch++,
        openBucket: -1,
        rows: -1,
        newest: NaN,
        colors: null,
      };
      streams.set(panelId, fresh);
      return fresh;
    },
  };
}

function signedByte(value) {
  const v = Math.round((Number.isFinite(value) ? value : 0) * 127);
  return v < -127 ? -127 : v > 127 ? 127 : v;
}

/**
 * Per bucket and channel, three bytes: the colour (RGB565, little-endian; 0 with Frequency Color
 * off) and the centroid's height, 1 at the lane's top to 255 at its bottom, 0 for none.
 */
function spectralBytes({ controls, metrics, themeColors }) {
  const scale = waveformFrequencyScale(
    {
      lowMidSplitHz: controls.waveformLowMidSplitHz,
      midHighSplitHz: controls.waveformMidHighSplitHz,
    },
    {
      low: parseCssRgb(themeColors?.frequencyLow),
      mid: parseCssRgb(themeColors?.frequencyMid),
      high: parseCssRgb(themeColors?.frequencyHigh),
      neutral: parseCssRgb(themeColors?.frequencyNeutral),
    }
  );
  const rgb = [0, 0, 0];
  return (/** @type {number} */ ch, /** @type {number} */ j) => {
    let color = 0;
    if (controls.waveformFrequencyColor) {
      waveformFrequencyRgbInto(
        scale,
        metrics.dominantFrequencyHz[ch][j],
        metrics.tonality[ch][j],
        rgb
      );
      color = ((rgb[0] >> 3) << 11) | ((rgb[1] >> 2) << 5) | (rgb[2] >> 3);
    }
    const y = controls.waveformCentroid
      ? centroidYFraction(metrics.spectralCentroidHz[ch][j])
      : null;
    return [color & 0xff, color >> 8, y === null ? 0 : 1 + Math.round(y * 254)];
  };
}

/**
 * The PanelRows messages for one Waveform panel's buckets not sent yet (with the newest, which may
 * still change): a new epoch's backfill marked `backfill`, or the buckets from the newest sent on.
 * @param {{
 *   generation: number,
 *   panel: number,
 *   panelControls: object,
 *   timeViewport?: Record<string, any> | null,
 *   history: any,
 *   channelCount: number,
 *   streams: ReturnType<typeof createWaveformStreams>,
 *   layoutKey?: string | number,
 *   timeExtent?: number,
 *   visualHistory?: any,
 *   themeColors?: Record<string, any> | null,
 *   maxChannels?: number,
 * }} input `maxChannels`: the lanes the display draws at most; `visualHistory` as the panel reads it (visualWaveformHist)
 */
export function buildDeviceWaveformRows({
  generation,
  panel,
  panelControls,
  timeViewport = null,
  history,
  channelCount,
  streams,
  layoutKey = 0,
  timeExtent = undefined,
  visualHistory = null,
  themeColors = null,
  maxChannels = DEFAULT_DISPLAY.moduleChannels.waveform,
}) {
  const controls = normalizePanelControls(panelControls ?? DEFAULT_PANEL_CONTROLS);
  const spectral = Boolean(controls.waveformFrequencyColor || controls.waveformCentroid);
  const total = history?.length ?? 0;
  if (total === 0) return [];
  // As the panel: at least two lanes unless the source has exactly one channel.
  const channels = Math.min(
    maxChannels,
    channelCount >= 2 ? channelCount : Math.max(1, channelCount || 2)
  );
  const columns = Number.isFinite(timeExtent)
    ? Math.max(1, Math.round(timeExtent))
    : DEFAULT_COLUMNS;
  // Scrolled back, the buckets are the window that many rows before the newest, as the desktop's.
  const { visibleSamples, offsetSamples } = deviceHistoryWindow(panelControls, timeViewport);
  const identity = [
    layoutKey,
    generation,
    visibleSamples,
    offsetSamples,
    columns,
    channels,
    spectral,
  ].join("|");
  const stream = streams.get(panel, identity);
  // A bucket carries its colours, so a change of palette (entering a Snapshot, a Theme), splits or
  // overlay sends every bucket again. In the same epoch: they replace the display's one by one, and
  // the waveform changes colour without blanking.
  const colors = spectral
    ? [
        controls.waveformFrequencyColor,
        controls.waveformCentroid,
        controls.waveformLowMidSplitHz,
        controls.waveformMidHighSplitHz,
        ...Object.values(themeColors ?? {}),
      ].join("|")
    : "";
  const recolor = stream.colors !== null && stream.colors !== colors;
  stream.colors = colors;

  // Only a new history row changes the buckets.
  const newest = Number(rowAt(history, total - 1)?.timestampMs);
  if (!recolor && stream.rows === total && stream.newest === newest) return [];
  stream.rows = total;
  stream.newest = newest;

  const { mins, maxes, bucketCount, fracPhase, firstBucket, lastBucket, kStart } =
    sliceWaveformSubHistory(history, visibleSamples, offsetSamples, channels, columns);
  if (firstBucket < 0) return [];
  const overlay = spectral
    ? spectralBytes({
        controls,
        themeColors,
        metrics: sliceSpectralWaveformMetrics(
          visualHistory,
          Number(rowAt(history, 0)?.timestampMs),
          newest,
          bucketCount,
          channels,
          {
            newestVisibleTimestampMs: newest,
            visibleSamples,
            pixelWidth: columns,
            fracPhase,
            waveformRows: history,
            effectiveOffsetSamples: offsetSamples,
            nominalIntervalMs: HIST_SAMPLE_SEC * 1000,
          }
        ),
      })
    : null;

  const message = (/** @type {number[]} */ buckets, backfill) => {
    const rows = [];
    for (const j of buckets) {
      for (let ch = 0; ch < channels; ch++) {
        rows.push(signedByte(mins[ch][j]), signedByte(maxes[ch][j]));
        if (overlay) rows.push(...overlay(ch, j));
      }
    }
    return {
      type: "panelRows",
      generation,
      panel,
      epoch: stream.epoch,
      seqs: buckets.map((j) => kStart + j),
      times: [],
      rowBytes: (overlay ? 5 : 2) * channels,
      // Signed bytes travel as their two's-complement byte.
      rows: rows.map((v) => v & 0xff),
      palette: null,
      backfill,
    };
  };

  const fresh = stream.openBucket < 0;
  // The newest bucket the display has may have grown since; send it again with the new ones.
  const settle = overlay
    ? Math.min(
        SPECTRAL_SETTLE_BUCKETS,
        Math.ceil((SPECTRAL_SETTLE_ROWS * columns) / Math.max(1, visibleSamples))
      )
    : 0;
  const from = fresh ? lastBucket : Math.max(firstBucket, stream.openBucket - kStart - settle);
  stream.openBucket = kStart + lastBucket;
  const live = [];
  for (let j = from; j <= lastBucket; j++) live.push(j);
  const messages = [message(live, false)];
  if ((fresh || recolor) && from > firstBucket) {
    const past = [];
    for (let j = from - 1; j >= firstBucket; j--) past.push(j);
    messages.push(message(past, true));
  }
  return messages;
}
