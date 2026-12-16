/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PANEL_CONTROLS,
  LEVEL_METER_MODE_OPTIONS,
  LOUDNESS_HISTORY_LAYER_OPTIONS,
  SPECTROGRAM_MODE_OPTIONS,
  VECTORSCOPE_MODE_OPTIONS,
  normalizePanelControls,
  panelControlRowFace,
  panelControlUiRows,
} from "./panelControls.js";
import { STATS_OPTIONS } from "./statsCatalog.js";

describe("panelControls", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("restores a legacy Frequency view with the overlay enabled", () => {
    expect(
      normalizePanelControls({ spatialScopeMode: "frequency", spatialScopeView: "layered" })
    ).toMatchObject({
      spatialScopeFrequencyBands: true,
      spatialScopeView: "spatial",
      spatialScopeEnergyCenters: false,
    });
  });

  it("offers the four dialogue stats options but excludes them from defaults", () => {
    const ids = STATS_OPTIONS.map((o) => o.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "dialogueCoverage",
        "dialogueIntegrated",
        "dialogueRange",
        "loudnessToDialogueRatio",
      ])
    );
    expect(DEFAULT_PANEL_CONTROLS.statsVisibleIds).not.toContain("dialogueCoverage");
  });

  it("defines stable stats and layer option ids", () => {
    expect(LEVEL_METER_MODE_OPTIONS.map((o) => o.id)).toEqual([
      "peak",
      "rms",
      "momentary",
      "shortTerm",
    ]);
    expect(STATS_OPTIONS.map((o) => o.id)).toEqual([
      "momentary",
      "shortTerm",
      "integrated",
      "momentaryMax",
      "shortTermMax",
      "lra",
      "psr",
      "plr",
      "dialogueCoverage",
      "dialogueIntegrated",
      "dialogueRange",
      "loudnessToDialogueRatio",
      "truePeak",
      "correlation",
      "sideToMid",
    ]);
    expect(LOUDNESS_HISTORY_LAYER_OPTIONS.map((o) => o.id)).toEqual([
      "momentary",
      "shortTerm",
      "ref",
    ]);
  });

  it("uses plain-language labels for the derived metrics", () => {
    const byId = Object.fromEntries(STATS_OPTIONS.map((o) => [o.id, o.label]));
    expect(byId.lra).toBe("Loudness Range");
    expect(byId.psr).toBe("Short-term Dynamics");
    expect(byId.plr).toBe("Integrated Dynamics");
    expect(byId.dialogueRange).toBe("Dialogue Range");
  });

  it("gives every stats option a non-empty hint", () => {
    for (const opt of STATS_OPTIONS) {
      expect(typeof opt.hint).toBe("string");
      expect(opt.hint.length).toBeGreaterThan(0);
    }
  });

  it("uses the agreed defaults", () => {
    expect(DEFAULT_PANEL_CONTROLS).toEqual({
      levelMeterMode: "peak",
      levelMeterRelease: "medium",
      levelMeterMaxHold: "off",
      levelMeterOrientation: "bottom-to-top",
      loudnessOrientation: "right-to-left",
      waveformOrientation: "right-to-left",
      spectrogramOrientation: "right-to-left",
      levelMeterPlaybackMax: false,
      levelMeterValueMarker: false,
      levelMeterTpMaxMarker: false,
      levelMeterReadoutByMode: {},
      levelMeterAxisMarkerByMode: {},
      levelMeterBarColors: "gradient",
      levelMeterPeakWarningDb: -6,
      levelMeterPeakCriticalDb: -1,
      levelMeterRmsWarningDb: -18,
      levelMeterRmsCriticalDb: -9,
      vectorscopePair: { x: 0, y: 1 },
      spatialScopeFrequencyBands: false,
      spatialScopeEnergyCenters: false,
      spatialScopeView: "layered",
      spatialScopeAzimuthDeg: (0.28 * 180) / Math.PI,
      spatialScopeElevationDeg: (0.52 * 180) / Math.PI,
      vectorscopeMode: "lissajous",
      vectorscopePolarSamplePersistenceMs: 400,
      vectorscopePolarLevelMaxHold: "off",
      spectrumChannel: { type: "pair", x: 0, y: 1 },
      spectrumView: "combined",
      spectrumMaxHold: "off",
      spectrumPeakMarkers: false,
      spectrumSpeedPercent: 25,
      spectrumTiltDbPerOctave: 3,
      spectrumOctaveSmoothing: "off",
      spectrumXMinFreq: 20,
      spectrumXMaxFreq: 20000,
      spectrumYMaxDb: -12,
      spectrumYMinDb: -96,
      spectrogramYMinFreq: 20,
      spectrogramYMaxFreq: 20000,
      spectrogramDbFloor: -84,
      spectrogramMode: "heatmap",
      spectrogram3dColorize: true,
      spectrogram3dHeightGain: 1,
      spectrogram3dAzimuthDeg: 135,
      spectrogram3dElevationDeg: 60,
      spectrogram3dFloor: false,
      loudnessYMinDb: -64,
      loudnessYMaxDb: 0,
      levelMeterYMinDb: -60,
      levelMeterYMaxDb: 3,
      statsVisibleIds: [
        "momentary",
        "shortTerm",
        "integrated",
        "momentaryMax",
        "shortTermMax",
        "lra",
        "psr",
        "plr",
      ],
      statsOrder: [
        "momentary",
        "shortTerm",
        "integrated",
        "momentaryMax",
        "shortTermMax",
        "lra",
        "psr",
        "plr",
        "dialogueCoverage",
        "dialogueIntegrated",
        "dialogueRange",
        "loudnessToDialogueRatio",
        "truePeak",
        "correlation",
        "sideToMid",
      ],
      loudnessHistoryVisibleLayerIds: ["momentary", "shortTerm", "ref"],
      loudnessGrid: false,
      spectrumGrid: false,
      stereoMapMode: "position",
      stereoMapGrid: false,
      stereoMapPair: { x: 0, y: 1 },
      stereoMapMaxHold: "off",
      stereoMapSpeedPercent: 50,
      stereoMapEnergyFadePercent: 75,
      stereoMapColorBlendPercent: 50,
      stereoMapOctaveSmoothing: "1/12",
      stereoMapXMinFreq: 20,
      stereoMapXMaxFreq: 20000,
      stereoMapMonoLossYMinDb: -24,
      stereoMapMsRatioYMinDb: -48,
      stereoMapMsRatioYMaxDb: 24,
      waveformFrequencyColor: false,
      waveformLowMidSplitHz: 200,
      waveformMidHighSplitHz: 2000,
      waveformAmplitudeRangeDbfs: 0,
      waveformCentroid: false,
      historyWindowSec: 60,
      historyOffsetSec: 0,
      linkFrequencyViewport: true,
      linkTimeViewport: true,
    });
  });

  it("drops the dialogue VAD engine, which is now a global setting", () => {
    expect(
      /** @type {Record<string, unknown>} */ (normalizePanelControls({})).dialogueVadEngine
    ).toBeUndefined();
    expect(
      /** @type {Record<string, unknown>} */ (
        normalizePanelControls({ dialogueVadEngine: "silero" })
      ).dialogueVadEngine
    ).toBeUndefined();
    expect(
      /** @type {Record<string, unknown>} */ (DEFAULT_PANEL_CONTROLS).dialogueVadEngine
    ).toBeUndefined();
  });

  it("does not carry a loudness reference: the active Loudness Profile owns it", () => {
    expect(normalizePanelControls({ loudnessReferenceLufs: -14 })).not.toHaveProperty(
      "loudnessReferenceLufs"
    );
  });

  it("defaults statsOrder to the full STATS_CANONICAL_ORDER", () => {
    expect(DEFAULT_PANEL_CONTROLS.statsOrder).toEqual([
      "momentary",
      "shortTerm",
      "integrated",
      "momentaryMax",
      "shortTermMax",
      "lra",
      "psr",
      "plr",
      "dialogueCoverage",
      "dialogueIntegrated",
      "dialogueRange",
      "loudnessToDialogueRatio",
      "truePeak",
      "correlation",
      "sideToMid",
    ]);
  });

  it("normalizes statsOrder: dedupe, drop unknown, backfill missing in default order", () => {
    const result = normalizePanelControls({
      statsOrder: ["psr", "psr", "bogus", "integrated"],
    });
    expect(result.statsOrder).toEqual([
      "psr",
      "integrated",
      "momentary",
      "shortTerm",
      "momentaryMax",
      "shortTermMax",
      "lra",
      "plr",
      "dialogueCoverage",
      "dialogueIntegrated",
      "dialogueRange",
      "loudnessToDialogueRatio",
      "truePeak",
      "correlation",
      "sideToMid",
    ]);
  });

  it("migrates the legacy Dialogue Offset id in visibility and order", () => {
    const result = normalizePanelControls({
      statsVisibleIds: ["dialogueOffset"],
      statsOrder: ["dialogueOffset", "integrated"],
    });

    expect(result.statsVisibleIds).toEqual(["loudnessToDialogueRatio"]);
    expect(result.statsOrder.slice(0, 2)).toEqual(["loudnessToDialogueRatio", "integrated"]);
    expect(result.statsOrder).not.toContain("dialogueOffset");
  });

  it("falls back to default statsOrder when raw is not an array", () => {
    expect(normalizePanelControls({ statsOrder: "nope" }).statsOrder).toEqual(
      DEFAULT_PANEL_CONTROLS.statsOrder
    );
  });

  it("normalizes invalid input without preserving unknown ids", () => {
    expect(
      normalizePanelControls({
        levelMeterMode: "money",
        vectorscopePair: { x: 2, y: "bad" },
        spectrumChannel: { type: "single", ch: 3 },
        statsVisibleIds: ["momentary", "unknown", "momentary"],
        loudnessHistoryVisibleLayerIds: ["ref", "bad", "ref"],
      })
    ).toEqual({
      levelMeterMode: "peak",
      levelMeterRelease: "medium",
      levelMeterMaxHold: "off",
      levelMeterOrientation: "bottom-to-top",
      loudnessOrientation: "right-to-left",
      waveformOrientation: "right-to-left",
      spectrogramOrientation: "right-to-left",
      levelMeterPlaybackMax: false,
      levelMeterValueMarker: false,
      levelMeterTpMaxMarker: false,
      levelMeterReadoutByMode: {},
      levelMeterAxisMarkerByMode: {},
      levelMeterBarColors: "gradient",
      levelMeterPeakWarningDb: -6,
      levelMeterPeakCriticalDb: -1,
      levelMeterRmsWarningDb: -18,
      levelMeterRmsCriticalDb: -9,
      vectorscopePair: { x: 0, y: 1 },
      spatialScopeFrequencyBands: false,
      spatialScopeEnergyCenters: false,
      spatialScopeView: "layered",
      spatialScopeAzimuthDeg: (0.28 * 180) / Math.PI,
      spatialScopeElevationDeg: (0.52 * 180) / Math.PI,
      vectorscopeMode: "lissajous",
      vectorscopePolarSamplePersistenceMs: 400,
      vectorscopePolarLevelMaxHold: "off",
      spectrumChannel: { type: "single", ch: 3 },
      spectrumView: "combined",
      spectrumMaxHold: "off",
      spectrumPeakMarkers: false,
      spectrumSpeedPercent: 25,
      spectrumTiltDbPerOctave: 3,
      spectrumOctaveSmoothing: "off",
      spectrumXMinFreq: 20,
      spectrumXMaxFreq: 20000,
      spectrumYMaxDb: -12,
      spectrumYMinDb: -96,
      spectrogramYMinFreq: 20,
      spectrogramYMaxFreq: 20000,
      spectrogramDbFloor: -84,
      spectrogramMode: "heatmap",
      spectrogram3dColorize: true,
      spectrogram3dHeightGain: 1,
      spectrogram3dAzimuthDeg: 135,
      spectrogram3dElevationDeg: 60,
      spectrogram3dFloor: false,
      loudnessYMinDb: -64,
      loudnessYMaxDb: 0,
      levelMeterYMinDb: -60,
      levelMeterYMaxDb: 3,
      statsVisibleIds: ["momentary"],
      statsOrder: DEFAULT_PANEL_CONTROLS.statsOrder,
      loudnessHistoryVisibleLayerIds: ["ref"],
      loudnessGrid: false,
      spectrumGrid: false,
      stereoMapMode: "position",
      stereoMapGrid: false,
      stereoMapPair: { x: 0, y: 1 },
      stereoMapMaxHold: "off",
      stereoMapSpeedPercent: 50,
      stereoMapEnergyFadePercent: 75,
      stereoMapColorBlendPercent: 50,
      stereoMapOctaveSmoothing: "1/12",
      stereoMapXMinFreq: 20,
      stereoMapXMaxFreq: 20000,
      stereoMapMonoLossYMinDb: -24,
      stereoMapMsRatioYMinDb: -48,
      stereoMapMsRatioYMaxDb: 24,
      waveformFrequencyColor: false,
      waveformLowMidSplitHz: 200,
      waveformMidHighSplitHz: 2000,
      waveformAmplitudeRangeDbfs: 0,
      waveformCentroid: false,
      historyWindowSec: 60,
      historyOffsetSec: 0,
      linkFrequencyViewport: true,
      linkTimeViewport: true,
    });
  });

  it("normalizes level meter mode", () => {
    expect(normalizePanelControls({ levelMeterMode: "momentary" }).levelMeterMode).toBe(
      "momentary"
    );
    expect(normalizePanelControls({ levelMeterMode: "shortTerm" }).levelMeterMode).toBe(
      "shortTerm"
    );
    expect(normalizePanelControls({ levelMeterMode: "rms" }).levelMeterMode).toBe("rms");
    expect(normalizePanelControls({}).levelMeterMode).toBe("peak");
    expect(normalizePanelControls({ levelMeterMode: "integrated" }).levelMeterMode).toBe("peak");
  });

  it("normalizes the level meter value marker toggle", () => {
    expect(normalizePanelControls({}).levelMeterValueMarker).toBe(false);
    expect(normalizePanelControls({ levelMeterValueMarker: true }).levelMeterValueMarker).toBe(
      true
    );
    expect(normalizePanelControls({ levelMeterValueMarker: false }).levelMeterValueMarker).toBe(
      false
    );
    expect(normalizePanelControls({ levelMeterValueMarker: "yes" }).levelMeterValueMarker).toBe(
      false
    );
  });

  it("normalizes the level meter playback max toggle", () => {
    expect(normalizePanelControls({}).levelMeterPlaybackMax).toBe(false);
    expect(normalizePanelControls({ levelMeterPlaybackMax: true }).levelMeterPlaybackMax).toBe(
      true
    );
    expect(normalizePanelControls({ levelMeterPlaybackMax: false }).levelMeterPlaybackMax).toBe(
      false
    );
    expect(normalizePanelControls({ levelMeterPlaybackMax: "yes" }).levelMeterPlaybackMax).toBe(
      false
    );
  });

  it("normalizes the level meter TP Max marker toggle", () => {
    expect(normalizePanelControls({}).levelMeterTpMaxMarker).toBe(false);
    expect(normalizePanelControls({ levelMeterTpMaxMarker: true }).levelMeterTpMaxMarker).toBe(
      true
    );
    expect(normalizePanelControls({ levelMeterTpMaxMarker: false }).levelMeterTpMaxMarker).toBe(
      false
    );
    expect(normalizePanelControls({ levelMeterTpMaxMarker: "yes" }).levelMeterTpMaxMarker).toBe(
      false
    );
  });

  it("drops removed vectorscope display toggles", () => {
    const normalized = normalizePanelControls({
      vectorscopeTraceHold: true,
      vectorscopeEnergyCross: true,
    });

    expect(DEFAULT_PANEL_CONTROLS).not.toHaveProperty("vectorscopeTraceHold");
    expect(DEFAULT_PANEL_CONTROLS).not.toHaveProperty("vectorscopeEnergyCross");
    expect(normalized).not.toHaveProperty("vectorscopeTraceHold");
    expect(normalized).not.toHaveProperty("vectorscopeEnergyCross");
  });

  it("normalizes vectorscope display controls", () => {
    expect(VECTORSCOPE_MODE_OPTIONS.map((option) => option.id)).toEqual([
      "lissajous",
      "polarSample",
      "polarLevel",
    ]);
    expect(normalizePanelControls({}).vectorscopeMode).toBe("lissajous");
    expect(normalizePanelControls({ vectorscopeMode: "polarSample" }).vectorscopeMode).toBe(
      "polarSample"
    );
    expect(normalizePanelControls({ vectorscopeMode: "polarLevel" }).vectorscopeMode).toBe(
      "polarLevel"
    );
    expect(normalizePanelControls({ vectorscopeMode: "unknown" }).vectorscopeMode).toBe(
      "lissajous"
    );
    expect(
      normalizePanelControls({ vectorscopePolarSamplePersistenceMs: -1 })
        .vectorscopePolarSamplePersistenceMs
    ).toBe(0);
    expect(
      normalizePanelControls({ vectorscopePolarSamplePersistenceMs: 1001 })
        .vectorscopePolarSamplePersistenceMs
    ).toBe(1000);
    expect(
      normalizePanelControls({ vectorscopePolarSamplePersistenceMs: 650 })
        .vectorscopePolarSamplePersistenceMs
    ).toBe(650);
    expect(normalizePanelControls({ vectorscopePolarLevelMaxHold: "hold" })).toHaveProperty(
      "vectorscopePolarLevelMaxHold",
      "hold"
    );
    expect(normalizePanelControls({ vectorscopePolarLevelMaxHold: "yes" })).toHaveProperty(
      "vectorscopePolarLevelMaxHold",
      "off"
    );
  });

  it("reads the legacy vectorscopePolarLevelPeakHold key as a fallback", () => {
    expect(normalizePanelControls({ vectorscopePolarLevelPeakHold: true })).toHaveProperty(
      "vectorscopePolarLevelMaxHold",
      "hold"
    );
  });
});

