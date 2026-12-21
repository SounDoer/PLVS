import { FrameIntake } from "../lib/FrameIntake.js";
import {
  applyBandGrid,
  CLEARED_AUDIO_STATE,
  reduceMeterAudioFrame,
} from "../lib/tauriFrameApply.js";
import { HIST_SAMPLE_SEC, VISUAL_HIST_SAMPLE_SEC } from "../lib/historyCadence.js";
import { loudnessProfileEvaluate } from "../lib/loudnessProfileEvaluate.js";
import { buildStatsValues } from "../lib/statsCatalog.js";
import { newerSnapshot } from "../lib/snapshotController.js";
import { createSnapshotReader } from "../lib/snapshotReader.js";
import { reconcileLivePanels, resolveDisplayConfig } from "./displayConfig.js";

function clearedAudio() {
  return { ...CLEARED_AUDIO_STATE, samplePeakMaxByChannel: [], truePeakMaxByChannel: [] };
}

function demand(settings, display) {
  return settings.followDesktop ? null : display.requests;
}

// A channel normally transfers ownership. Replay and local adapters can
// fan out the same object, so stamp the grid on reader-owned rows only.
function withGrid(frame, grid) {
  const copy = (rows) =>
    rows && Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, { ...row }]));
  const tick = frame.visualHistTick;
  return applyBandGrid(
    {
      ...frame,
      spectrumResultsByKey: copy(frame.spectrumResultsByKey),
      stereoMapResultsByKey: copy(frame.stereoMapResultsByKey),
      visualHistTick: tick && {
        ...tick,
        spectrumByKey: copy(tick.spectrumByKey),
        stereoMapByKey: copy(tick.stereoMapByKey),
      },
    },
    grid
  );
}

