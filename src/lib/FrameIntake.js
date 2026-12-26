import { getPeakMeterChannelLabels } from "../math/peakMeterChannelLabels.js";
import { formatVectorscopePairLabel } from "../math/vectorscopePairMath.js";
import { LIVE_DISPLAY_ONLY_SEC } from "../math/historyMath.js";
import { MeterDetails } from "./MeterDetails.js";
import { LiveHistoryRecovery, snapshotSelectionAt } from "./LiveHistoryRecovery.js";
import { RollingSnapshot } from "./rollingSnapshot.js";
import { PlaybackHistory } from "./PlaybackHistory.js";
import { createPeakRuntime } from "./peakRuntime.js";
import { clampCorrelation } from "../math/vectorscopeMath.js";
import { createLivePanelPeaks } from "./livePanelPeaks.js";
import { createLiveSpectrumHolds } from "./liveSpectrumHolds.js";
import { peakDbFromWaveformExtents } from "../math/peakChannelMath.js";
import { RingBuffer } from "./RingBuffer.js";
import { WaveformBlockHistory } from "./WaveformBlockHistory.js";
import { SparseHistoryMarkers } from "./SparseHistoryMarkers.js";
import { SpectrumHistorySlab, EMPTY_SPECTRUM_VIEW } from "./SpectrumHistorySlab.js";
import { VectorscopeHistorySlab } from "./VectorscopeHistorySlab.js";
import { StereoMapModeHistorySlab } from "./StereoMapModeHistorySlab.js";
import { LoudnessHistoryIndex } from "../math/loudnessHistoryIndex.js";
import { WaveformHistoryIndex } from "../math/waveformHistoryIndex.js";
import { WaveformVisualHistorySlab } from "./WaveformVisualHistorySlab.js";
import { ScalarHistoryStore } from "./ScalarHistoryStore.js";
import { ChannelMetadataHistory } from "./ChannelMetadataHistory.js";

// Band center arrays are fixed for a given DSP configuration (same sample rate + resolution).
// Cache keyed by "length:first:last" so all history entries share one object array.
const _bandsFromCentersCache = new Map();
function getBandsFromCenters(centers) {
  const key =
    centers.length > 0 ? `${centers.length}:${centers[0]}:${centers[centers.length - 1]}` : "";
  let cached = _bandsFromCentersCache.get(key);
  if (!cached) {
    cached = Object.freeze(
      Array.from(centers, (fc) => Object.freeze({ fLow: fc, fHigh: fc, fCenter: fc }))
    );
    _bandsFromCentersCache.set(key, cached);
  }
  return cached;
}

const EMPTY_ARRAY = Object.freeze([]);
const _constantArrayCache = new Map();

function constantValueOf(values) {
  if (!values?.length) return { isConstant: false, value: undefined };
  const first = values[0];
  for (let i = 1; i < values.length; i++) {
    if (!Object.is(values[i], first)) return { isConstant: false, value: undefined };
  }
  return { isConstant: true, value: first };
}

function constantCacheKey(length, value) {
  return `${length}:${Object.is(value, -0) ? 0 : value}`;
}

function getConstantArray(length, value) {
  const key = constantCacheKey(length, value);
  let cached = _constantArrayCache.get(key);
  if (!cached) {
    cached = Object.freeze(new Array(length).fill(value));
    _constantArrayCache.set(key, cached);
  }
  return cached;
}

function snapshotNumericArray(values) {
  if (!values?.length) return EMPTY_ARRAY;
  const constant = constantValueOf(values);
  if (constant.isConstant) return getConstantArray(values.length, constant.value);
  return Array.from(values);
}

/**
 * Compute spectrum display data from a frame or history row.
 * @param {{spectrumBandCentersHz?: ArrayLike<number>, spectrumSmoothDb?: ArrayLike<number>, spectrumSmoothDbB?: ArrayLike<number>}} row
 */
export function buildSpectrumDataSnapshot(row) {
  const centers = row.spectrumBandCentersHz || [];
  const dbList = row.spectrumSmoothDb || [];
  const dbListB = row.spectrumSmoothDbB || [];
  return {
    bands: getBandsFromCenters(centers),
    dbList: snapshotNumericArray(dbList),
    dbListB: snapshotNumericArray(dbListB),
  };
}

function buildAudioSnap(row, livePeaks) {
  return {
    momentary: Number.isFinite(row.lufsMomentary) ? row.lufsMomentary : -Infinity,
    shortTerm: Number.isFinite(row.lufsShortTerm) ? row.lufsShortTerm : -Infinity,
    mMax: Number.isFinite(row.lufsMMax) ? row.lufsMMax : -Infinity,
    stMax: Number.isFinite(row.lufsStMax) ? row.lufsStMax : -Infinity,
    precisionLimited: row.precisionLimited ?? 0,
    integrated: Number.isFinite(row.integrated) ? row.integrated : -Infinity,
    lra: Number.isFinite(row.lra) ? row.lra : -Infinity,
    dialogueIntegrated: Number.isFinite(row.dialogueIntegrated)
      ? row.dialogueIntegrated
      : -Infinity,
    dialogueLra: Number.isFinite(row.dialogueLra) ? row.dialogueLra : -Infinity,
    dialoguePercent: Number.isFinite(row.dialoguePercent) ? row.dialoguePercent : null,
    dialogueActiveNow: !!row.dialogueActiveNow,
    loudnessLayoutKnown: row.loudnessLayoutKnown !== false,
    autoChannelRoles: Array.isArray(row.autoChannelRoles) ? row.autoChannelRoles : null,
    truePeakL: Number.isFinite(row.truePeakL) ? row.truePeakL : -Infinity,
    truePeakR: Number.isFinite(row.truePeakR) ? row.truePeakR : -Infinity,
    tpMax: Number.isFinite(row.truePeakMaxDbtp) ? row.truePeakMaxDbtp : -Infinity,
    truePeakMaxByChannel: row.truePeakMaxByChannel ?? [],
    samplePeakMaxByChannel: row.samplePeakMaxByChannel ?? [],
    samplePeak: Number.isFinite(row.truePeakMaxDbtp) ? row.truePeakMaxDbtp : -Infinity,
    tpL: Number.isFinite(row.sampleLDb) ? row.sampleLDb : -Infinity,
    tpR: Number.isFinite(row.sampleRDb) ? row.sampleRDb : -Infinity,
    sampleL: Number.isFinite(row.sampleLDb) ? row.sampleLDb : -Infinity,
    sampleR: Number.isFinite(row.sampleRDb) ? row.sampleRDb : -Infinity,
    samplePeakMaxL: Number.isFinite(row.samplePeakMaxL) ? row.samplePeakMaxL : -Infinity,
    samplePeakMaxR: Number.isFinite(row.samplePeakMaxR) ? row.samplePeakMaxR : -Infinity,
    peakDb: livePeaks?.length
      ? livePeaks
      : peakDbFromWaveformExtents(row.waveformMin, row.waveformMax),
    rmsDb: snapshotNumericArray(row.rmsDb),
    correlation: Number.isFinite(row.correlation) ? row.correlation : -Infinity,
    sideToMidDb: Number.isFinite(row.sideToMidDb) ? row.sideToMidDb : -Infinity,
    vectorscopePairX: Number.isFinite(row.vectorscopePairX) ? row.vectorscopePairX : 0,
    vectorscopePairY: Number.isFinite(row.vectorscopePairY) ? row.vectorscopePairY : 1,
  };
}

