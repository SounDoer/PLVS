/**
 * @typedef {object} MeterHistoryEntry
 * @property {number} timestampMs
 * @property {number[]} rmsDb
 * @property {number[]} [peakDb]
 * @property {string[]} [autoChannelRoles]
 * @property {number} lufsMomentary
 * @property {number} lufsShortTerm
 * @property {number} lufsMMax
 * @property {number} lufsStMax
 * @property {number} integrated
 * @property {number} [precisionLimited] Live uncertainty bits for I (1), LRA (2), Dialogue Range (4).
 * @property {number} lra
 * @property {number} dialogueIntegrated
 * @property {number} dialogueLra
 * @property {number} dialoguePercent
 * @property {number} truePeakL
 * @property {number} truePeakR
 * @property {number} truePeakMaxDbtp
 * @property {number[]} [truePeakMaxByChannel]
 * @property {number[]} [samplePeakMaxByChannel]
 * @property {number} sampleLDb
 * @property {number} sampleRDb
 * @property {number} samplePeakMaxL
 * @property {number} samplePeakMaxR
 * @property {number} correlation
 * @property {number} sideToMidDb
 * @property {number} [vectorscopePairX]
 * @property {number} [vectorscopePairY]
 * @property {number[]} waveformMin
 * @property {number[]} waveformMax
 * @property {number[]} dominantFrequencyHz
 * @property {number[]} spectralCentroidHz
 * @property {number[]} tonality
 * @property {Float32Array|number[]} waveformSubPairs flat, stride 2*channelCount: [minCh0,maxCh0,...] per sub-block
 * @property {number} waveformSubCount sub-blocks in this tick
 * @property {string} loudnessLayout
 * @property {boolean} loudnessLayoutKnown
 */

/**
 * @typedef {object} WaveformBlockBatch
 * @property {number} startMs capture time at the first sample
 * @property {number} blockMs milliseconds per complete 256-sample block
 * @property {number} channels
 * @property {Float32Array|number[]} pairs interleaved per-block and per-channel minima and maxima
 */

/**
 * @template {ArrayLike<number>} [BandRow=number[] | Float32Array]
 * @typedef {object} AudioFramePayload
 * @property {number[]} peakDb
 * @property {number[]} rmsDb
 * @property {number} truePeakMaxDbtp
 * @property {number[]} [truePeakMaxByChannel]
 * @property {number[]} [samplePeakMaxByChannel]
 * @property {number} lufsMomentary
 * @property {number} lufsShortTerm
 * @property {number} lufsMMax
 * @property {number} lufsStMax
 * @property {number} integrated
 * @property {number} [precisionLimited] Live uncertainty bits for I (1), LRA (2), Dialogue Range (4).
 * @property {number} lra
 * @property {number} truePeakL
 * @property {number} truePeakR
 * @property {number} sampleLDb
 * @property {number} sampleRDb
 * @property {number} correlation
 * @property {number} sideToMidDb
 * @property {number} vectorscopePairX
 * @property {number} vectorscopePairY
 * @property {Record<string, SpectrumFrameResult<BandRow>>} spectrumResultsByKey
 * @property {Record<string, VectorscopeFrameResult>} vectorscopeResultsByKey
 * @property {Record<string, StereoMapFrameResult<BandRow>>} stereoMapResultsByKey
 * @property {string} loudnessLayout
 * @property {boolean} loudnessLayoutKnown
 * @property {boolean} [historySkipped] Live delivery continues across unavailable archive rows.
 * @property {boolean} [historyProjected] Reader demand may have omitted archived visual rows.
 * @property {number} [historyFloorMs] Earliest surviving measurement after a storage eviction.
 * @property {{ streamId: number | null, measurementId: number, resetVersion: number, afterMessages: number, requestId: number, droppedChunks: number, possibleInterruptions?: number }} [liveBoundary]
 * @property {number} [readerVersion] Accepted configuration for this delivery.
 * @property {number} [historyGeneration] Archive identity, renewed on Clear.
 * @property {number} [historySequence] Observation sequence before archive admission.
 * @property {boolean} [ackRequested] Release byte credit before the next regular heartbeat.
 * @property {number} [historyOffsetMs] Shared Live measurement origin after a resumed capture.
 * @property {number} timestampMs
 * @property {number} [seq]
 * @property {number} [wireVersion]
 * @property {number} [dialogueIntegrated]
 * @property {number} [dialogueLra]
 * @property {number} [dialoguePercent]
 * @property {boolean} [dialogueActiveNow]
 * @property {string[]} [autoChannelRoles]
 * @property {number} [bandGridId]
 * @property {number[]} [bandGridCentersHz]
 * @property {MeterHistoryEntry[]} [loudnessHistBatch]
 * @property {VisualHistEntry<BandRow>[]} [visualHistBatch]
 * @property {MeterHistoryEntry|null} [loudnessHistTick]
 * @property {VisualHistEntry<BandRow>|null} [visualHistTick]
 * @property {WaveformBlockBatch[]} [waveformBlocks]
 * @property {"initializationFailed"|"runtimeFailed"|"detectorOverloaded"|null|undefined} dialogueDetectionError
 */

/**
 * @template {ArrayLike<number>} [BandRow=number[] | Float32Array]
 * @typedef {object} SpectrumVisualEntry
 * @property {number[]} [bandCentersHz] stamped from the frame band grid after decoding
 * @property {BandRow} smoothDb
 * @property {BandRow} smoothDbB
 */

