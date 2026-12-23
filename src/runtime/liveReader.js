import { captureDisplayHolds, restoreDisplayHolds } from "./displayHoldMemory.js";
import { createLiveDelivery } from "../lib/liveDelivery.js";
import { advanceResumeBands, displayWithResumeBands, resumeBands } from "../lib/liveResumeBands.js";
import { FrameIntake } from "../lib/FrameIntake.js";
import {
  applyBandGrid,
  CLEARED_AUDIO_STATE,
  reduceLiveAudioFrame,
} from "../lib/tauriFrameApply.js";
import { HIST_SAMPLE_SEC, VISUAL_HIST_SAMPLE_SEC } from "../lib/historyCadence.js";
import { loudnessProfileEvaluate } from "../lib/loudnessProfileEvaluate.js";
import { buildStatsValues } from "../lib/statsCatalog.js";
import { getPeakMeterChannelLabels } from "../math/peakMeterChannelLabels.js";
import { formatVectorscopePairLabel } from "../math/vectorscopePairMath.js";
import { newerSnapshot } from "../lib/snapshotController.js";
import { createSnapshotReader } from "../lib/snapshotReader.js";
import { reconcileLivePanels, resolveDisplayConfig } from "./displayConfig.js";

function clearedAudio() {
  return {
    ...CLEARED_AUDIO_STATE,
    samplePeakMaxByChannel: [],
    truePeakMaxByChannel: [],
    spectrumResultsByKey: {},
    stereoMapResultsByKey: {},
    vectorscopeResultsByKey: {},
  };
}

function demand(settings, display) {
  return settings.followDesktop ? null : display.requests;
}

function keyedCurves({ spectrumResultsByKey, stereoMapResultsByKey, vectorscopeResultsByKey }) {
  return { spectrumResultsByKey, stereoMapResultsByKey, vectorscopeResultsByKey };
}

function addCurves(audio, curves) {
  const added = keyedCurves(curves);
  for (const name of Object.keys(added)) added[name] = { ...audio[name], ...added[name] };
  return { ...audio, ...added };
}