/** @param {any} batch */
function isWaveformBlockBatch(batch) {
  const { channels, blockMs, pairs, startMs } = batch ?? {};
  return (
    Number.isInteger(channels) &&
    channels >= 1 &&
    Number.isFinite(blockMs) &&
    blockMs > 0 &&
    Number.isFinite(startMs) &&
    pairs?.length > 0 &&
    pairs.length % (channels * 2) === 0
  );
}

function createTimestampDomain() {
  return {
    offsetMs: 0,
    lastMs: NaN,
    pendingSessionBoundary: false,
  };
}

/**
 * Owns all live-data ring buffers (history, snaps, spectrum).
 * Replaces the scattered loudnessHistRef / audioSnapRef / corrSnapRef / vectorSnapRef /
 * spectrumSnapRef / spectrumDataSnapRef / spectrumDataRef / histRef pattern.
 */
export class FrameIntake {
  constructor({
    live = false,
    clock = undefined,
    readGap = null,
    onRecovered = null,
    readMeters = null,
    readWaveform = null,
    readColumns = null,
    snapshotPairLabel = null,
  } = {}) {
    this._live = live;
    this._stereoGroup = null;
    this._snapshotPairLabel = snapshotPairLabel;
    this._activeGap = null;
    this._recovery =
      live && readGap
        ? new LiveHistoryRecovery(
            (request) => {
              const page = { ...request, keys: Array.from(this.spectrumKeys() ?? []) };
              const active = this._activeGap;
              if (!active) return readGap(page);
              return active(page).catch((error) => {
                // A reconnect or Stop can retire this reader mid-page. Retry
                // once on the new owner, never across a measurement reset.
                if (this._activeGap === active || request.generation !== this.historyGeneration)
                  throw error;
                if (this._activeGap) return this._activeGap(page);
                return readGap({ ...page, stopped: true });
              });
            },
            (item, snapshotTail, sequence) => {
              this._rolling?.observe(item, sequence);
              this._appendReview(item, snapshotTail, sequence);
            },
            () => {
              if (this._joiningLive && !this._recovery.joining) {
                this._joiningLive = false;
                if (!this._historyOff && !this._lastSkipped) this._displayOnly = null;
              }
              onRecovered?.();
            },
            (expected) => {
              const marker = this._pendingFrequencyMarker;
              if (expected !== undefined && marker !== expected) return null;
              this._pendingFrequencyMarker = null;
              return marker;
            }
          )
        : null;
    this._rolling = this._recovery && readMeters && readColumns ? new RollingSnapshot() : null;
    this._archiveVisual = live && !!readColumns;
    this._readMeters = live ? readMeters : null;
    this._readWaveform = live ? readWaveform : null;
    this._readColumns = live ? readColumns : null;
    this.peakRuntime = live ? createPeakRuntime(clock) : null;
    this.livePanelPeaks = createLivePanelPeaks();
    this.liveSpectrumHolds = createLiveSpectrumHolds();
    this.fileCorrelations = live ? null : new Map();
    // At the native 16 ms frame cadence this covers the entire 160 dB Decay window.
    // Keep only the frame peaks, shared by all panels, independent of history retention.
    this._topologyListeners = new Set();
    this._liveTopology = null;
    this._playbackHistory = null;
    this._lastMeterMs = NaN;
    this.livePeakFrames = live ? new RingBuffer(1024) : null;
    this._waveformBlocks = null;
    this._waveformResumeFloorMs = NaN;
    this._displayOnly = null;
    this._joiningLive = false;
    this._lastSkipped = false;
    this._historyOff = false;
    this._historyFloor = 0;
    this._histCapacity = 1;
    this._scalarHistory = new ScalarHistoryStore(1, undefined, !!this._readMeters);
    this._loudnessHist = this._scalarHistory.loudness;
    this._loudnessDisplayIndex = new LoudnessHistoryIndex(1);
    this._waveformHistoryIndex = live ? null : new WaveformHistoryIndex(1);
    this._audioSnap = this._scalarHistory.audio;
    this._corrSnap = this._scalarHistory.correlation;
    this._sparseFrequencyChannelMarkers = new SparseHistoryMarkers(1);
    this._channelMetadataSnap = new ChannelMetadataHistory(1);
    this._pendingFrequencyMarker = null;
    this._markerSequences = new WeakMap();
    this._localMarkers = null;
    this._visualWaveformHist = new WaveformVisualHistorySlab(1, 0);
    // Analysis demand controls computation. Measurement time controls expiry.
    this._visualSpectrumHistByKey = new Map();
    this._visualVectorscopeHistByKey = new Map();
    this._visualStereoMapHistByKey = new Map();
    this._retainedVisualKeys = null;
    this._spectrumListeners = new Set();
    this._visualRetentionWindowMs = null;
    this._histTimestamp = createTimestampDomain();
    this._visualTimestamp = createTimestampDomain();
    this._localLabels = null;
    this._currentChannelMetadata = {
      frequencyLabel: "L/R",
      vectorscopePairLabel: "L/R",
    };
  }

  // Storage pressure removes a common time prefix. Keep each display index
  // aligned to the surviving rows, without changing the configured capacity.
  _expireBefore(first) {
    this._historyFloor = first;
    function expired(view) {
      let count = 0;
      while (count < view.length && view.timestampAt(count) < first) count++;
      return count;
    }
    const capacity = this._histCapacity;
    const remaining = this._loudnessHist.length - expired(this._loudnessHist);
    if (remaining < this._loudnessHist.length) {
      for (const index of [
        this._scalarHistory,
        this._loudnessDisplayIndex,
        this._sparseFrequencyChannelMarkers,
        this._channelMetadataSnap,
      ]) {
        if (remaining === 0) index.clear();
        else {
          index.resize(remaining);
          index.resize(capacity);
        }
      }
    }
    this._playbackHistory?.trim(first);
    if (this._waveformBlocks) this._waveformBlocks.trim(this._waveformBlocks.latestMs - first);
    for (const slab of [
      this._visualWaveformHist,
      ...this._visualVectorscopeHistByKey.values(),
      ...this._visualStereoMapHistByKey.values(),
      ...this._visualSpectrumHistByKey.values(),
    ]) {
      slab.discardLeadingRows(expired(slab));
    }
  }