describe("spectrumView normalization", () => {
  it("defaults to combined", () => {
    expect(normalizePanelControls({}).spectrumView).toBe("combined");
    expect(DEFAULT_PANEL_CONTROLS.spectrumView).toBe("combined");
  });
  it("keeps valid values", () => {
    expect(normalizePanelControls({ spectrumView: "ms" }).spectrumView).toBe("ms");
    expect(normalizePanelControls({ spectrumView: "lr" }).spectrumView).toBe("lr");
  });
  it("falls back on garbage", () => {
    expect(normalizePanelControls({ spectrumView: "xyz" }).spectrumView).toBe("combined");
  });
});

describe("spectrumMaxHold normalization", () => {
  it("defaults to off", () => {
    expect(normalizePanelControls({}).spectrumMaxHold).toBe("off");
    expect(DEFAULT_PANEL_CONTROLS.spectrumMaxHold).toBe("off");
  });

  it("keeps every mode id", () => {
    for (const mode of ["off", "decay", "hold"]) {
      expect(normalizePanelControls({ spectrumMaxHold: mode }).spectrumMaxHold).toBe(mode);
    }
  });

  it("falls back to off for an unknown value", () => {
    expect(normalizePanelControls({ spectrumMaxHold: "peak" }).spectrumMaxHold).toBe("off");
    expect(normalizePanelControls({ spectrumMaxMode: true }).spectrumMaxHold).toBe("off");
  });

  it("reads the switches this control replaced", () => {
    expect(normalizePanelControls({ spectrumMaxDecay: true }).spectrumMaxHold).toBe("decay");
    expect(normalizePanelControls({ spectrumMaxHold: true }).spectrumMaxHold).toBe("decay");
    expect(normalizePanelControls({ spectrumPeakHold: true }).spectrumMaxHold).toBe("decay");
    expect(normalizePanelControls({ spectrumMaxHoldTrace: true }).spectrumMaxHold).toBe("hold");
  });

  it("prefers Decay when a stored record carries both switches", () => {
    expect(
      normalizePanelControls({ spectrumMaxDecay: true, spectrumMaxHoldTrace: true }).spectrumMaxHold
    ).toBe("decay");
  });

  it("drops the switches it replaced from the normalized record", () => {
    const controls = normalizePanelControls({ spectrumMaxDecay: true });

    expect(controls).not.toHaveProperty("spectrumMaxDecay");
    expect(controls).not.toHaveProperty("spectrumMaxHoldTrace");
    expect(controls).not.toHaveProperty("spectrumPeakHold");
    expect(controls.spectrumMaxHold).toBe("decay");
  });
});

