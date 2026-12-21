import { freezeSnapshot } from "./freezeSnapshot.js";
import { restoreSnapshot } from "./restoreSnapshot.js";
import { resolveSnapshot } from "./snapshotResolve.js";
import { frozenPlaybackMax } from "./levelMeterPlaybackMax.js";
import { HIST_SAMPLE_SEC, VISUAL_HIST_SAMPLE_SEC } from "./historyCadence.js";
import { loadVisualChunks, visualDemand, visualViews } from "./archivedVisuals.js";
import {
  prepareHistoryPage,
  resolveSpectrumPage,
  selectHistoryPage,
} from "../hooks/spectrumPage.js";
import {
  attachSnapshotColumns,
  bindSnapshot,
  createSnapshotTables,
  matchVisualTime,
  releaseSnapshot,
  snapshotMeter,
  snapshotPlayback,
  snapshotVisuals,
} from "./snapshotView.js";

function lookup(source, position) {
  return resolveSnapshot({
    selectedOffset: Math.max(0, position.endMs - position.targetMs) / 1000,
    sampleSec: HIST_SAMPLE_SEC,
    requestedTimestampMs: position.targetMs,
    histSourceList: source.loudness,
    audioList: source.audio,
    corrList: source.corr,
    channelMetadataList: source.channelMetadata,
    waveformBlocks: source.waveformBlocks,
    liveAudio: source.liveAudioFallback,
  });
}

// Follow the Workbench cursor without owning it. Seeks reuse the frozen
// prefix, while only the most recent position can publish a loaded page.
export function createSnapshotReader(intake, connection, changed, failed) {
  let cut = null;
  let selected = null;
  let view = null;

  function release() {
    if (!cut) return;
    cut.abort.abort();
    if (cut.source) releaseSnapshot(cut.source);
    cut = null;
    selected = null;
    view = null;
  }

  async function load(current) {
    const { signal } = current.abort;
    const { token } = current;
    try {
      if (!current.source) {
        const restored = await restoreSnapshot(
          selected,
          current.keys,
          connection.readGap,
          signal,
          intake.createReviewIndex()
        );
        if (!restored || signal.aborted) return;
        const source = bindSnapshot(freezeSnapshot(restored.intake, {}), token);
        current.source = source;
        source.details?.columns.subscribe(changed);
        attachSnapshotColumns(source);
        current.playback = frozenPlaybackMax(
          source.playback ?? source.loudness,
          source.playback ?? source.audio
        );
      }
      const { source } = current;
      while (!signal.aborted) {
        const target = selected;
        const { visualTimestampMs, targetTimestampMs: through } = lookup(source, target.position);
        const time = matchVisualTime(source, visualTimestampMs);
        const wanted = visualDemand(source, time, through);
        const chunks = await loadVisualChunks(
          token,
          wanted,
          current.chunks,
          signal,
          connection.readRange
        );
        if (signal.aborted) return;
        if (target !== selected) continue;
        current.chunks = chunks;
        const visuals = snapshotVisuals(
          source,
          time,
          through,
          source.visualWaveform?.length ? 0 : VISUAL_HIST_SAMPLE_SEC * 1000,
          current.tables,
          visualViews(wanted, true, { chunks })
        );
        if (connection.readSpectrum && current.keys.length && Number.isSafeInteger(time)) {
          const firstByKey = {};
          for (const key of current.keys) {
            const rows = source.spectrumByKey[key];
            if (rows?.length) firstByKey[key] = rows.timestampAt(0);
          }
          const page = await connection.readSpectrum(token, {
            time,
            keys: current.keys,
            firstByKey,
          });
          if (signal.aborted) return;
          if (target !== selected) continue;
          const samples = selectHistoryPage(
            prepareHistoryPage(page.pages, source.spectrumByKey),
            time,
            through
          );
          if (!samples) throw new Error("Snapshot page missed the cursor");
          const bands = page.bandCentersHz?.map((fCenter) => ({
            fLow: fCenter,
            fHigh: fCenter,
            fCenter,
          }));
          const context = {
            source,
            time,
            samples,
            page: { bands },
            failed: false,
            resolve: visuals.resolveSpectrumSnapshotForKey,
          };
          visuals.resolveSpectrumSnapshotForKey = (key, options) =>
            resolveSpectrumPage(context, key, options);
        }
        view = visuals;
        changed();
        return;
      }
    } catch (error) {
      if (!signal.aborted) {
        current.error = error;
        failed(error);
        changed();
      }
    } finally {
      current.loading = false;
    }
  }

  function select(state) {
    const token = state?.position?.token;
    const keys = Array.from(intake.spectrumKeys() ?? []);
    if (
      cut &&
      (token !== cut.token ||
        cut.generation !== state.stamp.generation ||
        keys.length !== cut.keys.length ||
        keys.some((key, i) => key !== cut.keys[i]))
    )
      release();
    if (token == null || (cut && selected === state && !cut.error)) return;
    selected = state;
    view = null;
    cut ??= {
      token,
      generation: state.stamp.generation,
      keys,
      abort: new AbortController(),
      tables: createSnapshotTables(),
      chunks: new Map(),
    };
    if (cut.loading) return;
    cut.loading = true;
    cut.error = null;
    void load(cut);
  }

  function read() {
    if (!cut) return null;
    const { position } = selected;
    if (!view) return { position, readState: cut.error ? "failed" : "pending", displayAudio: null };
    // Lazy meter columns can advance independently of the selected visual page.
    const { source, playback } = cut;
    const resolved = lookup(source, position);
    const { displayAudio, meterCovered } = snapshotMeter(source, resolved, HIST_SAMPLE_SEC);
    return {
      ...resolved,
      ...view,
      position,
      source,
      displayAudio,
      snapshotPlaybackMax: snapshotPlayback(
        playback,
        null,
        source.playback,
        meterCovered,
        source.loudness,
        resolved,
        displayAudio
      ),
    };
  }
  return { select, read, release };
}