  // Retention affects review only. Keep the current measurement, all
  // follower state and previously frozen views independent of this limit.
  resizeLiveHistory(histMaxSamples, visualMaxSamples) {
    if (!this._live) return;
    if (histMaxSamples === 0) {
      // Off drops review data even while stopped. The existing frozen views own their rows.
      this._historyOff = true;
      this._clearReviewHistory();
      return;
    }
    if (histMaxSamples < 0 || visualMaxSamples <= 0) return;
    if (this._histCapacity !== histMaxSamples) this._rolling?.reset();
    this._recovery?.resize(histMaxSamples, visualMaxSamples);
    // A timed resize must preserve the rolling view during a storage interruption.
    if (this._historyOff) this._displayOnly = null;
    this._historyOff = false;
    if (histMaxSamples !== this._histCapacity) {
      this._scalarHistory.resize(histMaxSamples);
      this._loudnessDisplayIndex.resize(histMaxSamples);
      this._sparseFrequencyChannelMarkers.resize(histMaxSamples);
      this._channelMetadataSnap.resize(histMaxSamples);
      this._histCapacity = histMaxSamples;
      this._playbackHistory?.resizeWindow(
        histMaxSamples,
        this._loudnessHist.retainedStartSequence > 0 ? this._loudnessHist.timestampAt(0) : -Infinity
      );
    }
    if (this._waveformBlocks) {
      this._waveformBlocks.capacity = visualMaxSamples + 2;
      this._waveformBlocks.trim(visualMaxSamples * 40);
    }
    this._visualWaveformHist.resize(visualMaxSamples);
    for (const slab of this._visualVectorscopeHistByKey.values()) slab.resize(visualMaxSamples);
    for (const slab of this._visualStereoMapHistByKey.values()) slab.resize(visualMaxSamples);
    for (const slab of this._visualSpectrumHistByKey.values()) slab.resize(visualMaxSamples);
  }

  _rebuildScalarHistory(capacity) {
    const scalarHistory = new ScalarHistoryStore(capacity, undefined, !!this._readMeters);
    const loudnessDisplayIndex = new LoudnessHistoryIndex(capacity);
    const waveformHistoryIndex = this._live ? null : new WaveformHistoryIndex(capacity);
    const sparseFrequencyChannelMarkers = new SparseHistoryMarkers(capacity);
    const channelMetadataSnap = new ChannelMetadataHistory(capacity);
    this._histCapacity = capacity;
    this._scalarHistory = scalarHistory;
    this._loudnessHist = scalarHistory.loudness;
    this._loudnessDisplayIndex = loudnessDisplayIndex;
    this._waveformHistoryIndex = waveformHistoryIndex;
    this._audioSnap = scalarHistory.audio;
    this._corrSnap = scalarHistory.correlation;
    this._sparseFrequencyChannelMarkers = sparseFrequencyChannelMarkers;
    this._channelMetadataSnap = channelMetadataSnap;
  }

  beginCaptureSession() {
    // A compatible resume keeps queued history. A new archive generation
    // invalidates pending reads when its first frame arrives.
    this._lastMeterMs = NaN;
    this.livePeakFrames?.clear();
    this._waveformResumeFloorMs = NaN;
    if (this._live) {
      // Live streams share the native capture epoch, which restarts near 0 ms. Place the whole
      // session right after the history retained now, whatever its sign, so every stream uses one
      // offset from its first row. PCM queued before the native epoch can begin below 0 ms; the
      // first batch then moves the shared epoch forward rather than landing before retained history.
      const sources = this._displayOnly ? [this, this._displayOnly] : [this];
      const retained = [
        this._playbackHistory?.timestampAt(this._playbackHistory.length - 1),
        ...sources.flatMap((source) => [
          source._histTimestamp.lastMs,
          source._visualTimestamp.lastMs,
          source._waveformBlocks?.length ? source._waveformBlocks.latestMs : NaN,
        ]),
      ].filter(Number.isFinite);
      const resumeMs = retained.length ? Math.max(...retained) + 1 : NaN;
      for (const clock of [this._histTimestamp, this._visualTimestamp]) {
        clock.offsetMs = Number.isFinite(resumeMs) ? resumeMs : 0;
        clock.pendingSessionBoundary = false;
      }
      this._waveformResumeFloorMs = resumeMs;
      return;
    }
    this._histTimestamp.pendingSessionBoundary = true;
    this._visualTimestamp.pendingSessionBoundary = true;
  }

  _normalizeTimestampMs(timestampMs, domain) {
    if (!Number.isFinite(timestampMs)) return timestampMs;

    if (domain.pendingSessionBoundary) {
      if (Number.isFinite(domain.lastMs)) {
        domain.offsetMs = domain.lastMs + 1 - timestampMs;
      }
      domain.pendingSessionBoundary = false;
    }

    const normalized = timestampMs + domain.offsetMs;
    if (!Number.isFinite(domain.lastMs) || normalized > domain.lastMs) {
      domain.lastMs = normalized;
    }
    return normalized;
  }

  observeLiveTopology(frame) {
    // Source topology follows Live even when Snapshot suppresses display frames.
    if (this._live && this._topologyListeners.size && frame.peakDb?.length) {
      const n = frame.peakDb.length;
      const roles = frame.autoChannelRoles ?? null;
      const previous = this._liveTopology;
      if (
        previous?.channelCount !== n ||
        previous.autoChannelRoles?.length !== roles?.length ||
        roles?.some((role, i) => role !== previous.autoChannelRoles[i])
      ) {
        this._liveTopology = { channelCount: n, autoChannelRoles: roles };
        for (const listener of this._topologyListeners) listener(this._liveTopology);
      }
    }
  }

  subscribeLiveTopology(listener) {
    this._topologyListeners.add(listener);
    if (this._liveTopology) listener(this._liveTopology);
    return () => {
      this._topologyListeners.delete(listener);
    };
  }