describe("spectrum display controls normalization", () => {
  it("defaults to the current display behavior", () => {
    expect(normalizePanelControls({}).spectrumSpeedPercent).toBe(25);
    expect(DEFAULT_PANEL_CONTROLS.spectrumSpeedPercent).toBe(25);
    expect(normalizePanelControls({}).spectrumTiltDbPerOctave).toBe(3);
    expect(DEFAULT_PANEL_CONTROLS.spectrumTiltDbPerOctave).toBe(3);
    expect(normalizePanelControls({}).spectrumYMaxDb).toBe(-12);
    expect(DEFAULT_PANEL_CONTROLS.spectrumYMaxDb).toBe(-12);
    expect(normalizePanelControls({}).spectrumYMinDb).toBe(-96);
    expect(DEFAULT_PANEL_CONTROLS.spectrumYMinDb).toBe(-96);
    expect(normalizePanelControls({}).spectrumXMinFreq).toBe(20);
    expect(normalizePanelControls({}).spectrumXMaxFreq).toBe(20000);
    expect(normalizePanelControls({}).spectrogramYMinFreq).toBe(20);
    expect(normalizePanelControls({}).spectrogramYMaxFreq).toBe(20000);
    expect(normalizePanelControls({}).loudnessYMinDb).toBe(-64);
    expect(normalizePanelControls({}).loudnessYMaxDb).toBe(0);
    expect(normalizePanelControls({}).levelMeterYMinDb).toBe(-60);
    expect(normalizePanelControls({}).levelMeterYMaxDb).toBe(3);
  });

  it("keeps peak markers off by default and normalizes non-booleans", () => {
    expect(normalizePanelControls({}).spectrumPeakMarkers).toBe(false);
    expect(normalizePanelControls({ spectrumPeakMarkers: true }).spectrumPeakMarkers).toBe(true);
    expect(normalizePanelControls({ spectrumPeakMarkers: "yes" }).spectrumPeakMarkers).toBe(false);
  });

  it("reads Max from presets written under the old max hold key", () => {
    expect(normalizePanelControls({ spectrumMaxHold: true }).spectrumMaxHold).toBe("decay");
    // A stored `false` is a real value: `??` must not mistake it for an absent key.
    expect(normalizePanelControls({ spectrumMaxHold: false }).spectrumMaxHold).toBe("off");
    // An explicitly stored mode wins over any switch a preset also carries.
    expect(
      normalizePanelControls({ spectrumMaxMode: "off", spectrumMaxHold: true }).spectrumMaxHold
    ).toBe("off");
  });

  it("reads spectrumSpeedPercent from presets written under the old smoothing key", () => {
    expect(normalizePanelControls({ spectrumSmoothingPercent: 80 }).spectrumSpeedPercent).toBe(80);
    // A stored 0 must survive: `??` falls through only on null/undefined, never on a falsy 0.
    expect(normalizePanelControls({ spectrumSmoothingPercent: 0 }).spectrumSpeedPercent).toBe(0);
    // The new key wins when a preset somehow carries both.
    expect(
      normalizePanelControls({ spectrumSpeedPercent: 10, spectrumSmoothingPercent: 90 })
        .spectrumSpeedPercent
    ).toBe(10);
  });

  it("clamps speed to 0..100 percent", () => {
    expect(normalizePanelControls({ spectrumSpeedPercent: -1 }).spectrumSpeedPercent).toBe(0);
    expect(normalizePanelControls({ spectrumSpeedPercent: 101 }).spectrumSpeedPercent).toBe(100);
    expect(normalizePanelControls({ spectrumSpeedPercent: 42 }).spectrumSpeedPercent).toBe(42);
    expect(normalizePanelControls({ spectrumSpeedPercent: "75" }).spectrumSpeedPercent).toBe(25);
  });

  it("clamps tilt to 0..6 dB per octave", () => {
    expect(normalizePanelControls({ spectrumTiltDbPerOctave: -1 }).spectrumTiltDbPerOctave).toBe(0);
    expect(normalizePanelControls({ spectrumTiltDbPerOctave: 7 }).spectrumTiltDbPerOctave).toBe(6);
    expect(normalizePanelControls({ spectrumTiltDbPerOctave: 4.25 }).spectrumTiltDbPerOctave).toBe(
      4.25
    );
    expect(normalizePanelControls({ spectrumTiltDbPerOctave: "4.5" }).spectrumTiltDbPerOctave).toBe(
      3
    );
  });

  it("clamps Y-axis display range controls", () => {
    expect(normalizePanelControls({ spectrumYMaxDb: -60 }).spectrumYMaxDb).toBe(-60);
    expect(normalizePanelControls({ spectrumYMaxDb: 6 }).spectrumYMaxDb).toBe(0);
    expect(normalizePanelControls({ spectrumYMaxDb: -24 }).spectrumYMaxDb).toBe(-24);
    expect(normalizePanelControls({ spectrumYMaxDb: "-12" }).spectrumYMaxDb).toBe(-12);
    expect(normalizePanelControls({ spectrumYMinDb: -200 }).spectrumYMinDb).toBe(-120);
    expect(normalizePanelControls({ spectrumYMinDb: 6 }).spectrumYMinDb).toBe(-12);
    expect(normalizePanelControls({ spectrumYMinDb: -72 }).spectrumYMinDb).toBe(-72);
    expect(normalizePanelControls({ spectrumYMinDb: "-96" }).spectrumYMinDb).toBe(-96);
    expect(
      normalizePanelControls({ spectrumYMaxDb: -24, spectrumYRangeDb: 60 }).spectrumYMinDb
    ).toBe(-84);
    expect(
      normalizePanelControls({ spectrumXMinFreq: 1000, spectrumXMaxFreq: 4000 })
    ).toMatchObject({
      spectrumXMinFreq: 1000,
      spectrumXMaxFreq: 4000,
    });
  });
});