/**
 * @typedef {object} VectorscopeVisualEntry
 * @property {number[]} pairs
 * @property {number} correlation
 * @property {number} sideToMidDb
 * @property {number} midEnergy
 * @property {number} sideEnergy
 */

/**
 * @template {ArrayLike<number>} [BandRow=number[] | Float32Array]
 * @typedef {object} StereoMapVisualEntry
 * @property {number[]} [bandCentersHz] stamped from the frame band grid after decoding
 * @property {BandRow} pl
 * @property {BandRow} pr
 * @property {BandRow} c
 */

/**
 * @template {ArrayLike<number>} [BandRow=number[] | Float32Array]
 * @typedef {object} VisualHistEntry
 * @property {Uint8Array | number[]} [spatialBands]
 * @property {number} timestampMs
 * @property {number[]} waveformMin
 * @property {number[]} waveformMax
 * @property {Float32Array|number[]} [waveformSubPairs] legacy PCM sub-blocks in channel min/max order
 * @property {number[]} dominantFrequencyHz
 * @property {number[]} spectralCentroidHz
 * @property {number[]} tonality
 * @property {number} correlation
 * @property {number} sideToMidDb
 * @property {Record<string, SpectrumVisualEntry<BandRow>>} spectrumByKey
 * @property {Record<string, VectorscopeVisualEntry>} vectorscopeByKey
 * @property {Record<string, StereoMapVisualEntry<BandRow> | { packedV1: Uint8Array, bandCentersHz?: number[] }>} stereoMapByKey
 */

/**
 * @template {ArrayLike<number>} [BandRow=number[] | Float32Array]
 * @typedef {object} SpectrumFrameResult
 * @property {number[]} [bandCentersHz] stamped from the frame band grid after decoding
 * @property {BandRow} smoothDb
 * @property {BandRow} peakDb
 * @property {BandRow} smoothDbB
 * @property {BandRow} peakDbB
 */

/**
 * @typedef {object} VectorscopeFrameResult
 * @property {string} path
 * @property {number} correlation
 * @property {number} sideToMidDb
 * @property {number} midEnergy
 * @property {number} sideEnergy
 * @property {number} pairX
 * @property {number} pairY
 */

/**
 * @template {ArrayLike<number>} [BandRow=number[] | Float32Array]
 * @typedef {object} StereoMapFrameResult
 * @property {number[]} [bandCentersHz] stamped from the frame band grid after decoding
 * @property {BandRow} pl
 * @property {BandRow} pr
 * @property {BandRow} c
 */

/**
 * @typedef {object} EngineStateChangedPayload
 * @property {"running"|"stopped"|"error"} state
 * @property {string|undefined} error
 * @property {number|undefined} streamId
 * @property {"starting"|"measuring"|undefined} phase
 * @property {"deviceDisconnected"|"deviceInvalidated"|"inputStreamInvalidated"|"inputCallbackStalled"|"callbackStalled"|"systemSpeakerLayout"|"outputInUse"|"audioServiceInterrupted"|"permissionDenied"|"unsupportedFormat"|undefined} reason
 */

/**
 * @typedef {object} UiFrameDiagnostics
 * @property {number | null} [historyFileBytes] Dev only. Logical length of the published Live history file, when available.
 * @property {{startupXruns: number, runtimeXruns: number, lateDeliveries: number, delayReturns?: number, captureGaps: number, captureReturns?: number, invalidTimestamps: number, possibleInterruptions: number}} [inputTiming] Windows dev CPAL counters since process start.
 * @property {{timelineBytes: number, spectrumBytes: number, waveformBytes: number, stereoMapBytes: number, vectorscopeBytes: number, otherBytes: number}} [historyWrites] Windows dev host only. Successful history file writes since process start.
 * @property {number} sentFrames frames successfully handed to the primary WebView this session
 * @property {number} droppedFrames frames discarded because the WebView backlog reached its cap
 * @property {number} audioDroppedChunks audio chunks dropped before analysis this session
 * @property {number} currentInflightFrames sent frames not yet acknowledged by the WebView
 * @property {number} maxInflightFrames highest in-flight count observed this session
 * @property {number} inflightLimit backlog cap at which new UI frames are dropped
 * @property {{rustLiveBytes: number, heapAllocatedBytes: number|null, heapCommittedBytes: number|null, timelineBufferBytes: number|null, spectrumBufferBytes: number|null}} [memory] Windows dev host only. Measurements overlap.
 * @property {{invalidTimestamps: number, ingressQueueRejected: number, timelineOverflow: number, lateFrames: number, analysisQueueRejected: number}} [mixDrops] Mix loss counters by capture stage
 */

/**
 * @typedef {object} SpectrumAnalysisRequest
 * @property {string} key
 * @property {{ type: "pair"; x: number; y: number } | { type: "single"; ch: number }} channel
 * @property {string} view
 * @property {number} speedPercent
 * @property {string} octaveSmoothing
 */

/**
 * @typedef {object} VectorscopeAnalysisRequest
 * @property {string} key
 * @property {number} x
 * @property {number} y
 */

/**
 * @typedef {object} StereoMapAnalysisRequest
 * @property {string} key
 * @property {{ first: number; second: number }} pair
 * @property {number} speedPercent
 * @property {string} octaveSmoothing
 */

/**
 * @typedef {object} AnalysisRequests
 * @property {SpectrumAnalysisRequest[]} spectrum
 * @property {VectorscopeAnalysisRequest[]} vectorscope
 * @property {StereoMapAnalysisRequest[]} stereoMap
 * @property {boolean} [spatialFrequency]
 * @property {boolean} spectralWaveform
 */

export {};