// The caller supplies a transport and a publication scheduler. Neither
// history reads nor painting hold delivery credit. Native stream changes
// and settings replies are serialized, separately for each registration.
export async function openLiveReader({
  attach,
  settings,
  schedule = queueMicrotask,
  clock = () => performance.now(),
  publish,
  failed = console.error,
  signal = undefined,
}) {
  let closed = false;
  let scheduled = false;
  let connection;
  let intake;
  let measurementTimeMs = null;
  let snapshot;
  let cursor;
  let generation;
  let boundary;
  let version;
  let format;
  let grid;
  let display = resolveDisplayConfig(settings, null);
  let requests = demand(settings, display);
  let audio = clearedAudio();
  let lastSequence = 0;
  let lastLoss = 0;
  let scalarCapacity, visualCapacity;
  let observing = true;
  let dirty = false;
  let waiting = [];

  function read() {
    const frozen = snapshot.read();
    const displayAudio = frozen ? frozen.displayAudio : audio;
    const values = displayAudio ? buildStatsValues(displayAudio) : {};
    return {
      readerId: connection.state.readerId,
      version,
      measurementTimeMs,
      boundary,
      display,
      intake,
      displayAudio,
      snapshot: frozen,
      statuses: loudnessProfileEvaluate(display.profileDocument, {
        values,
        integratedReady: Number.isFinite(values.integrated),
      }),
    };
  }

  function changed() {
    if (closed || scheduled || observing) return;
    scheduled = true;
    schedule(() => {
      scheduled = false;
      if (!closed && !observing) {
        try {
          publish(read());
        } catch (error) {
          failed(error);
        }
      }
    });
  }

  function observe(update) {
    if (!closed && newerSnapshot(update, cursor)) {
      cursor = update;
      if (!observing) {
        snapshot.select(settings.historyRetentionSec ? cursor : null);
        changed();
      }
    }
  }

  function acceptBoundary(next) {
    if (boundary && next.resetVersion < boundary.resetVersion) return false;
    if (next.measurementId !== boundary?.measurementId) {
      intake.reset();
      audio = clearedAudio();
      measurementTimeMs = null;
      if (boundary) {
        snapshot.release();
        if (cursor?.position && cursor.stamp.generation === generation)
          cursor = { stamp: cursor.stamp, position: null };
      }
    } else {
      if (next.samplePeakReset > boundary.resetVersion) {
        intake.peakRuntime.resetSamplePeakMax();
        audio = {
          ...audio,
          samplePeakMaxL: -Infinity,
          samplePeakMaxR: -Infinity,
          samplePeakMaxByChannel: [],
        };
      }
      if (next.truePeakReset > boundary.resetVersion) {
        audio = { ...audio, tpMax: -Infinity, samplePeak: -Infinity, truePeakMaxByChannel: [] };
      }
    }
    boundary = next;
    return true;
  }

  function deliver(message) {
    const next = message.liveBoundary;
    if (!next || next.streamId !== boundary.streamId || next.streamId == null) return;
    const { seq, lossSeq } = message;
    if (lossSeq ? lossSeq <= lastLoss : seq <= lastSequence) return;
    if (lossSeq) lastLoss = lossSeq;
    else lastSequence = seq;
    // A silent reset may have been observed before pre-reset messages
    // already queued for this reader. Drain them without restoring old data.
    const obsolete =
      lastSequence + lastLoss <= boundary.afterMessages ||
      next.resetVersion < boundary.resetVersion;
    if (lossSeq || obsolete || message.ackRequested || seq % 6 === 0)
      void connection.ack(next.streamId, seq ?? 0, lossSeq).catch(failed);
    if (obsolete || !acceptBoundary(next)) return;
    if (lossSeq) return changed();
    if (message.readerVersion !== version) return;
    if (message.historyGeneration < generation) return;
    generation = message.historyGeneration ?? generation;
    if (grid.centers == null && !message.bandGridCentersHz?.length && format) {
      grid.id = message.bandGridId;
      grid.centers = format.centers;
    }
    const frame = withGrid(message, grid);
    intake.pushFrame(frame, scalarCapacity, format?.sampleRate ?? 48000, false, visualCapacity);
    audio = reduceMeterAudioFrame(audio, frame);
    // A delivery skip must not reduce the Workbench maximum.
    const peaks = frame.samplePeakMaxByChannel;
    if (peaks?.length) {
      audio.samplePeakMaxL = peaks[0] ?? -Infinity;
      audio.samplePeakMaxR = peaks[1] ?? -Infinity;
    }
    measurementTimeMs = frame.timestampMs + (frame.historyOffsetMs ?? 0);
    if (!scalarCapacity || !cursor?.position) changed();
  }

  async function configure(next, input, streamId) {
    const resolved = resolveDisplayConfig(next, input);
    const replacement = demand(next, resolved);
    if (JSON.stringify(requests) !== JSON.stringify(replacement)) {
      const accepted = await connection.configure(replacement, version, streamId);
      if (closed) return;
      version = accepted;
      requests = replacement;
    }
    settings = next;
    display = resolved;
    scalarCapacity = Math.round(settings.historyRetentionSec / HIST_SAMPLE_SEC);
    visualCapacity = Math.round(settings.historyRetentionSec / VISUAL_HIST_SAMPLE_SEC);
    intake.resizeLiveHistory(scalarCapacity, visualCapacity);
    intake.setRetainedVisualKeys(display.retained, settings.historyRetentionSec * 1000);
    reconcileLivePanels(intake, display, boundary.measurementId);
  }

  async function install(state) {
    const { history, boundary: next } = state;
    const previous = boundary;
    if (!acceptBoundary(next)) return;
    if (!previous || previous.streamId !== next.streamId) {
      lastSequence = lastLoss = 0;
      grid = { id: 0, centers: null };
      if (next.streamId != null) intake.beginCaptureSession();
    }
    version = state.version;
    format = state.format && { ...state.format, centers: state.bandGridCentersHz };
    await configure(settings, format, next.streamId);
    if (closed) return;
    observe(history.snapshot);
    generation = history.snapshot.stamp.generation;
    if (!scalarCapacity) return;
    const rate = format?.sampleRate ?? 48000;
    if (generation < cursor.stamp.generation) return;
    if (next.streamId != null) {
      intake.joinHistory(
        generation,
        history.processedSequence,
        rate,
        scalarCapacity,
        visualCapacity
      );
    } else if (!previous || previous.streamId != null) {
      const stoppedGeneration = generation;
      const tail =
        intake.historyGeneration == null
          ? intake.restoreStoppedHistory(generation, rate, scalarCapacity, visualCapacity)
          : intake.finishHistory();
      void tail.then(() => {
        if (closed || boundary !== next || stoppedGeneration !== intake.historyGeneration) return;
        const rows = intake.getAudioSnap();
        if (rows.length && measurementTimeMs == null) {
          const last = rows.length - 1;
          audio = { ...audio, ...rows.rowAt(last) };
          measurementTimeMs = rows.timestampAt(last);
        }
        changed();
      });
    }
  }

  // Withhold credit during transitions. Only the native bounded window
  // can be in flight. A coalesced wakeup always causes another inspection.
  async function settle() {
    try {
      while (!closed && dirty) {
        dirty = false;
        const state = await connection.inspect();
        if (!closed) await install(state);
      }
    } finally {
      observing = false;
      if (!closed) {
        snapshot.select(scalarCapacity ? cursor : null);
        const batch = waiting;
        waiting = [];
        for (const message of batch) deliver(message);
        changed();
      }
    }
  }

  function receive(message) {
    if (closed || !message) return;
    if (message.readerStateChanged) {
      dirty = true;
      if (!observing) {
        observing = true;
        void settle().catch(failed);
      }
    } else if (observing) waiting.push(message);
    else deliver(message);
  }

  function cancel() {
    void detach().catch(failed);
  }

  async function detach() {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", cancel);
    waiting = [];
    snapshot?.release();
    intake?.reset();
    return connection?.detach();
  }

  try {
    signal?.throwIfAborted();
    connection = await attach(requests, receive, observe);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, { once: true });
    intake = new FrameIntake({
      live: true,
      clock,
      onRecovered: () => {
        if (!cursor?.position) changed();
      },
      readGap: connection.readGap,
      readMeters: connection.readMeters,
      readColumns: connection.readColumns,
      readWaveform: connection.readWaveform,
    });
    snapshot = createSnapshotReader(intake, connection, changed, failed);
    await install(connection.state);
    await settle();
    signal?.throwIfAborted();
  } catch (error) {
    await detach();
    throw error;
  }

  return {
    read,
    detach,
    async configure(next) {
      if (closed || observing) throw new Error("Live reader unavailable");
      observing = true;
      try {
        await configure(next, format, boundary.streamId);
      } finally {
        await settle();
      }
    },
    clearHold(panelId, key, mode) {
      if (closed) return;
      intake.liveSpectrumHolds.read(panelId, key, mode)?.clear();
      intake.livePanelPeaks.clear(panelId, key);
      intake.peakRuntime.clearHold(panelId);
      changed();
    },
  };
}
