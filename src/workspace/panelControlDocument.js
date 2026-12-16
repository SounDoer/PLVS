import { normalizePanelControls } from "../lib/panelControls.js";

/**
 * @param {string} moduleId
 */
export function readPublicPanelControls(moduleId, panelControls, context = {}) {
  const controls = normalizePanelControls(panelControls);

  if (moduleId === "levelMeter") {
    return {
      mode: controls.levelMeterMode,
      maxHold: controls.levelMeterMaxHold,
      release: controls.levelMeterRelease,
      orientation: controls.levelMeterOrientation,
      playbackMax: controls.levelMeterPlaybackMax,
      floatingValue: controls.levelMeterValueMarker,
      tpMaxMarker: controls.levelMeterTpMaxMarker,
      readoutByMode: controls.levelMeterReadoutByMode,
      axisMarkerByMode: controls.levelMeterAxisMarkerByMode,
      barColors: controls.levelMeterBarColors,
      peakThresholdsDbfs: {
        warning: controls.levelMeterPeakWarningDb,
        critical: controls.levelMeterPeakCriticalDb,
      },
      rmsThresholdsDbfs: {
        warning: controls.levelMeterRmsWarningDb,
        critical: controls.levelMeterRmsCriticalDb,
      },
      levelRangeDbfs: {
        min: controls.levelMeterYMinDb,
        max: controls.levelMeterYMaxDb,
      },
      loudnessRangeLufs: {
        min: controls.loudnessYMinDb,
        max: controls.loudnessYMaxDb,
      },
    };
  }

  if (moduleId === "vectorscope") {
    return {
      channelPair: controls.vectorscopePair,
      mode: controls.vectorscopeMode,
      persistenceMs: controls.vectorscopePolarSamplePersistenceMs,
      maxHold: controls.vectorscopePolarLevelMaxHold,
    };
  }

  if (moduleId === "spectrum") {
    return {
      channel: controls.spectrumChannel,
      view: controls.spectrumView,
      maxHold: controls.spectrumMaxHold,
      peakMarkers: controls.spectrumPeakMarkers,
      grid: controls.spectrumGrid,
      speedPercent: controls.spectrumSpeedPercent,
      tiltDbPerOctave: controls.spectrumTiltDbPerOctave,
      octaveSmoothing: controls.spectrumOctaveSmoothing,
      levelRangeDb: { min: controls.spectrumYMinDb, max: controls.spectrumYMaxDb },
    };
  }

  if (moduleId === "spectrogram") {
    return {
      orientation: controls.spectrogramOrientation,
      channel: controls.spectrumChannel,
      mode: controls.spectrogramMode,
      tiltDbPerOctave: controls.spectrumTiltDbPerOctave,
      octaveSmoothing: controls.spectrumOctaveSmoothing,
      dbFloor: controls.spectrogramDbFloor,
      threeD: {
        azimuthDeg: controls.spectrogram3dAzimuthDeg,
        elevationDeg: controls.spectrogram3dElevationDeg,
        heightScale: controls.spectrogram3dHeightGain,
        colorize: controls.spectrogram3dColorize,
        grid: controls.spectrogram3dFloor,
      },
    };
  }

  if (moduleId === "stereo-map") {
    return {
      mode: controls.stereoMapMode,
      channelPair: controls.stereoMapPair,
      maxHold: controls.stereoMapMaxHold,
      speedPercent: controls.stereoMapSpeedPercent,
      octaveSmoothing: controls.stereoMapOctaveSmoothing,
      energyFadePercent: controls.stereoMapEnergyFadePercent,
      colorBlendPercent: controls.stereoMapColorBlendPercent,
      monoLossFloorDb: controls.stereoMapMonoLossYMinDb,
      msRatioRangeDb: {
        min: controls.stereoMapMsRatioYMinDb,
        max: controls.stereoMapMsRatioYMaxDb,
      },
      grid: controls.stereoMapGrid,
    };
  }

  if (moduleId === "waveform") {
    return {
      orientation: controls.waveformOrientation,
      frequencyColor: controls.waveformFrequencyColor,
      frequencyBandsHz: {
        lowMid: controls.waveformLowMidSplitHz,
        midHigh: controls.waveformMidHighSplitHz,
      },
      amplitudeRangeDbfs: controls.waveformAmplitudeRangeDbfs,
      centroid: controls.waveformCentroid,
    };
  }

  if (moduleId === "stats") {
    const visible = new Set(controls.statsVisibleIds);
    return {
      metrics: {
        visible: controls.statsOrder.filter((id) => visible.has(id)),
        order: controls.statsOrder,
      },
    };
  }

  if (moduleId === "loudness") {
    const visible = new Set(controls.loudnessHistoryVisibleLayerIds);
    const layers = ["momentary", "shortTerm"]
      .filter((id) => visible.has(id))
      .concat(context.hasLoudnessReference === true && visible.has("ref") ? ["reference"] : []);
    return {
      orientation: controls.loudnessOrientation,
      layers,
      grid: controls.loudnessGrid,
      loudnessRangeLufs: { min: controls.loudnessYMinDb, max: controls.loudnessYMaxDb },
    };
  }

  if (moduleId === "spatial-scope")
    return {
      view: controls.spatialScopeView,
      threeD: {
        azimuthDeg: controls.spatialScopeAzimuthDeg,
        elevationDeg: controls.spatialScopeElevationDeg,
      },
      frequencyBands: controls.spatialScopeFrequencyBands,
      energyCenters: controls.spatialScopeEnergyCenters,
    };
  throw new Error(`Unsupported panel module: ${String(moduleId)}.`);
}