  /**
   * Process a live audio frame.
   * @param {Partial<import("../ipc/types.js").AudioFramePayload>} frame AudioFramePayload from Tauri
   * @param {number} histMaxSamples ring capacity
   * @param {number} [defaultSampleRate] capture/file sample rate; stamped onto Stereo Map history rows
   * @param {boolean} [_freezeSpectrum] retained for call-site compatibility
   * @param {number} [visualMaxSamples] when >0, also ingest visual history ticks/batches
   */
  pushFrame(
    frame,
    histMaxSamples,
    defaultSampleRate,
    _freezeSpectrum = false,
    visualMaxSamples = 0
  ) {
    if (this._live && Number.isFinite(frame.timestampMs)) {
      if (frame.timestampMs < this._lastMeterMs) return;
      this._lastMeterMs = frame.timestampMs;
    }
    this.observeLiveTopology(frame);
    // Native Live subscribers share the same measurement clock. Individual
    // renderers may have missed the last frame before Stop.
    if (this._live && Number.isSafeInteger(frame.historyOffsetMs)) {
      this._visualTimestamp.offsetMs = this._histTimestamp.offsetMs = frame.historyOffsetMs;
      this._waveformResumeFloorMs = NaN;
    }
    // Only a batch this frame ingests can settle the resume point.
    const firstBatchMs =
      visualMaxSamples > 0 || (this._live && histMaxSamples === 0)
        ? frame.waveformBlocks?.find(isWaveformBlockBatch)?.startMs
        : undefined;
    if (Number.isFinite(this._waveformResumeFloorMs) && Number.isFinite(firstBatchMs)) {
      const shortfall =
        this._waveformResumeFloorMs - (firstBatchMs + this._visualTimestamp.offsetMs);
      this._waveformResumeFloorMs = NaN;
      // Move the shared epoch forward before this frame's rows so they stay aligned with its PCM.
      // Rows already placed this session stay where they are; the shift is at most the PCM a
      // callback delivered before the native epoch.
      if (shortfall > 0) {
        this._histTimestamp.offsetMs += shortfall;
        this._visualTimestamp.offsetMs += shortfall;
      }
    }
    // Fold only new results, after settling the resume offset and before
    // Snapshot suppresses display publication.
    if (this._live) {
      const time = frame.timestampMs + this._visualTimestamp.offsetMs;
      this.livePanelPeaks.ingest(frame, time);
      this.liveSpectrumHolds.ingest(frame.spectrumResultsByKey, time);
    }
    // Live ticks carry no waveform extrema. The enclosing frame owns the peaks
    // for this exact emit, independently of completed waveform blocks.
    const livePeaks = this._live ? frame.peakDb : undefined;
    if (livePeaks?.length && Number.isFinite(frame.timestampMs)) {
      this.livePeakFrames.push({ timestampMs: frame.timestampMs, peakDb: livePeaks });
      this.peakRuntime?.ingest(livePeaks, frame.samplePeakMaxByChannel, this.livePeakFrames);
    }
    if (this._live) {
      if (frame.historyFloorMs > this._historyFloor) this._expireBefore(frame.historyFloorMs);
      const historyOff = histMaxSamples === 0;
      const ordered =
        !historyOff &&
        this._recovery &&
        Number.isSafeInteger(frame.historyGeneration) &&
        Number.isSafeInteger(frame.historySequence);
      if (ordered) {
        // Snapshot may already own these review rows. Only actual delivery
        // drives Live Polar Level, without appending a second row.
        if (
          !frame.historySkipped &&
          !this._joiningLive &&
          frame.historyGeneration === this._recovery.generation &&
          frame.historySequence <= this._recovery.last
        ) {
          const tick = frame.visualHistTick;
          for (const key in tick?.vectorscopeByKey) {
            const slab = this._visualVectorscopeHistByKey.get(key);
            const row = tick.vectorscopeByKey[key];
            if (slab && row.pairs?.length)
              this.livePanelPeaks.ingestPolar(
                key,
                slab,
                tick.timestampMs + this._visualTimestamp.offsetMs,
                row
              );
          }
        }
        this._recovery.offer({
          frame,
          histMaxSamples,
          visualMaxSamples,
          defaultSampleRate,
          metadata: this._currentChannelMetadata,
        });
      }
      this._lastSkipped = Boolean(frame.historySkipped);
      if (!this._recovery?.joining) this._joiningLive = false;
      if (historyOff || frame.historySkipped || this._joiningLive) {
        // Keep only the recent Live window while review is off, skipped or
        // still replaying the prefix. Snapshots use the committed series.
        const display = this._ensureDisplayOnly();
        display._currentChannelMetadata = this._currentChannelMetadata;
        display._histTimestamp.offsetMs = this._histTimestamp.offsetMs;
        display._visualTimestamp.offsetMs = this._visualTimestamp.offsetMs;
        const windowMs = LIVE_DISPLAY_ONLY_SEC * 1000;
        display.setRetainedVisualKeys(this._retainedVisualKeys, windowMs);
        const first = frame.timestampMs + display._visualTimestamp.offsetMs - windowMs;
        if (first > display._historyFloor) display._expireBefore(first);
        display._appendDisplayRows(
          frame,
          historyOff ? windowMs / 100 : Math.min(histMaxSamples, windowMs / 100),
          historyOff ? windowMs / 40 : Math.min(visualMaxSamples, windowMs / 40),
          defaultSampleRate,
          livePeaks,
          false
        );
        return;
      }
      this._displayOnly = null;
      if (ordered) return;
    }
    this._appendDisplayRows(
      frame,
      histMaxSamples,
      visualMaxSamples,
      defaultSampleRate,
      livePeaks,
      true
    );
  }

  _appendReview(
    {
      frame,
      histMaxSamples,
      visualMaxSamples,
      defaultSampleRate,
      metadata,
      recovered,
      localTick = undefined,
    },
    snapshotTail = false,
    sequence = undefined
  ) {
    const offset = recovered ? 0 : (frame.historyOffsetMs ?? 0);
    if (frame.timestampMs + offset < this._historyFloor) return;
    const oldVisual = this._visualTimestamp.offsetMs;
    const oldMeter = this._histTimestamp.offsetMs;
    const prior = this._currentChannelMetadata;
    const marker = this._pendingFrequencyMarker;
    this._currentChannelMetadata =
      !recovered && metadata
        ? metadata
        : (localTick?.metadata ?? this._recordedLabels(frame, snapshotTail));
    // The pending frequency selection predates the repair. Resolve the
    // vectorscope pair independently from the recovered frame.
    if (localTick?.frequencyLabel != null)
      this._currentChannelMetadata = {
        ...this._currentChannelMetadata,
        frequencyLabel: localTick.frequencyLabel,
      };
    // Archive reads may only consume a marker explicitly assigned to this row.
    const scopedMarker = localTick || recovered;
    if (scopedMarker) this._pendingFrequencyMarker = localTick?.marker ?? null;
    if (sequence != null && frame.loudnessHistTick && this._pendingFrequencyMarker)
      this._markerSequences.set(this._pendingFrequencyMarker, sequence);
    this._visualTimestamp.offsetMs = this._histTimestamp.offsetMs = offset;
    try {
      this._appendDisplayRows(
        frame,
        histMaxSamples,
        visualMaxSamples,
        defaultSampleRate,
        frame.peakDb,
        true,
        recovered
      );
    } finally {
      this._visualTimestamp.offsetMs = oldVisual;
      this._histTimestamp.offsetMs = oldMeter;
      this._currentChannelMetadata = prior;
      if (scopedMarker && marker !== localTick?.marker) this._pendingFrequencyMarker = marker;
    }
  }