describe("stereo map panel controls normalization", () => {
  it("defaults to Position, the Vectorscope pair fallback, Hold off, and 1/12 oct smoothing", () => {
    const result = normalizePanelControls({});
    expect(result.stereoMapMode).toBe("position");
    expect(result.stereoMapPair).toEqual({ x: 0, y: 1 });
    expect(result.stereoMapMaxHold).toBe("off");
    expect(result.stereoMapSpeedPercent).toBe(50);
    expect(result.stereoMapEnergyFadePercent).toBe(75);
    expect(result.stereoMapColorBlendPercent).toBe(50);
    expect(result.stereoMapOctaveSmoothing).toBe("1/12");
    expect(result.stereoMapXMinFreq).toBe(20);
    expect(result.stereoMapXMaxFreq).toBe(20000);
    expect(result.stereoMapMonoLossYMinDb).toBe(-24);
    expect(result.stereoMapMsRatioYMinDb).toBe(-48);
    expect(result.stereoMapMsRatioYMaxDb).toBe(24);
  });

  it("accepts every Stereo Map mode", () => {
    for (const mode of ["position", "correlation", "monoLossDb", "msRatioDb"]) {
      expect(normalizePanelControls({ stereoMapMode: mode }).stereoMapMode).toBe(mode);
    }
  });

  it("falls back to Position for an unknown or legacy mode value", () => {
    expect(normalizePanelControls({ stereoMapMode: "width" }).stereoMapMode).toBe("position");
    expect(normalizePanelControls({ stereoMapMode: "" }).stereoMapMode).toBe("position");
    expect(normalizePanelControls({ stereoMapMode: null }).stereoMapMode).toBe("position");
  });

  it("normalizes a valid stereoMapPair, using {x, y} like every other channel pair", () => {
    expect(normalizePanelControls({ stereoMapPair: { x: 2, y: 4 } }).stereoMapPair).toEqual({
      x: 2,
      y: 4,
    });
  });

  it("reads a pair stored in the older {first, second} shape", () => {
    expect(
      normalizePanelControls({ stereoMapPair: { first: 2, second: 4 } }).stereoMapPair
    ).toEqual({ x: 2, y: 4 });
  });

  it("falls back to the default pair for a malformed stereoMapPair", () => {
    expect(
      normalizePanelControls({ stereoMapPair: { first: 2, second: "bad" } }).stereoMapPair
    ).toEqual({ x: 0, y: 1 });
    expect(normalizePanelControls({ stereoMapPair: { x: 2, y: "bad" } }).stereoMapPair).toEqual({
      x: 0,
      y: 1,
    });
    expect(normalizePanelControls({ stereoMapPair: null }).stereoMapPair).toEqual({ x: 0, y: 1 });
  });

  it("normalizes the Hold toggle", () => {
    expect(normalizePanelControls({ stereoMapMaxHold: "hold" }).stereoMapMaxHold).toBe("hold");
    expect(normalizePanelControls({ stereoMapMaxHold: "off" }).stereoMapMaxHold).toBe("off");
    expect(normalizePanelControls({ stereoMapMaxHold: "yes" }).stereoMapMaxHold).toBe("off");
  });

  it("clamps Speed to 0..100 percent, same convention as Spectrum", () => {
    expect(normalizePanelControls({ stereoMapSpeedPercent: -1 }).stereoMapSpeedPercent).toBe(0);
    expect(normalizePanelControls({ stereoMapSpeedPercent: 101 }).stereoMapSpeedPercent).toBe(100);
    expect(normalizePanelControls({ stereoMapSpeedPercent: 60 }).stereoMapSpeedPercent).toBe(60);
    expect(normalizePanelControls({ stereoMapSpeedPercent: "75" }).stereoMapSpeedPercent).toBe(50);
  });

  it("clamps Energy Fade Strength to 0..100 percent", () => {
    expect(
      normalizePanelControls({ stereoMapEnergyFadePercent: -1 }).stereoMapEnergyFadePercent
    ).toBe(0);
    expect(
      normalizePanelControls({ stereoMapEnergyFadePercent: 101 }).stereoMapEnergyFadePercent
    ).toBe(100);
    expect(
      normalizePanelControls({ stereoMapEnergyFadePercent: 62 }).stereoMapEnergyFadePercent
    ).toBe(62);
  });

  it("clamps Color Blend to 0..100 percent", () => {
    expect(
      normalizePanelControls({ stereoMapColorBlendPercent: -1 }).stereoMapColorBlendPercent
    ).toBe(0);
    expect(
      normalizePanelControls({ stereoMapColorBlendPercent: 101 }).stereoMapColorBlendPercent
    ).toBe(100);
    expect(
      normalizePanelControls({ stereoMapColorBlendPercent: 35 }).stereoMapColorBlendPercent
    ).toBe(35);
  });

  it("accepts every Spectrum octave-smoothing option and falls back to 1/12 oct otherwise", () => {
    for (const id of ["off", "1/12", "1/6", "1/3"]) {
      expect(
        normalizePanelControls({ stereoMapOctaveSmoothing: id }).stereoMapOctaveSmoothing
      ).toBe(id);
    }
    expect(
      normalizePanelControls({ stereoMapOctaveSmoothing: "1/24" }).stereoMapOctaveSmoothing
    ).toBe("1/12");
  });

  it("clamps the X range to 20 Hz..20 kHz with a minimum one-octave span", () => {
    expect(
      normalizePanelControls({ stereoMapXMinFreq: 1000, stereoMapXMaxFreq: 4000 })
    ).toMatchObject({ stereoMapXMinFreq: 1000, stereoMapXMaxFreq: 4000 });
    expect(normalizePanelControls({ stereoMapXMinFreq: 5 }).stereoMapXMinFreq).toBe(20);
    expect(normalizePanelControls({ stereoMapXMaxFreq: 30000 }).stereoMapXMaxFreq).toBe(20000);
  });

  it("clamps the Mono Loss lower bound to -60..-6 dB, defaulting to -24 dB", () => {
    expect(normalizePanelControls({}).stereoMapMonoLossYMinDb).toBe(-24);
    expect(normalizePanelControls({ stereoMapMonoLossYMinDb: -12 }).stereoMapMonoLossYMinDb).toBe(
      -12
    );
    expect(normalizePanelControls({ stereoMapMonoLossYMinDb: -90 }).stereoMapMonoLossYMinDb).toBe(
      -60
    );
    expect(normalizePanelControls({ stereoMapMonoLossYMinDb: 0 }).stereoMapMonoLossYMinDb).toBe(-6);
  });

  it("clamps the M/S Ratio range to -96..+48 dB and keeps 0 dB inside it", () => {
    expect(
      normalizePanelControls({ stereoMapMsRatioYMinDb: -96, stereoMapMsRatioYMaxDb: 48 })
    ).toMatchObject({ stereoMapMsRatioYMinDb: -96, stereoMapMsRatioYMaxDb: 48 });
    // A lower bound pushed above zero snaps to zero rather than being repaired against the other bound.
    expect(
      normalizePanelControls({ stereoMapMsRatioYMinDb: 10, stereoMapMsRatioYMaxDb: 20 })
        .stereoMapMsRatioYMinDb
    ).toBe(0);
    expect(
      normalizePanelControls({ stereoMapMsRatioYMinDb: -20, stereoMapMsRatioYMaxDb: -10 })
        .stereoMapMsRatioYMaxDb
    ).toBe(0);
    expect(normalizePanelControls({ stereoMapMsRatioYMinDb: -200 }).stereoMapMsRatioYMinDb).toBe(
      -96
    );
    expect(normalizePanelControls({ stereoMapMsRatioYMaxDb: 200 }).stereoMapMsRatioYMaxDb).toBe(48);
  });

  it("round-trips through normalization without drifting (preset save/apply idempotence)", () => {
    const once = normalizePanelControls({
      stereoMapMode: "msRatioDb",
      stereoMapPair: { x: 2, y: 5 },
      stereoMapMaxHold: "hold",
      stereoMapSpeedPercent: 60,
      stereoMapEnergyFadePercent: 65,
      stereoMapColorBlendPercent: 35,
      stereoMapOctaveSmoothing: "1/6",
      stereoMapXMinFreq: 100,
      stereoMapXMaxFreq: 8000,
      stereoMapMonoLossYMinDb: -40,
      stereoMapMsRatioYMinDb: -30,
      stereoMapMsRatioYMaxDb: 30,
    });
    const twice = normalizePanelControls(once);
    expect(twice).toEqual(once);
  });
});

