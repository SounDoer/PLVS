/**
 * The Waveform panel's envelope for the hardware display (device protocol, PanelRows), built with
 * the panel's own time-column query.
 *
 * The desktop decimates the visible history to one min/max bucket per pixel column, with bucket
 * boundaries anchored to absolute history positions, so bucket `k` always covers the same rows and
 * scrolling moves the envelope instead of re-bucketing it. The display draws the same buckets: each
 * PanelRows row is one bucket, its sequence number the bucket's absolute index, and the display
 * puts bucket `k` in plot column `k mod width`.
 *
 * Rows hold, per channel, the bucket's min and max as signed bytes (±127 is the lane boundary). The newest
 * bucket is usually still filling, so it is sent again with each new history row until a later
 * bucket starts. A new epoch (connect, generation, Config, window, channel count or plot width)
 * backfills the window, newest first and marked `backfill`, which the link sends last.
 *
 * With Frequency Color or Centroid on, each channel adds its bucket's RGB565 colour and centroid
 * height, from the panel's own functions. Those come from the 40 ms visual history, whose rows
 * arrive apart from the meter history's, so the newest buckets are sent again for a few rows.
 */
import { nextPanelRowEpoch } from "./rowEpoch.js";
import { HIST_SAMPLE_SEC, VISUAL_HIST_SAMPLE_SEC } from "../../hooks/useLoudnessHistory.js";
import { rowAt } from "../../lib/historyRow.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../../lib/panelControls.js";
import {
  centroidYFraction,
  parseCssRgb,
  sliceSpectralWaveformMetrics,
  waveformFrequencyRgbInto,
  waveformFrequencyScale,
} from "../../math/spectralWaveformMath.js";
import {
  sliceWaveformBlockViewport,
  sliceWaveformViewport,
  waveformBlockViewport,
} from "../../math/waveformMath.js";
import { DEFAULT_DISPLAY } from "../protocol/capabilities.js";
import { deviceHistoryWindow } from "./historyWindow.js";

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
    ...(controls.waveformAmplitudeRangeDbfs && {
      amplitudeLabel: String(controls.waveformAmplitudeRangeDbfs),
    }),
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
    epochs() {
      return Array.from(streams.values(), (stream) => stream.epoch);
    },
    /** Forgets panels no longer shown, whose buckets the display drops. */
    keep(panelIds) {
      const shown = new Set(panelIds);
      for (const id of streams.keys()) if (!shown.has(id)) streams.delete(id);
    },
    get(panelId, identity, waveformBlocks, bucketMs) {
      const previous = streams.get(panelId);
      if (previous?.identity === identity && previous.waveformBlocks === waveformBlocks) {
        return previous;
      }
      const fresh = {
        identity,
        waveformBlocks,
        originMs: waveformBlocks ? Math.floor(waveformBlocks.firstMs / bucketMs) * bucketMs : 0,
        epoch: nextPanelRowEpoch(),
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
 *   waveformBlocks?: import("../../lib/WaveformBlockHistory.js").WaveformBlockHistory | null,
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
  waveformBlocks = null,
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
  const total = waveformBlocks?.length ?? history?.length ?? 0;
  // As the panel: at least two lanes unless the source has exactly one channel.
  const channels = Math.min(
    maxChannels,
    channelCount >= 2 ? channelCount : Math.max(1, channelCount || 2)
  );
  if (total === 0) {
    // A silent sender leaves the previous epoch on the receiver, even after Clear.
    const empty = streams.get(panel, `empty|${generation}|${channels}|${layoutKey}`, null, 1);
    if (empty.rows === 0) return [];
    empty.rows = 0;
    return [
      {
        type: "panelRows",
        generation,
        panel,
        epoch: empty.epoch,
        seqs: [],
        times: [],
        rowBytes: 2 * channels,
        rows: [],
        palette: null,
        backfill: false,
      },
    ];
  }
  const columns = Number.isFinite(timeExtent)
    ? Math.max(1, Math.round(timeExtent))
    : DEFAULT_COLUMNS;
  // Scrolled back, the buckets are the window that many rows before the newest, as the desktop's.
  const { visibleSamples, offsetSamples, mediaRange } = deviceHistoryWindow(
    panelControls,
    timeViewport
  );
  const amplitudeScale = 10 ** (-controls.waveformAmplitudeRangeDbfs / 20);
  const identity = [
    controls.waveformAmplitudeRangeDbfs,
    layoutKey,
    generation,
    visibleSamples,
    offsetSamples,
    columns,
    channels,
    spectral,
  ].join("|");
  const sampleMs = HIST_SAMPLE_SEC * 1000;
  const bucketMs = (visibleSamples * sampleMs) / columns;
  // The requested offset can exceed the PCM retained so far (a new Live measurement filling). As
  // the desktop (`usePanelHistoryData`), bound it by the retained span so the view keeps reaching
  // captured audio; the identity keeps the requested offset so the stream is not rebuilt per row.
  const retainedSamples = waveformBlocks?.length
    ? Math.ceil((waveformBlocks.latestMs - waveformBlocks.firstMs) / sampleMs)
    : 0;
  const blockOffsetSamples = Math.max(0, Math.min(offsetSamples, retainedSamples - visibleSamples));
  const timeRange = waveformBlockViewport(
    waveformBlocks,
    visibleSamples,
    blockOffsetSamples,
    sampleMs
  );
  const stream = streams.get(panel, identity, waveformBlocks, bucketMs);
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
  const newest = waveformBlocks?.latestMs ?? Number(rowAt(history, total - 1)?.timestampMs);
  if (!recolor && stream.rows === total && stream.newest === newest) return [];
  stream.rows = total;
  stream.newest = newest;

  const settle = spectral
    ? Math.min(
        SPECTRAL_SETTLE_BUCKETS,
        Math.ceil(
          (SPECTRAL_SETTLE_ROWS * (timeRange ? VISUAL_HIST_SAMPLE_SEC * 1000 : sampleMs)) / bucketMs
        )
      )
    : 0;
  const fresh = stream.openBucket < 0;
  // On an established stream, query only the last open column and columns added since. The
  // full view is needed for the initial backfill and when the theme changes.
  const fromBucket = fresh || recolor ? 0 : Math.max(0, stream.openBucket - settle);
  const {
    mins,
    maxes,
    bucketCount,
    fracPhase,
    firstBucket,
    lastBucket,
    kStart,
    gaps,
    timestampAtBucket,
  } = timeRange
    ? sliceWaveformBlockViewport(
        waveformBlocks,
        timeRange,
        channels,
        columns,
        stream.originMs,
        fromBucket
      )
    : sliceWaveformViewport(
        history,
        null,
        visibleSamples,
        offsetSamples,
        channels,
        columns,
        mediaRange
      );
  if (firstBucket < 0) return [];
  const overlay = spectral
    ? spectralBytes({
        controls,
        themeColors,
        metrics: sliceSpectralWaveformMetrics(
          visualHistory,
          timeRange?.startMs ?? Number(rowAt(history, 0)?.timestampMs),
          timeRange?.endMs ?? newest,
          bucketCount,
          channels,
          timestampAtBucket
            ? { timestampAtBucket }
            : {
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
        rows.push(
          signedByte(mins[ch][j] * amplitudeScale),
          signedByte(maxes[ch][j] * amplitudeScale)
        );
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

  const from = fresh ? lastBucket : Math.max(firstBucket, stream.openBucket - kStart - settle);
  stream.openBucket = kStart + lastBucket;
  const live = [];
  for (let j = from; j <= lastBucket; j++) {
    if (!gaps?.[j]) live.push(j);
  }
  const messages = live.length ? [message(live, false)] : [];
  if ((fresh || recolor) && from > firstBucket) {
    const past = [];
    for (let j = from - 1; j >= firstBucket; j--) {
      if (!gaps?.[j]) past.push(j);
    }
    if (past.length) messages.push(message(past, true));
  }
  return messages;
}