  // Pin only channel bindings, never queued audio frames. Live may finish
  // its repair or change channels while this reader waits for a frozen cut.
  snapshotChannels({ stamp, position }) {
    const recovery = this._recovery;
    if (!recovery || recovery.generation !== stamp.generation || recovery.last >= position.sequence)
      return null;
    return recovery.snapshotChannels(
      position.sequence,
      this._currentChannelMetadata.frequencyLabel,
      this._pendingFrequencyMarker
    );
  }

  // A late join needs the same prefix summaries and lazy detail readers as
  // Desktop. Rebuild indexes independently, without replaying Live followers.
  createReviewIndex(generation = this.historyGeneration) {
    const review = new FrameIntake({
      live: true,
      readMeters: this._readMeters,
      readColumns: this._readColumns,
      readWaveform: this._readWaveform,
      snapshotPairLabel: this._snapshotPairLabel,
    });
    // Keep sparse changes across asynchronous page reads, even if Live rolls
    // forward. Equal timestamps can refer to distinct observations.
    if (generation === this.historyGeneration) {
      const markers = new Map();
      const remember = (marker, metadata) => {
        const sequence = this._markerSequences.get(marker);
        if (sequence != null) markers.set(sequence, { marker, metadata });
      };
      const extra = this._rolling?.extra;
      if (extra?.marker) remember(extra.marker, extra.labels);
      for (const { marker, logicalIndex } of this._sparseFrequencyChannelMarkers.query(
        0,
        this._loudnessHist.length - 1
      ))
        remember(marker, this._channelMetadataSnap.rowAt(logicalIndex));
      review._localMarkers = markers;
    }
    // A local label belongs to its display, never to another display's layout.
    // Keep a lookup only during reconstruction. A reloaded reader can still
    // reconstruct the recorded primary pair from the archived meter tick.
    review._localLabels = (time) => {
      if (generation !== this.historyGeneration) return null;
      const list = this._loudnessHist;
      let lo = 0,
        hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (list.timestampAt(mid) < time) lo = mid + 1;
        else hi = mid;
      }
      return lo < list.length && list.timestampAt(lo) === time
        ? this._channelMetadataSnap.rowAt(lo)
        : null;
    };
    return review;
  }

  _recordedLabels(frame, snapshotTail) {
    const tick = frame.loudnessHistTick;
    if (!tick) return {};
    // A pending Snapshot belongs to this display regardless of whether
    // Stop, a Live repair or the pinned read supplies its missing rows.
    if (snapshotTail && this._snapshotPairLabel)
      return {
        ...this._currentChannelMetadata,
        vectorscopePairLabel: this._snapshotPairLabel(frame),
      };
    const local = this._localLabels?.(tick.timestampMs);
    if (local) return local;
    const { vectorscopePairX: x, vectorscopePairY: y } = tick;
    if (!Number.isInteger(x) || !Number.isInteger(y)) return {};
    const roles = tick.autoChannelRoles ?? frame.autoChannelRoles;
    const count = Math.max(frame.peakDb?.length ?? 0, roles?.length ?? 0, x + 1, y + 1);
    const channelLabels = getPeakMeterChannelLabels(count, {
      overrideLabels: roles,
      resolvedLayout: tick.loudnessLayout ?? frame.loudnessLayout,
    });
    return { vectorscopePairLabel: formatVectorscopePairLabel({ x, y, channelLabels }) };
  }

  appendFrozenRow(
    frame,
    histMaxSamples,
    visualMaxSamples,
    defaultSampleRate,
    sequence = undefined,
    channels = null
  ) {
    const tail = snapshotSelectionAt(channels, sequence);
    let localTick = channels?.ticks.get(sequence) ?? this._localMarkers?.get(sequence);
    if (tail && frame.loudnessHistTick) {
      // This copy owns only the reconstruction. Live still owns its marker.
      localTick = { frequencyLabel: channels.frequencyLabel, marker: channels.marker };
      channels.marker = null;
    }
    this._appendReview(
      {
        frame,
        histMaxSamples,
        visualMaxSamples,
        defaultSampleRate,
        recovered: true,
        localTick,
        metadata: undefined,
      },
      !!tail,
      sequence
    );
  }

  freezePublication({ stamp, position }, signal, freeze, readPage, channels) {
    // A rolling publication also needs proof of its retained start.
    const recovery = this._recovery;
    if (!recovery || recovery.generation !== stamp.generation || recovery.last > position.sequence)
      return null;
    const publish = () => {
      if (position.hasGaps || recovery.lastProjected >= position.firstSequence) return null;
      if (position.firstSequence === 1)
        return this._playbackHistory?.length === position.sequence ? freeze() : null;
      if (this._historyFloor > position.startMs) return null;
      return this._rolling?.freeze(position, this._playbackHistory, freeze) ?? null;
    };
    if (recovery.last === position.sequence) return publish();
    if (position.firstSequence === 1 && this._playbackHistory?.length !== recovery.last)
      return null;
    if (position.firstSequence !== 1 && !this._rolling) return null;
    return recovery.atSequence(channels, signal, publish, readPage);
  }

  // Desktop retains its intake across Stop. Scope active repairs to the
  // channel, then restore the stopped archive reader for the final tail.
  bindGapReader(read) {
    this._activeGap = read;
    return () => {
      if (this._activeGap === read) this._activeGap = null;
    };
  }

  // The desktop and its attached readers share only the latest Live observation.
  // A standalone intake pays no cost for saving derived rows.
  shareLiveStereoRows(reader) {
    const group = (this._stereoGroup ??= { readers: 0, latest: null });
    group.readers++;
    reader._stereoGroup = group;
    return () => {
      if (reader._stereoGroup !== group) return;
      reader._stereoGroup = null;
      if (--group.readers === 0) this._stereoGroup = null;
    };
  }

  _sharedStereoRows(frame) {
    const group = this._stereoGroup;
    const { streamId, measurementId } = frame.liveBoundary ?? {};
    if (!group || !Number.isSafeInteger(streamId) || !Number.isSafeInteger(measurementId))
      return null;
    const { historyGeneration, historySequence, timestampMs } = frame;
    const prior = group.latest;
    if (
      prior &&
      prior.streamId === streamId &&
      prior.measurementId === measurementId &&
      prior.historyGeneration === historyGeneration &&
      prior.historySequence === historySequence &&
      prior.timestampMs === timestampMs
    )
      return prior.rows;
    const rows = new Map();
    group.latest = {
      streamId,
      measurementId,
      historyGeneration,
      historySequence,
      timestampMs,
      rows,
    };
    return rows;
  }

  _ensureDisplayOnly() {
    if (!this._displayOnly) {
      this._displayOnly = new FrameIntake({ live: true });
      this._displayOnly.livePanelPeaks = this.livePanelPeaks;
      this._displayOnly._pendingFrequencyMarker = this._pendingFrequencyMarker;
    }
    return this._displayOnly;
  }

  joinHistory(
    generation,
    through,
    defaultSampleRate,
    histMaxSamples,
    visualMaxSamples,
    { liveEdge = false, replacing = false } = {}
  ) {
    if (!this._historyOff && histMaxSamples)
      this._recovery?.prime(
        generation,
        through,
        { histMaxSamples, visualMaxSamples, defaultSampleRate },
        replacing
      );
    // A late reader can receive hours of archive pages before reaching
    // the current observation. Never present those pages as the Live edge.
    if (liveEdge && this._recovery?.joining) {
      this._joiningLive = true;
      this._ensureDisplayOnly();
    }
  }

  restoreStoppedHistory(
    generation,
    defaultSampleRate,
    histMaxSamples,
    visualMaxSamples,
    through = 0
  ) {
    if (!this._recovery || this._historyOff || !histMaxSamples) return Promise.resolve(false);
    return this._recovery.restoreStopped(
      generation,
      {
        histMaxSamples,
        visualMaxSamples,
        defaultSampleRate,
      },
      through
    );
  }

  finishHistory() {
    return this._recovery?.finish();
  }

  get historyGeneration() {
    return this._recovery?.generation ?? null;
  }

  get lastMeterSequence() {
    return this._recovery?.lastMeterSequence ?? 0;
  }

  get displayHistory() {
    return this._displayOnly ?? this;
  }

  _appendDisplayRows(
    frame,
    histMaxSamples,
    visualMaxSamples,
    defaultSampleRate,
    livePeaks,
    recordPlayback,
    recovered = false
  ) {
    const loudnessTicks = frame.loudnessHistTick
      ? [frame.loudnessHistTick]
      : (frame.loudnessHistBatch ?? []);
    for (const tick of loudnessTicks) {
      this.pushHistRow(
        tick,
        histMaxSamples,
        tick === frame.loudnessHistTick ? livePeaks : undefined
      );
    }
    if (
      recordPlayback &&
      livePeaks?.length &&
      Number.isFinite(frame.timestampMs) &&
      histMaxSamples > 0
    ) {
      if (this._playbackHistory?.histMaxSamples !== histMaxSamples)
        this._playbackHistory = new PlaybackHistory(histMaxSamples, !!this._readMeters);
      this._playbackHistory.push(
        frame,
        frame.timestampMs + this._visualTimestamp.offsetMs,
        // A rolling cut can start between two 100 ms loudness ticks.
        this._rolling
          ? frame.timestampMs + this._visualTimestamp.offsetMs - histMaxSamples * 100
          : this._loudnessHist.retainedStartSequence > 0
            ? this._loudnessHist.timestampAt(0)
            : -Infinity
      );
    }
    if (visualMaxSamples > 0) {
      const visualTicks = frame.visualHistTick
        ? [frame.visualHistTick]
        : (frame.visualHistBatch ?? []);
      for (const tick of visualTicks) {
        this.pushVisualHistRow(
          tick,
          visualMaxSamples,
          defaultSampleRate,
          frame.peakDb?.length,
          recovered,
          !recovered && tick.stereoMapByKey && this._stereoGroup
            ? this._sharedStereoRows(frame)
            : null
        );
      }
      for (const batch of frame.waveformBlocks ?? []) {
        this.pushWaveformBlocks(batch, visualMaxSamples);
      }
    }
  }

  /** @param {import("../ipc/types.js").WaveformBlockBatch} batch */
  pushWaveformBlocks(batch, visualMaxSamples) {
    if (!isWaveformBlockBatch(batch)) return;
    const { channels, blockMs } = batch;
    const capacity = visualMaxSamples + 2;
    if (this._waveformBlocks?.capacity !== capacity || this._waveformBlocks.channels !== channels) {
      this._waveformBlocks = new WaveformBlockHistory(
        capacity,
        channels,
        blockMs,
        null,
        this._readWaveform
      );
    }
    this._waveformBlocks.append(batch, this._visualTimestamp.offsetMs, visualMaxSamples * 40);
  }

  /**
   * Push one history row into the hist-rate snap rings.
   * Spectrum/vectorscope data is stored per request key in the visual rings (see
   * pushVisualHistRow); only shared numeric/audio snaps are kept here.
   * @param {Partial<import("../ipc/types.js").MeterHistoryEntry>} row MeterHistoryEntry
   * @param {number} histMaxSamples
   * @param {number[]} [livePeaks]
   */
  pushHistRow(row, histMaxSamples, livePeaks) {
    if (histMaxSamples !== this._histCapacity) {
      this._rebuildScalarHistory(histMaxSamples);
    }
    const timestampMs = this._normalizeTimestampMs(row.timestampMs, this._histTimestamp);
    // Late Live packets cannot be inserted into append-only timestamp indexes.
    // An explicit resume already moved both clocks forward. Keep equal stamps.
    if (this._live && timestampMs < this._histTimestamp.lastMs) return;
    const hm = Number.isFinite(row.lufsMomentary) ? row.lufsMomentary : -Infinity;
    const hst = Number.isFinite(row.lufsShortTerm) ? row.lufsShortTerm : -Infinity;
    // Transient: the slab and both indexes copy the values they need out of this within the call,
    // so the caller's arrays go in by reference. The sub-block count is not carried -- the slab
    // derives it from the stored extrema and sub-pair lengths.
    const loudnessRow = {
      m: hm,
      st: hst,
      waveformMin: row.waveformMin,
      waveformMax: row.waveformMax,
      waveformSubPairs: row.waveformSubPairs,
      timestampMs,
    };
    if (this._rolling && this._loudnessHist.length === histMaxSamples) {
      this._rolling.evictScalar(
        this._loudnessHist,
        this._corrSnap,
        this._channelMetadataSnap,
        this._sparseFrequencyChannelMarkers
      );
    }
    this._loudnessDisplayIndex.append(loudnessRow);
    this._waveformHistoryIndex?.append(loudnessRow);
    this._scalarHistory.append({
      loudness: loudnessRow,
      audio: buildAudioSnap(row, livePeaks),
      correlation: Number.isFinite(row.correlation) ? row.correlation : -Infinity,
    });
    this._sparseFrequencyChannelMarkers.push(this._pendingFrequencyMarker);
    this._channelMetadataSnap.push({ ...this._currentChannelMetadata });
    this._pendingFrequencyMarker = null;
  }

  /**
   * @param {number} visualMaxSamples
   * @param {number} [defaultSampleRate]
   */
  pushVisualHistRow(
    row,
    visualMaxSamples,
    defaultSampleRate,
    frameChannelCount = 0,
    recovered = false,
    sharedStereoRows = null
  ) {
    const timestampMs = this._normalizeTimestampMs(row.timestampMs, this._visualTimestamp);
    if (this._live && timestampMs < this._visualTimestamp.lastMs) return;
    const visualChannelCount = Math.max(
      frameChannelCount,
      row.waveformMin?.length ?? 0,
      row.waveformMax?.length ?? 0,
      row.dominantFrequencyHz?.length ?? 0,
      row.spectralCentroidHz?.length ?? 0,
      row.tonality?.length ?? 0
    );
    if (
      this._visualWaveformHist.capacity !== visualMaxSamples ||
      this._visualWaveformHist.channelCount !== visualChannelCount
    ) {
      this._visualWaveformHist = new WaveformVisualHistorySlab(
        visualMaxSamples,
        visualChannelCount
      );
      // Per-key rings are sized to the same window; drop them so they are recreated at the new
      // capacity rather than mixing sizes.
      this._visualSpectrumHistByKey = new Map();
      this._visualVectorscopeHistByKey = new Map();
      this._visualStereoMapHistByKey = new Map();
    }

    if (this._rolling && this._visualWaveformHist.length === visualMaxSamples)
      this._rolling.evictedVisualMs = this._visualWaveformHist.timestampAt(0);
    this._visualWaveformHist.push({
      spatialBands: row.spatialBands,
      waveformMin: row.waveformMin,
      waveformMax: row.waveformMax,
      dominantFrequencyHz: row.dominantFrequencyHz,
      spectralCentroidHz: row.spectralCentroidHz,
      tonality: row.tonality,
      timestampMs,
    });

    // File views recover their own instruments from these ordered rows.
    const spectrumByKey = row.spectrumByKey;
    if (spectrumByKey) {
      for (const key in spectrumByKey) {
        const entry = spectrumByKey[key];
        const bands = getBandsFromCenters(entry.bandCentersHz ?? []);
        if (!bands.length || (!entry.packedCentiDb && !entry.smoothDb?.length)) continue;
        const capacity = visualMaxSamples;
        let slab = this._visualSpectrumHistByKey.get(key);
        if (!slab || slab.capacity !== capacity || !slab.matchesBands(bands)) {
          slab = new SpectrumHistorySlab(
            capacity,
            bands,
            this._readColumns ? (token, times) => this._readColumns(token, key, times) : null
          );
          this._visualSpectrumHistByKey.set(key, slab);
        }
        slab.push({
          bands,
          packedCentiDb: entry.packedCentiDb,
          dbList: entry.smoothDb,
          dbListB: entry.smoothDbB,
          timestampMs,
        });
      }
    }
    const vectorscopeByKey = row.vectorscopeByKey;
    if (vectorscopeByKey) {
      for (const key in vectorscopeByKey) {
        const entry = vectorscopeByKey[key];
        if (this.fileCorrelations) {
          const marker = clampCorrelation(entry.correlation);
          this.fileCorrelations.set(key, marker);
        }
        const pairValueCount = entry.pairs?.length ?? 0;
        if (pairValueCount === 0) continue;
        let slab = this._visualVectorscopeHistByKey.get(key);
        if (
          !slab ||
          slab.capacity !== visualMaxSamples ||
          !slab.matchesPairValueCount(pairValueCount)
        ) {
          slab = new VectorscopeHistorySlab(visualMaxSamples, pairValueCount, this._archiveVisual);
          this._visualVectorscopeHistByKey.set(key, slab);
        }
        slab.push({
          pairs: entry.pairs,
          correlation: Number.isFinite(entry.correlation) ? entry.correlation : -Infinity,
          timestampMs,
        });
        if (this._live && !recovered) this.livePanelPeaks.ingestPolar(key, slab, timestampMs);
      }
    }
    const stereoMapByKey = row.stereoMapByKey;
    if (stereoMapByKey) {
      const sampleRateHz = Number.isFinite(defaultSampleRate) ? defaultSampleRate : 48000;
      for (const key in stereoMapByKey) {
        const entry = stereoMapByKey[key];
        if (!entry.bandCentersHz?.length || !(entry.pl?.length || entry.packedV1?.length)) continue;
        let slab = this._visualStereoMapHistByKey.get(key);
        if (!slab || slab.capacity !== visualMaxSamples) {
          // All modes share the same measurement. Older Live chunks keep only
          // checkpoints and reconstruct their packed rows from native history.
          slab = new StereoMapModeHistorySlab(visualMaxSamples, undefined, this._archiveVisual);
          this._visualStereoMapHistByKey.set(key, slab);
        }
        slab.append({ ...entry, timestampMs, sampleRateHz }, sharedStereoRows, key);
      }
    }
    this._sweepVisualHistories(timestampMs);
  }

  subscribeSpectrumKeys = (listener) => {
    this._spectrumListeners.add(listener);
    return () => this._spectrumListeners.delete(listener);
  };

  spectrumKeys = () => this._retainedVisualKeys?.spectrum ?? null;

  // Panel keys keep append buffers warm. Removing a panel can compact a
  // partial chunk, but only the measurement window can retire its rows.
  setRetainedVisualKeys(keysByFamily, windowMs) {
    const previous = this.spectrumKeys();
    this._retainedVisualKeys = keysByFamily ?? null;
    if (previous !== this.spectrumKeys()) {
      for (const listener of this._spectrumListeners) listener();
    }
    this._visualRetentionWindowMs = Number.isFinite(windowMs) ? windowMs : null;
    if (this._archiveVisual) this._sweepVisualHistories(this._visualTimestamp.lastMs);
  }

  _sweepVisualHistories(nowMs) {
    const retained = this._retainedVisualKeys;
    if (!retained || !Number.isFinite(nowMs)) return;
    this._sweepVisualFamily(this._visualSpectrumHistByKey, retained.spectrum, nowMs);
    this._sweepVisualFamily(this._visualVectorscopeHistByKey, retained.vectorscope, nowMs);
    this._sweepVisualFamily(this._visualStereoMapHistByKey, retained.stereoMap, nowMs);
  }

  /**
   * @param {number} nowMs
   */
  _sweepVisualFamily(slabsByKey, retainedKeys, nowMs) {
    if (!(retainedKeys instanceof Set)) return;
    const windowMs = this._visualRetentionWindowMs;
    for (const [key, slab] of slabsByKey) {
      if (!Number.isFinite(windowMs) || slab.length === 0) continue;
      const newestMs = slab.timestampAt(slab.length - 1);
      if (Number.isFinite(newestMs) && nowMs - newestMs > windowMs) {
        slabsByKey.delete(key);
        continue;
      }
      if (!retainedKeys.has(key) && newestMs < nowMs) slab.compactTail();
      if (this._archiveVisual) {
        // Visual ticks can arrive below the nominal rate. Keep the display
        // range in measurement time so it cannot outlive the native rows.
        let count = 0;
        while (count < slab.length && slab.timestampAt(count) < nowMs - windowMs) count++;
        if (count) slab.discardLeadingRows(count);
      }
    }
  }

  setPendingFrequencyMarker(marker) {
    this._pendingFrequencyMarker = marker
      ? { type: "frequencyChannelChange", from: marker.from, to: marker.to }
      : null;
    if (this._displayOnly) this._displayOnly._pendingFrequencyMarker = this._pendingFrequencyMarker;
  }

  setCurrentChannelMetadata(metadata) {
    this._currentChannelMetadata = {
      frequencyLabel: metadata?.frequencyLabel ?? this._currentChannelMetadata.frequencyLabel,
      vectorscopePairLabel:
        metadata?.vectorscopePairLabel ?? this._currentChannelMetadata.vectorscopePairLabel,
    };
  }

  getLoudnessHistory() {
    return this._loudnessHist;
  }
  getLoudnessDisplayIndex() {
    return this._loudnessDisplayIndex;
  }
  snapshotLoudnessDisplayIndex() {
    return this._loudnessDisplayIndex.freeze();
  }
  getWaveformHistoryIndex() {
    return this._waveformHistoryIndex;
  }
  snapshotWaveformHistoryIndex() {
    return this._waveformHistoryIndex?.freeze() ?? null;
  }
  getWaveformBlocks() {
    return this._waveformBlocks;
  }
  getAudioSnap() {
    return this._audioSnap;
  }
  getCorrSnap() {
    return this._corrSnap;
  }
  getSparseFrequencyChannelMarkers() {
    return this._sparseFrequencyChannelMarkers;
  }
  snapshotSparseFrequencyChannelMarkers() {
    return this._sparseFrequencyChannelMarkers.freeze();
  }
  snapshotMeterDetails() {
    return this._readMeters ? new MeterDetails(this._readMeters, buildAudioSnap) : null;
  }
  snapshotPlaybackHistory() {
    return this._playbackHistory?.freeze() ?? null;
  }
  snapshotScalarHistory() {
    const scalar = this._scalarHistory.freeze();
    const channelMetadata = this._channelMetadataSnap.freeze();
    const loudnessDisplayIndex = this._loudnessDisplayIndex.freeze();
    const waveformHistoryIndex = this.snapshotWaveformHistoryIndex();
    const frequencyMarkerIndex = this._sparseFrequencyChannelMarkers.freeze();
    return {
      loudness: scalar.loudness,
      audio: scalar.audio,
      correlation: scalar.correlation,
      channelMetadata,
      loudnessDisplayIndex,
      waveformHistoryIndex,
      frequencyMarkerIndex,
      storageStats: () => ({
        scalar: scalar.storageStats(),
        channelMetadata: channelMetadata.storageStats(),
        loudnessDisplayIndex: loudnessDisplayIndex.storageStats(),
        waveformHistoryIndex: waveformHistoryIndex?.storageStats() ?? null,
        frequencyMarkerIndex: frequencyMarkerIndex.storageStats(),
      }),
    };
  }
  getChannelMetadataSnap() {
    return this._channelMetadataSnap;
  }
  getVisualWaveformHist() {
    return this._visualWaveformHist;
  }
  /**
   * @param {string} key
   */
  getVisualSpectrumHistByKey(key) {
    return this.displayHistory._visualSpectrumHistByKey.get(key) ?? null;
  }
  /**
   * @param {string} key
   */
  getVisualVectorscopeHistByKey(key) {
    return this.displayHistory._visualVectorscopeHistByKey.get(key) ?? null;
  }
  /**
   * @param {string} key
   */
  getVisualStereoMapHistByKey(key) {
    return this.displayHistory._visualStereoMapHistByKey.get(key) ?? null;
  }
  /**
   * @param {string} key
   */
  getSpectrogramSnapsForKey(key) {
    return this.displayHistory._visualSpectrumHistByKey.get(key) ?? EMPTY_SPECTRUM_VIEW;
  }
  /** Freeze per-key spectrum history into read-only views for snapshot scrubbing. */
  snapshotVisualSpectrumByKey() {
    const out = {};
    for (const [key, slab] of this._visualSpectrumHistByKey) out[key] = slab.freeze();
    return out;
  }
  /** Freeze per-key vectorscope history into read-only typed views for snapshot scrubbing. */
  snapshotVisualVectorscopeByKey() {
    const out = {};
    for (const [key, slab] of this._visualVectorscopeHistByKey) out[key] = slab.freeze();
    return out;
  }
  /** Freeze per-key Stereo Map history into read-only typed views for snapshot scrubbing. */
  snapshotVisualStereoMapByKey() {
    const out = {};
    for (const [key, slab] of this._visualStereoMapHistByKey) out[key] = slab.freeze();
    return out;
  }

  reset() {
    if (this._stereoGroup) this._stereoGroup.latest = null;
    this._displayOnly = null;
    this._historyFloor = 0;
    this._lastMeterMs = NaN;
    this.fileCorrelations?.clear();
    this.livePanelPeaks.reset();
    this.peakRuntime?.reset();
    this.liveSpectrumHolds?.reset();
    this.livePeakFrames?.clear();
    this._clearReviewHistory();
    this._pendingFrequencyMarker = null;
    this._histTimestamp = createTimestampDomain();
    this._visualTimestamp = createTimestampDomain();
  }

  _clearReviewHistory() {
    this._joiningLive = false;
    this._lastSkipped = false;
    this._recovery?.reset();
    this._rolling?.reset();
    this._playbackHistory = null;
    this._scalarHistory.clear();
    this._loudnessDisplayIndex.clear();
    this._waveformHistoryIndex?.clear();
    this._waveformBlocks = null;
    this._waveformResumeFloorMs = NaN;
    this._sparseFrequencyChannelMarkers.clear();
    this._channelMetadataSnap.clear();
    this._visualWaveformHist.clear();
    for (const histories of [
      this._visualSpectrumHistByKey,
      this._visualVectorscopeHistByKey,
      this._visualStereoMapHistByKey,
    ]) {
      for (const history of histories.values()) history.clear();
      histories.clear();
    }
  }
}