describe("spectrogramDbFloor normalization", () => {
  it("defaults to SPECTROGRAM_DB_MIN", () => {
    expect(normalizePanelControls({}).spectrogramDbFloor).toBe(-84);
    expect(DEFAULT_PANEL_CONTROLS.spectrogramDbFloor).toBe(-84);
  });

  it("clamps to -96..-12", () => {
    expect(normalizePanelControls({ spectrogramDbFloor: -200 }).spectrogramDbFloor).toBe(-96);
    expect(normalizePanelControls({ spectrogramDbFloor: 0 }).spectrogramDbFloor).toBe(-12);
    expect(normalizePanelControls({ spectrogramDbFloor: -50 }).spectrogramDbFloor).toBe(-50);
  });

  it("falls back to the default on non-numbers", () => {
    expect(normalizePanelControls({ spectrogramDbFloor: "loud" }).spectrogramDbFloor).toBe(-84);
  });
});

describe("spectrogram 3D controls", () => {
  it("defaults to the 2D view with a colorized mesh", () => {
    const c = normalizePanelControls({});
    expect(c.spectrogramMode).toBe("heatmap");
    expect(c.spectrogram3dColorize).toBe(true);
    expect(c.spectrogram3dHeightGain).toBe(1);
    expect(c.spectrogram3dAzimuthDeg).toBe(135);
    expect(c.spectrogram3dElevationDeg).toBe(60);
  });

  it("clamps height gain and elevation, and wraps azimuth", () => {
    expect(normalizePanelControls({ spectrogram3dHeightGain: 99 }).spectrogram3dHeightGain).toBe(3);
    expect(normalizePanelControls({ spectrogram3dHeightGain: 0 }).spectrogram3dHeightGain).toBe(
      0.3
    );
    expect(normalizePanelControls({ spectrogram3dElevationDeg: 0 }).spectrogram3dElevationDeg).toBe(
      5
    );
    // Must match the projection's own ELEVATION_MAX_DEG: two clamps on the same quantity that
    // disagree means the settings layer silently pulls back a value the renderer would accept.
    expect(
      normalizePanelControls({ spectrogram3dElevationDeg: 90 }).spectrogram3dElevationDeg
    ).toBe(85);
    expect(normalizePanelControls({ spectrogram3dAzimuthDeg: 370 }).spectrogram3dAzimuthDeg).toBe(
      10
    );
  });

  it("rejects non-boolean toggles", () => {
    expect(normalizePanelControls({ spectrogram3dColorize: 1 }).spectrogram3dColorize).toBe(true);
  });
});