// A Preset can change while stopped. Keep the original observation available
// for the next selection, but expose only curves measured for this view's keys.
function stoppedAudio(audio, derived) {
  const matching = (rows, keys) =>
    Object.fromEntries(keys.filter(({ key }) => rows?.[key]).map(({ key }) => [key, rows[key]]));
  return {
    ...audio,
    spectrumResultsByKey: matching(audio.spectrumResultsByKey, derived.spectrumRequests),
    stereoMapResultsByKey: matching(audio.stereoMapResultsByKey, derived.stereoMapRequests),
    vectorscopeResultsByKey: matching(audio.vectorscopeResultsByKey, derived.vectorscopeRequests),
  };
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
  desktopInstruments = null,
  holdMemory = null,
  readStopped = () => null,
  schedule = queueMicrotask,
  clock = () => performance.now(),
  publish,
  failed = console.error,
  signal = undefined,
}) {
  const reservation = holdMemory?.reserve();
  let closed = false;
  let scheduled = false;
  let connection;
  let intake;
  let measurementTimeMs = null;
  let snapshot;
  let cursor;
  let generation;
  let historyPending = false;
  let stoppedGeneration = null;
  let pendingBands = null;
  let liveSequence = 0;
  let boundary;
  let version;
  let format;
  let grid;
  let channelLabels;
  let display = resolveDisplayConfig(settings, null);
  let requests = demand(settings, display);
  let audio = clearedAudio();
  let scalarCapacity, visualCapacity;
  const delivery = createLiveDelivery({
    stream: () => boundary.streamId,
    install,
    deliver,
    ready() {
      snapshot.select(scalarCapacity && !historyPending ? cursor : null);
      changed();
    },
    failed,
  });

  // A local follower reads the Workbench's existing instruments, including
  // peaks older than the retained archive. Its own delivery and history stay independent.
  function followsInstruments() {
    return settings.followDesktop && desktopInstruments != null;
  }

  function read() {
    const frozen = snapshot.read();
    const displayAudio = frozen
      ? frozen.displayAudio
      : boundary.streamId == null && !settings.followDesktop
        ? stoppedAudio(audio, display.derived)
        : displayWithResumeBands(audio, pendingBands);
    const values = displayAudio ? buildStatsValues(displayAudio) : {};
    return {
      readerId: connection.state.readerId,
      version,
      measurementTimeMs,
      // Loudness rows belong to the measurement. Avoid publishing a moving
      // archive prefix when a stopped Workbench already has the complete plot.
      stoppedLoudness:
        !frozen &&
        stoppedGeneration != null &&
        desktopInstruments?.historyGeneration === stoppedGeneration
          ? {
              loudness: desktopInstruments.getLoudnessHistory(),
              loudnessDisplayIndex: desktopInstruments.getLoudnessDisplayIndex(),
            }
          : null,
      boundary,
      display,
      intake,
      instruments: followsInstruments() ? desktopInstruments : intake,
      displayAudio,
      snapshot: frozen,
      statuses: loudnessProfileEvaluate(display.profileDocument, {
        values,
        integratedReady: Number.isFinite(values.integrated),
      }),
    };
  }

  function changed() {
    if (closed || scheduled || delivery.observing) return;
    scheduled = true;
    schedule(() => {
      scheduled = false;
      if (!closed && !delivery.observing) {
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
      if (!delivery.observing && !historyPending) {
        snapshot.select(settings.historyRetentionSec ? cursor : null);
        changed();
      }
    }
  }

  function acceptBoundary(next) {
    if (boundary && next.resetVersion < boundary.resetVersion) return false;
    if (next.measurementId !== boundary?.measurementId) {
      pendingBands = null;
      intake.reset();
      audio = clearedAudio();
      measurementTimeMs = null;
      liveSequence = 0;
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
    if (next.streamId != null || next.measurementId !== boundary?.measurementId)
      stoppedGeneration = null;
    boundary = next;
    return true;
  }

  function pairLabel(frame) {
    const tick = frame.loudnessHistTick;
    const pair = !settings.followDesktop && display.derived.vectorscopeRequests[0]?.pair;
    return formatVectorscopePairLabel({
      x: pair ? pair.x : (tick.vectorscopePairX ?? frame.vectorscopePairX),
      y: pair ? pair.y : (tick.vectorscopePairY ?? frame.vectorscopePairY),
      channelLabels,
    });
  }

  function deliver(message, received) {
    const { liveBoundary: next, lossSeq } = message;
    if (received <= boundary.afterMessages || !acceptBoundary(next)) return false;
    if (lossSeq) return changed();
    if (message.readerVersion !== version) return;
    if (message.historyGeneration < generation) return;
    generation = message.historyGeneration ?? generation;
    if (grid.centers == null && !message.bandGridCentersHz?.length && format) {
      grid.id = message.bandGridId;
      grid.centers = format.centers;
    }
    const frame = withGrid(message, grid);
    // A Desktop change can cross a settings update in flight. The meter tick
    // identifies the pair that was actually in effect for this observation.
    if (frame.loudnessHistTick)
      intake.setCurrentChannelMetadata({ vectorscopePairLabel: pairLabel(frame) });
    intake.pushFrame(frame, scalarCapacity, format?.sampleRate ?? 48000, false, visualCapacity);
    audio = reduceLiveAudioFrame(audio, frame);
    if (pendingBands) pendingBands = advanceResumeBands(pendingBands, audio);
    liveSequence = frame.historySequence ?? 0;
    measurementTimeMs = frame.timestampMs + (frame.historyOffsetMs ?? 0);
    if (!scalarCapacity || !cursor?.position) changed();
  }

  // Desktop never holds curves for this view's own keys. Its stopped clock tells a later
  // connection whether Live has run since, which would make these curves out of date.
  function stoppedCurves() {
    const elapsedMs = boundary.streamId == null ? readStopped()?.getElapsedMs() : null;
    if (elapsedMs == null) return null;
    // The last Polar Level outline is a panel envelope, separate from its max Hold.
    return {
      elapsedMs,
      curves: keyedCurves(audio),
      polarLevels: intake.livePanelPeaks.savePolarLevels(),
    };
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
    // No frame will bring Desktop's keys while stopped. Keep this view's own for its return.
    if (next.followDesktop && !settings.followDesktop && streamId == null) {
      const stopped = readStopped();
      if (stopped) audio = addCurves(audio, stopped.displayAudio);
    }
    settings = next;
    display = resolved;
    scalarCapacity = Math.round(settings.historyRetentionSec / HIST_SAMPLE_SEC);
    visualCapacity = Math.round(settings.historyRetentionSec / VISUAL_HIST_SAMPLE_SEC);
    intake.resizeLiveHistory(scalarCapacity, visualCapacity);
    intake.setRetainedVisualKeys(display.retained, settings.historyRetentionSec * 1000);
    const { channelCount, peakLabelContext } = display.topology;
    channelLabels = getPeakMeterChannelLabels(Math.max(2, channelCount), peakLabelContext);
    reconcileLivePanels(intake, followsInstruments() ? null : display, boundary.measurementId);
  }

  async function install(state) {
    const { history, boundary: next } = state;
    const previous = boundary;
    if (!acceptBoundary(next)) return;
    if (!previous || previous.streamId !== next.streamId) {
      pendingBands =
        next.streamId != null &&
        state.resumed &&
        !state.historyPending &&
        previous?.measurementId === next.measurementId
          ? resumeBands(stoppedAudio(audio, display.derived))
          : null;
      grid = { id: 0, centers: null };
      if (next.streamId != null) intake.beginCaptureSession();
    }
    version = state.version;
    format = state.format && { ...state.format, centers: state.bandGridCentersHz };
    await configure(settings, format, next.streamId);
    if (closed) return;
    historyPending = !!state.historyPending;
    let own = null;
    if (!previous && reservation) {
      const saved = reservation.install(() =>
        settings.followDesktop || historyPending
          ? null
          : captureDisplayHolds(intake, boundary, format, stoppedCurves())
      );
      if (!settings.followDesktop && !historyPending)
        own = restoreDisplayHolds(saved, intake, next, format);
    }
    // Stop can land between reader deliveries. Freeze the Workbench's Live
    // readings once, keeping this reader's keyed curves and independent Holds.
    const stopping = previous?.streamId != null && previous.measurementId === next.measurementId;
    let sharedReadings = false;
    if ((!previous || stopping) && !historyPending && next.streamId == null) {
      const stopped = readStopped();
      if (stopped) {
        const seed = stopped.displayAudio;
        const sameHistory =
          desktopInstruments?.historyGeneration === history.snapshot.stamp.generation;
        // Only a new attachment needs a borrowed plot during archive replay.
        // Switching a running reader's history on Stop resets USB panel data.
        if (!previous && scalarCapacity && sameHistory)
          stoppedGeneration = history.snapshot.stamp.generation;
        sharedReadings = (!scalarCapacity || sameHistory) && !!seed.peakDb?.length;
        if (sharedReadings) {
          audio = { ...audio, ...seed, ...(previous ? keyedCurves(audio) : {}) };
          measurementTimeMs = stopped.getElapsedMs();
        } else if (!previous) {
          audio = { ...audio, ...keyedCurves(seed) };
        }
        if (own && own.elapsedMs === stopped.getElapsedMs()) {
          intake.livePanelPeaks.restorePolarLevels(own.polarLevels);
          audio = addCurves({ ...audio, ...own.curves }, seed);
        }
      }
    }
    if (historyPending) return;
    if (stopping && !followsInstruments()) intake.peakRuntime.settleBars(audio.peakDb);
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
        visualCapacity,
        { liveEdge: true }
      );
    } else if (!previous || previous.streamId != null) {
      const stoppedGeneration = generation;
      const tail =
        intake.historyGeneration == null
          ? intake.restoreStoppedHistory(
              generation,
              rate,
              scalarCapacity,
              visualCapacity,
              history.processedSequence
            )
          : intake.finishHistory();
      void tail.then(() => {
        if (closed || boundary !== next || stoppedGeneration !== intake.historyGeneration) return;
        const rows = intake.getAudioSnap();
        const sequence = intake.lastMeterSequence;
        if (rows.length && (measurementTimeMs == null || sequence > liveSequence)) {
          const last = rows.length - 1;
          const time = rows.timestampAt(last);
          if (measurementTimeMs != null && time < measurementTimeMs) return;
          // History can advance the plot and clock beyond the frozen Live frame.
          measurementTimeMs = time;
          if (sharedReadings) return changed();
          const recovered = { ...rows.rowAt(last) };
          if (sequence <= state.samplePeakAfter) {
            delete recovered.samplePeakMaxL;
            delete recovered.samplePeakMaxR;
            delete recovered.samplePeakMaxByChannel;
          }
          if (sequence <= state.truePeakAfter) {
            delete recovered.tpMax;
            delete recovered.samplePeak;
            delete recovered.truePeakMaxByChannel;
          }
          audio = { ...audio, ...recovered, frameElapsedMs: time };
          if (!followsInstruments()) intake.peakRuntime.settleBars(audio.peakDb);
        }
        changed();
      });
    }
  }

  function cancel() {
    void detach().catch(failed);
  }

  async function detach() {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", cancel);
    delivery.close();
    try {
      reservation?.release();
    } catch (error) {
      // A failed optional checkpoint must never strand a native demand lease.
      failed(error);
    }
    snapshot?.release();
    intake?.reset();
    return connection?.detach();
  }

  try {
    signal?.throwIfAborted();
    connection = await attach(requests, delivery.receive, observe);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, { once: true });
    intake = new FrameIntake({
      live: true,
      snapshotPairLabel: pairLabel,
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
    await delivery.start(connection);
    signal?.throwIfAborted();
  } catch (error) {
    await detach();
    throw error;
  }

  return {
    read,
    detach,
    configure(next) {
      return delivery.configure(() => configure(next, format, boundary.streamId));
    },
    clearHold(panelId, key, mode) {
      if (closed || followsInstruments()) return;
      intake.liveSpectrumHolds.read(panelId, key, mode)?.clear();
      intake.livePanelPeaks.clear(panelId, key);
      intake.peakRuntime.clearHold(panelId);
      changed();
    },
  };
}
