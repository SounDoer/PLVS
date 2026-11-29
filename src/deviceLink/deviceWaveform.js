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
 */
import { rowAt } from "../lib/historyRow.js";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../lib/panelControls.js";
import { sliceWaveformSubHistory } from "../math/waveformMath.js";
import { deviceHistoryWindow } from "./deviceHistoryWindow.js";

/** The display's plot is its frame less the channel labels and margins (firmware `waveform.cpp`). */
const PLOT_INSET_X = 40 + 12;
/** Columns assumed when the panel's frame width is unknown. */
const DEFAULT_COLUMNS = 600;
/** Lanes the display draws at most. */
export const WAVEFORM_MAX_CHANNELS = 8;

/**
 * A Waveform panel's controls for the display.
 * @param {object} panelControls
 * @param {Record<string, any> | null} timeViewport `resolveAxisViewport(state, id, "time")`
 * @param {(css: string) => number} resolveColor
 * @param {boolean} snapshot
 */
export function waveformDeviceControls(
  panelControls,
  timeViewport,
  resolveColor,
  snapshot = false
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
    },
  };
}

/** Each Waveform panel's stream: its epoch and the oldest bucket that may still change. */
export function createWaveformStreams() {
  const streams = new Map();
  let nextEpoch = 1;
  return {
    get(panelId, identity) {
      const previous = streams.get(panelId);
      if (previous && previous.identity === identity) return previous;
      const fresh = { identity, epoch: nextEpoch++, openBucket: -1, rows: -1, newest: NaN };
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
 *   layoutRevision?: number,
 *   frameWidth?: number,
 * }} input
 */
export function buildDeviceWaveformRows({
  generation,
  panel,
  panelControls,
  timeViewport = null,
  history,
  channelCount,
  streams,
  layoutRevision = 0,
  frameWidth = undefined,
}) {
  const total = history?.length ?? 0;
  if (total === 0) return [];
  // As the panel: at least two lanes unless the source has exactly one channel.
  const channels = Math.min(
    WAVEFORM_MAX_CHANNELS,
    channelCount >= 2 ? channelCount : Math.max(1, channelCount || 2)
  );
  const columns = Number.isFinite(frameWidth)
    ? Math.max(1, Math.round(frameWidth - PLOT_INSET_X))
    : DEFAULT_COLUMNS;
  // Scrolled back, the buckets are the window that many rows before the newest, as the desktop's.
  const { visibleSamples, offsetSamples } = deviceHistoryWindow(panelControls, timeViewport);
  const identity = [
    layoutRevision,
    generation,
    visibleSamples,
    offsetSamples,
    columns,
    channels,
  ].join("|");
  const stream = streams.get(panel, identity);

  // Only a new history row changes the buckets.
  const newest = Number(rowAt(history, total - 1)?.timestampMs);
  if (stream.rows === total && stream.newest === newest) return [];
  stream.rows = total;
  stream.newest = newest;

  const { mins, maxes, firstBucket, lastBucket, kStart } = sliceWaveformSubHistory(
    history,
    visibleSamples,
    offsetSamples,
    channels,
    columns
  );
  if (firstBucket < 0) return [];

  const message = (/** @type {number[]} */ buckets, backfill) => {
    const rows = [];
    for (const j of buckets) {
      for (let ch = 0; ch < channels; ch++)
        rows.push(signedByte(mins[ch][j]), signedByte(maxes[ch][j]));
    }
    return {
      type: "panelRows",
      generation,
      panel,
      epoch: stream.epoch,
      seqs: buckets.map((j) => kStart + j),
      times: [],
      rowBytes: 2 * channels,
      // Signed bytes travel as their two's-complement byte.
      rows: rows.map((v) => v & 0xff),
      palette: null,
      backfill,
    };
  };

  const fresh = stream.openBucket < 0;
  // The newest bucket the display has may have grown since; send it again with the new ones.
  const from = fresh ? lastBucket : Math.max(firstBucket, stream.openBucket - kStart);
  stream.openBucket = kStart + lastBucket;
  const live = [];
  for (let j = from; j <= lastBucket; j++) live.push(j);
  const messages = [message(live, false)];
  if (fresh && lastBucket > firstBucket) {
    const past = [];
    for (let j = lastBucket - 1; j >= firstBucket; j--) past.push(j);
    messages.push(message(past, true));
  }
  return messages;
}