describe("spectrogramMode", () => {
  it("defaults to the 2D heatmap", () => {
    expect(normalizePanelControls({}).spectrogramMode).toBe("heatmap");
  });

  it("accepts every option id", () => {
    for (const option of SPECTROGRAM_MODE_OPTIONS) {
      expect(normalizePanelControls({ spectrogramMode: option.id }).spectrogramMode).toBe(
        option.id
      );
    }
  });

  it("falls back to the default for unknown or malformed values", () => {
    for (const raw of ["waterfall", "", null, undefined, 3, true, {}]) {
      expect(normalizePanelControls({ spectrogramMode: raw }).spectrogramMode).toBe("heatmap");
    }
  });

  it("no longer carries the retired spectrogram3d boolean", () => {
    expect(
      /** @type {Record<string, unknown>} */ (normalizePanelControls({ spectrogram3d: true }))
        .spectrogram3d
    ).toBeUndefined();
  });

  it("offers exactly the three documented modes, in order", () => {
    expect(SPECTROGRAM_MODE_OPTIONS.map((option) => option.id)).toEqual([
      "heatmap",
      "lines",
      "surface",
    ]);
    expect(SPECTROGRAM_MODE_OPTIONS.map((option) => option.label)).toEqual([
      "2D Heatmap",
      "3D Lines",
      "3D Surface",
    ]);
  });
});

