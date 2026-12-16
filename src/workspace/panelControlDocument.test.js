import { describe, expect, it } from "vitest";
import { readPublicPanelControls } from "./panelControlDocument.js";

describe("readPublicPanelControls", () => {
  it("returns the complete Level Meter control document", () => {
    expect(
      readPublicPanelControls("levelMeter", {
        levelMeterMode: "shortTerm",
        levelMeterPlaybackMax: true,
        levelMeterValueMarker: true,
        levelMeterTpMaxMarker: false,
        levelMeterBarColors: "levelZones",
        levelMeterYMinDb: -48,
        levelMeterYMaxDb: -6,
        loudnessYMinDb: -36,
        loudnessYMaxDb: -12,
        levelMeterPeakWarningDb: -12,
        levelMeterRmsCriticalDb: -6,
      })
    ).toEqual({
      mode: "shortTerm",
      orientation: "bottom-to-top",
      playbackMax: true,
      readoutByMode: {},
      release: "medium",
      maxHold: "off",
      axisMarkerByMode: {},
      floatingValue: true,
      tpMaxMarker: false,
      barColors: "levelZones",
      levelRangeDbfs: { min: -48, max: -6 },
      loudnessRangeLufs: { min: -36, max: -12 },
      peakThresholdsDbfs: { warning: -12, critical: -1 },
      rmsThresholdsDbfs: { warning: -18, critical: -6 },
    });
  });

  it("returns the complete Vectorscope control document", () => {
    expect(
      readPublicPanelControls("vectorscope", {
        vectorscopePair: { x: 2, y: 5 },
        vectorscopeMode: "polarLevel",
        vectorscopePolarSamplePersistenceMs: 650,
        vectorscopePolarLevelMaxHold: "hold",
      })
    ).toEqual({
      channelPair: { x: 2, y: 5 },
      mode: "polarLevel",
      persistenceMs: 650,
      maxHold: "hold",
    });
  });

  it("returns the complete Spectrum control document", () => {
    expect(
      readPublicPanelControls("spectrum", {
        spectrumChannel: { type: "single", ch: 3 },
        spectrumView: "lr",
        spectrumMaxHold: "hold",
        spectrumPeakMarkers: true,
        spectrumSpeedPercent: 70,
        spectrumTiltDbPerOctave: 4.5,
        spectrumOctaveSmoothing: "1/6",
        spectrumYMinDb: -72,
        spectrumYMaxDb: -6,
      })
    ).toEqual({
      channel: { type: "single", ch: 3 },
      view: "lr",
      maxHold: "hold",
      peakMarkers: true,
      speedPercent: 70,
      tiltDbPerOctave: 4.5,
      octaveSmoothing: "1/6",
      grid: false,
      levelRangeDb: { min: -72, max: -6 },
    });
  });

  it("returns the complete Spectrogram control document", () => {
    expect(
      readPublicPanelControls("spectrogram", {
        spectrumChannel: { type: "pair", x: 2, y: 3 },
        spectrogramMode: "surface",
        spectrumTiltDbPerOctave: 2.25,
        spectrumOctaveSmoothing: "1/3",
        spectrogramDbFloor: -66,
        spectrogram3dAzimuthDeg: 210,
        spectrogram3dElevationDeg: 45,
        spectrogram3dHeightGain: 1.5,
        spectrogram3dColorize: false,
        spectrogram3dFloor: false,
      })
    ).toEqual({
      channel: { type: "pair", x: 2, y: 3 },
      mode: "surface",
      orientation: "right-to-left",
      tiltDbPerOctave: 2.25,
      octaveSmoothing: "1/3",
      dbFloor: -66,
      threeD: {
        azimuthDeg: 210,
        elevationDeg: 45,
        heightScale: 1.5,
        colorize: false,
        grid: false,
      },
    });
  });

  it("returns the complete Stereo Map control document", () => {
    expect(
      readPublicPanelControls("stereo-map", {
        stereoMapMode: "msRatioDb",
        stereoMapPair: { x: 1, y: 4 },
        stereoMapMaxHold: "hold",
        stereoMapSpeedPercent: 80,
        stereoMapEnergyFadePercent: 65,
        stereoMapColorBlendPercent: 35,
        stereoMapOctaveSmoothing: "off",
        stereoMapMonoLossYMinDb: -30,
        stereoMapMsRatioYMinDb: -36,
        stereoMapMsRatioYMaxDb: 18,
      })
    ).toEqual({
      mode: "msRatioDb",
      channelPair: { x: 1, y: 4 },
      maxHold: "hold",
      speedPercent: 80,
      energyFadePercent: 65,
      colorBlendPercent: 35,
      octaveSmoothing: "off",
      grid: false,
      monoLossFloorDb: -30,
      msRatioRangeDb: { min: -36, max: 18 },
    });
  });

  it("returns the complete Waveform control document", () => {
    expect(
      readPublicPanelControls("waveform", {
        waveformFrequencyColor: true,
        waveformLowMidSplitHz: 300,
        waveformMidHighSplitHz: 3000,
        waveformAmplitudeRangeDbfs: -12,
        waveformCentroid: true,
      })
    ).toEqual({
      orientation: "right-to-left",
      frequencyColor: true,
      frequencyBandsHz: { lowMid: 300, midHigh: 3000 },
      amplitudeRangeDbfs: -12,
      centroid: true,
    });
  });

  it("sorts visible Stats metrics by the public metric order", () => {
    expect(
      readPublicPanelControls("stats", {
        statsVisibleIds: ["momentary", "truePeak", "lra"],
        statsOrder: [
          "truePeak",
          "lra",
          "momentary",
          "shortTerm",
          "integrated",
          "momentaryMax",
          "shortTermMax",
          "psr",
          "plr",
          "dialogueCoverage",
          "dialogueIntegrated",
          "dialogueRange",
          "loudnessToDialogueRatio",
          "correlation",
          "sideToMid",
        ],
      })
    ).toEqual({
      metrics: {
        visible: ["truePeak", "lra", "momentary"],
        order: [
          "truePeak",
          "lra",
          "momentary",
          "shortTerm",
          "integrated",
          "momentaryMax",
          "shortTermMax",
          "psr",
          "plr",
          "dialogueCoverage",
          "dialogueIntegrated",
          "dialogueRange",
          "loudnessToDialogueRatio",
          "correlation",
          "sideToMid",
        ],
      },
    });
  });

  it("publishes only Loudness layers available under the active Profile", () => {
    const controls = {
      loudnessHistoryVisibleLayerIds: ["ref", "shortTerm", "momentary"],
      loudnessYMinDb: -48,
      loudnessYMaxDb: -6,
    };

    expect(readPublicPanelControls("loudness", controls, { hasLoudnessReference: true })).toEqual({
      orientation: "right-to-left",
      layers: ["momentary", "shortTerm", "reference"],
      grid: false,
      loudnessRangeLufs: { min: -48, max: -6 },
    });
    expect(readPublicPanelControls("loudness", controls, { hasLoudnessReference: false })).toEqual({
      orientation: "right-to-left",
      layers: ["momentary", "shortTerm"],
      grid: false,
      loudnessRangeLufs: { min: -48, max: -6 },
    });
  });
});