describe("spectrogram 3D tuning controls", () => {
  it("defaults the floor grid off", () => {
    expect(normalizePanelControls({}).spectrogram3dFloor).toBe(false);
  });

  it("rejects non-boolean floor", () => {
    expect(normalizePanelControls({ spectrogram3dFloor: "yes" }).spectrogram3dFloor).toBe(false);
    expect(normalizePanelControls({ spectrogram3dFloor: false }).spectrogram3dFloor).toBe(false);
    expect(normalizePanelControls({ spectrogram3dFloor: true }).spectrogram3dFloor).toBe(true);
  });
});

describe("grid controls", () => {
  it("defaults every optional grid off and accepts independent values", () => {
    expect(normalizePanelControls({})).toMatchObject({
      loudnessGrid: false,
      spectrumGrid: false,
      stereoMapGrid: false,
    });
    expect(
      normalizePanelControls({ loudnessGrid: true, spectrumGrid: true, stereoMapGrid: true })
    ).toMatchObject({ loudnessGrid: true, spectrumGrid: true, stereoMapGrid: true });
  });

  it.each([
    "stereoMapPositionGrid",
    "stereoMapCorrelationGrid",
    "stereoMapMonoLossGrid",
    "stereoMapMsRatioGrid",
  ])("turns the Stereo Map Grid on when the retired per-mode %s was on", (legacyKey) => {
    const normalized = normalizePanelControls({ [legacyKey]: true });
    expect(normalized.stereoMapGrid).toBe(true);
    expect(normalized).not.toHaveProperty(legacyKey);
  });

  it("keeps the Stereo Map Grid off when every retired per-mode switch was off", () => {
    expect(
      normalizePanelControls({
        stereoMapPositionGrid: false,
        stereoMapCorrelationGrid: false,
        stereoMapMonoLossGrid: false,
        stereoMapMsRatioGrid: false,
      }).stereoMapGrid
    ).toBe(false);
  });

  it("prefers a stored Stereo Map Grid over the retired per-mode switches", () => {
    expect(
      normalizePanelControls({ stereoMapGrid: false, stereoMapCorrelationGrid: true }).stereoMapGrid
    ).toBe(false);
  });
});

describe("waveform controls", () => {
  it.each([
    [-60, -48],
    [-6.2, -6],
    [1, 0],
  ])("normalizes amplitude range %s", (input, expected) => {
    expect(
      normalizePanelControls({ waveformAmplitudeRangeDbfs: input }).waveformAmplitudeRangeDbfs
    ).toBe(expected);
  });
  it("defaults both overlays off with 200 Hz and 2 kHz splits", () => {
    expect(normalizePanelControls({})).toMatchObject({
      waveformFrequencyColor: false,
      waveformLowMidSplitHz: 200,
      waveformMidHighSplitHz: 2000,
      waveformAmplitudeRangeDbfs: 0,
      waveformCentroid: false,
    });
  });

  it("accepts independent toggles and ordered integer splits", () => {
    expect(
      normalizePanelControls({
        waveformFrequencyColor: true,
        waveformLowMidSplitHz: 315.4,
        waveformMidHighSplitHz: 4100.2,
        waveformCentroid: true,
      })
    ).toMatchObject({
      waveformFrequencyColor: true,
      waveformLowMidSplitHz: 315,
      waveformMidHighSplitHz: 4100,
      waveformCentroid: true,
    });
  });

  it("clamps the analysis range and restores both defaults for invalid ordering", () => {
    expect(
      normalizePanelControls({ waveformLowMidSplitHz: 1, waveformMidHighSplitHz: 99_000 })
    ).toMatchObject({ waveformLowMidSplitHz: 20, waveformMidHighSplitHz: 20_000 });
    expect(
      normalizePanelControls({ waveformLowMidSplitHz: 4000, waveformMidHighSplitHz: 1000 })
    ).toMatchObject({ waveformLowMidSplitHz: 200, waveformMidHighSplitHz: 2000 });
  });
});

describe("Level Meter thresholds", () => {
  it("defaults Peak to -6/-1 and RMS to -18/-9", () => {
    expect(DEFAULT_PANEL_CONTROLS).toMatchObject({
      levelMeterPeakWarningDb: -6,
      levelMeterPeakCriticalDb: -1,
      levelMeterRmsWarningDb: -18,
      levelMeterRmsCriticalDb: -9,
    });
  });

  it("keeps a valid pair, rounded, and allows equal values", () => {
    expect(
      normalizePanelControls({ levelMeterPeakWarningDb: -12.4, levelMeterPeakCriticalDb: -3 })
    ).toMatchObject({ levelMeterPeakWarningDb: -12, levelMeterPeakCriticalDb: -3 });
    expect(
      normalizePanelControls({ levelMeterRmsWarningDb: -10, levelMeterRmsCriticalDb: -10 })
    ).toMatchObject({ levelMeterRmsWarningDb: -10, levelMeterRmsCriticalDb: -10 });
  });

  it("clamps to the Peak scale", () => {
    expect(
      normalizePanelControls({ levelMeterPeakWarningDb: -90, levelMeterPeakCriticalDb: 9 })
    ).toMatchObject({ levelMeterPeakWarningDb: -60, levelMeterPeakCriticalDb: 3 });
  });

  it("falls back to the defaults when warning is above critical", () => {
    expect(
      normalizePanelControls({ levelMeterPeakWarningDb: -1, levelMeterPeakCriticalDb: -6 })
    ).toMatchObject({ levelMeterPeakWarningDb: -6, levelMeterPeakCriticalDb: -1 });
  });

  it("shows each pair only under Level Zones and for its own mode", () => {
    const row = (minKey) =>
      panelControlUiRows("levelMeter").find((candidate) => candidate.minKey === minKey);
    const peak = row("levelMeterPeakWarningDb");
    const rms = row("levelMeterRmsWarningDb");
    const zones = { levelMeterBarColors: "levelZones" };
    expect(peak.ui.showWhen({ ...zones, levelMeterMode: "peak" })).toBe(true);
    expect(peak.ui.showWhen({ ...zones, levelMeterMode: "rms" })).toBe(false);
    expect(peak.ui.showWhen({ levelMeterBarColors: "gradient", levelMeterMode: "peak" })).toBe(
      false
    );
    expect(rms.ui.showWhen({ ...zones, levelMeterMode: "rms" })).toBe(true);
    expect(rms.ui.showWhen({ ...zones, levelMeterMode: "momentary" })).toBe(false);
  });

  it("survives being normalized twice, as a preset re-import would", () => {
    const raw = {
      levelMeterPeakWarningDb: -12,
      levelMeterPeakCriticalDb: -3,
      levelMeterRmsWarningDb: -20,
      levelMeterRmsCriticalDb: -20,
    };
    const once = normalizePanelControls(raw);
    const twice = normalizePanelControls(once);
    expect(twice).toEqual(once);
    expect(twice).toMatchObject(raw);
  });
});

describe("Level Meter bar colors", () => {
  it("defaults to Gradient and repairs unknown values", () => {
    expect(DEFAULT_PANEL_CONTROLS.levelMeterBarColors).toBe("gradient");
    expect(normalizePanelControls({ levelMeterBarColors: "levelZones" }).levelMeterBarColors).toBe(
      "levelZones"
    );
    expect(normalizePanelControls({ levelMeterBarColors: "rainbow" }).levelMeterBarColors).toBe(
      "gradient"
    );
  });

  it("is a Bar Colors select in the Level Meter tab, before the thresholds", () => {
    const rows = panelControlUiRows("levelMeter");
    const barColors = rows.find((row) => row.key === "levelMeterBarColors");
    expect(barColors.ui).toMatchObject({
      label: "Bar Colors",
      widget: "select",
      options: [
        { id: "gradient", label: "Gradient" },
        { id: "levelZones", label: "Level Zones" },
      ],
    });
    expect(rows.indexOf(barColors)).toBeLessThan(
      rows.findIndex((row) => row.minKey === "levelMeterPeakWarningDb")
    );
  });
});

describe("panelControlRowFace", () => {
  it("returns a single face only for its own tab", () => {
    const row = { key: "a", ui: { tab: "spectrum", label: "Tilt" } };
    expect(panelControlRowFace(row, "spectrum")).toBe(row.ui);
    expect(panelControlRowFace(row, "spectrogram")).toBeUndefined();
  });

  it("picks the face for the tab from a list, so one control can differ per tab", () => {
    const spectrum = { tab: "spectrum", ariaLabel: "spectrum tilt" };
    const spectrogram = { tab: "spectrogram", ariaLabel: "spectrogram tilt", order: 15 };
    const row = { key: "a", ui: [spectrum, spectrogram] };
    expect(panelControlRowFace(row, "spectrum")).toBe(spectrum);
    expect(panelControlRowFace(row, "spectrogram")).toBe(spectrogram);
    expect(panelControlRowFace(row, "waveform")).toBeUndefined();
  });

  it("has no face for a row the settings panel does not show", () => {
    expect(panelControlRowFace({ key: "a" }, "spectrum")).toBeUndefined();
  });
});
