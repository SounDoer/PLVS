import { describe, expect, it } from "vitest";
import { DEFAULT_PANEL_CONTROLS } from "../lib/panelControls.js";
import { planPublicPanelControlPatch, planPublicPanelReset } from "./panelControlPatch.js";

describe("planPublicPanelControlPatch", () => {
  it("keeps markers independent of Max Hold and refuses old controls", () => {
    const patch = (value) => planPublicPanelControlPatch("spectrum", DEFAULT_PANEL_CONTROLS, value);
    expect(patch({ maxHold: "off", peakMarkers: true })).toMatchObject({
      issues: [],
      panelControls: { spectrumMaxHold: "off", spectrumPeakMarkers: true },
    });
    for (const old of [
      { peakLabels: true },
      { maxMode: "hold" },
      { peakHold: "hold" },
      { maxHold: true },
    ])
      expect(patch(old).issues.length).toBeGreaterThan(0);
  });
  it("merges Spatial Scope camera angles and evaluates availability in the resulting view", () => {
    const patch = (controls, value) =>
      planPublicPanelControlPatch("spatial-scope", controls, value);
    const dormant = patch(DEFAULT_PANEL_CONTROLS, { threeD: { azimuthDeg: 240 } });
    expect(dormant.warnings).toEqual([
      {
        code: "currentlyInactive",
        path: "controls.threeD.azimuthDeg",
        inactiveReason: "layeredView",
      },
    ]);
    const active = patch(dormant.panelControls, { threeD: { elevationDeg: 90 }, view: "spatial" });
    expect(active).toMatchObject({
      warnings: [],
      issues: [],
      panelControls: { spatialScopeAzimuthDeg: 240, spatialScopeElevationDeg: 90 },
    });
    for (const threeD of [null, [], { azimuthDeg: 360 }, { elevationDeg: 0 }, { heightScale: 1 }]) {
      const rejected = patch(active.panelControls, { view: "layered", threeD });
      expect(rejected.issues.length).toBeGreaterThan(0);
      expect(rejected.changed).toEqual([]);
      expect(rejected.panelControls).toEqual(active.panelControls);
    }
  });

  it("patches Spatial Scope overlays independently and rejects invalid combined patches atomically", () => {
    const update = (patch) =>
      planPublicPanelControlPatch("spatial-scope", DEFAULT_PANEL_CONTROLS, patch);
    expect(update({ frequencyBands: true, view: "spatial" })).toMatchObject({
      issues: [],
      panelControls: {
        spatialScopeFrequencyBands: true,
        spatialScopeEnergyCenters: false,
        spatialScopeView: "spatial",
      },
    });
    expect(update({ frequencyBands: true, energyCenters: 1 })).toMatchObject({
      changed: [],
      issues: [{ path: "$.energyCenters" }],
      panelControls: { spatialScopeFrequencyBands: false },
    });
  });

  it("patches Level Meter thresholds as ordered pairs", () => {
    const result = planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, {
      barColors: "levelZones",
      peakThresholdsDbfs: { warning: -12, critical: -3 },
    });
    expect(result).toMatchObject({
      issues: [],
      changed: [
        "controls.barColors",
        "controls.peakThresholdsDbfs.warning",
        "controls.peakThresholdsDbfs.critical",
      ],
      warnings: [],
    });
    expect(result.panelControls).toMatchObject({
      levelMeterPeakWarningDb: -12,
      levelMeterPeakCriticalDb: -3,
    });
  });

  it("accepts equal warning and critical thresholds", () => {
    const result = planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, {
      barColors: "levelZones",
      peakThresholdsDbfs: { warning: -3, critical: -3 },
    });
    expect(result.issues).toEqual([]);
    expect(result.panelControls).toMatchObject({
      levelMeterPeakWarningDb: -3,
      levelMeterPeakCriticalDb: -3,
    });
  });

  it("rejects out-of-order or non-integer thresholds", () => {
    const result = planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, {
      peakThresholdsDbfs: { warning: -1, critical: -6 },
      rmsThresholdsDbfs: { warning: -18.5, critical: -9 },
    });
    expect(result.issues).toEqual([
      expect.objectContaining({ code: "outOfRange", path: "$.peakThresholdsDbfs" }),
      expect.objectContaining({ code: "invalidType", path: "$.rmsThresholdsDbfs" }),
    ]);
    expect(result.changed).toEqual([]);
  });

  it("patches Bar Colors and rejects unknown values", () => {
    const ok = planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, {
      barColors: "levelZones",
    });
    expect(ok).toMatchObject({ issues: [], changed: ["controls.barColors"], warnings: [] });
    expect(ok.panelControls.levelMeterBarColors).toBe("levelZones");

    const bad = planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, {
      barColors: "rainbow",
    });
    expect(bad.issues).toEqual([
      expect.objectContaining({ code: "invalidEnum", path: "$.barColors" }),
    ]);
  });

  it("warns that thresholds are inactive under Gradient, judged on the final state", () => {
    const gradient = planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, {
      peakThresholdsDbfs: { warning: -12, critical: -3 },
    });
    expect(gradient.warnings).toEqual([
      {
        code: "currentlyInactive",
        path: "controls.peakThresholdsDbfs",
        inactiveReason: "gradientBarColors",
      },
    ]);

    const zones = planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, {
      barColors: "levelZones",
      peakThresholdsDbfs: { warning: -12, critical: -3 },
    });
    expect(zones.warnings).toEqual([]);
  });

  it("judges threshold warnings on the patch's final mode and Bar Colors", () => {
    expect(
      planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, {
        mode: "rms",
        barColors: "levelZones",
        rmsThresholdsDbfs: { warning: -20, critical: -10 },
      }).warnings
    ).toEqual([]);

    expect(
      planPublicPanelControlPatch(
        "levelMeter",
        { ...DEFAULT_PANEL_CONTROLS, levelMeterBarColors: "levelZones" },
        { barColors: "gradient", peakThresholdsDbfs: { warning: -12, critical: -3 } }
      ).warnings
    ).toEqual([
      {
        code: "currentlyInactive",
        path: "controls.peakThresholdsDbfs",
        inactiveReason: "gradientBarColors",
      },
    ]);

    expect(
      planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, {
        mode: "rms",
        barColors: "levelZones",
        peakThresholdsDbfs: { warning: -12, critical: -3 },
      }).warnings
    ).toEqual([
      {
        code: "currentlyInactive",
        path: "controls.peakThresholdsDbfs",
        inactiveReason: "nonPeakMode",
      },
    ]);
  });

  it("warns when thresholds for another mode are patched", () => {
    const result = planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, {
      rmsThresholdsDbfs: { warning: -20, critical: -10 },
    });
    expect(result.warnings).toEqual([
      {
        code: "currentlyInactive",
        path: "controls.rmsThresholdsDbfs",
        inactiveReason: "nonRmsMode",
      },
    ]);
  });

  it("maps a valid Level Meter patch without changing unrelated stored controls", () => {
    const current = { ...DEFAULT_PANEL_CONTROLS, spectrumSpeedPercent: 70 };
    const result = planPublicPanelControlPatch("levelMeter", current, {
      mode: "shortTerm",
      loudnessRangeLufs: { min: -48, max: -6 },
    });

    expect(result).toMatchObject({
      issues: [],
      changed: [
        "controls.mode",
        "controls.loudnessRangeLufs.min",
        "controls.loudnessRangeLufs.max",
      ],
      warnings: [],
    });
    expect(result.panelControls).toMatchObject({
      levelMeterMode: "shortTerm",
      loudnessYMinDb: -48,
      loudnessYMaxDb: -6,
      spectrumSpeedPercent: 70,
    });
  });

  it("returns every independent Level Meter issue without planning a partial mutation", () => {
    const current = { ...DEFAULT_PANEL_CONTROLS };
    const result = planPublicPanelControlPatch("levelMeter", current, {
      unknown: true,
      mode: "vu",
      playbackMax: "yes",
    });

    expect(result.issues).toEqual([
      expect.objectContaining({ code: "unknownControl", path: "$.unknown" }),
      expect.objectContaining({ code: "invalidEnum", path: "$.mode" }),
      expect.objectContaining({ code: "invalidType", path: "$.playbackMax" }),
    ]);
    expect(result.changed).toEqual([]);
    expect(result.panelControls).toEqual(current);
  });

  it("warns when a touched Level Meter control is inactive in the final mode", () => {
    const result = planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, {
      playbackMax: true,
    });

    expect(result.warnings).toEqual([
      {
        code: "currentlyInactive",
        path: "controls.playbackMax",
        inactiveReason: "peakMode",
      },
    ]);
  });

  it("warns when explicit mode choices override touched legacy controls", () => {
    const result = planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, {
      mode: "momentary",
      readoutByMode: { momentary: "live" },
      axisMarkerByMode: { momentary: "off" },
      playbackMax: true,
      floatingValue: true,
    });
    expect(result.warnings).toEqual([
      {
        code: "currentlyInactive",
        path: "controls.playbackMax",
        inactiveReason: "readoutOverride",
      },
      {
        code: "currentlyInactive",
        path: "controls.floatingValue",
        inactiveReason: "axisMarkerOverride",
      },
    ]);
  });

  it("maps a valid Vectorscope patch", () => {
    const result = planPublicPanelControlPatch(
      "vectorscope",
      DEFAULT_PANEL_CONTROLS,
      {
        channelPair: { x: 2, y: 5 },
        mode: "polarLevel",
        maxHold: "hold",
      },
      { channelCount: 6 }
    );

    expect(result).toMatchObject({
      issues: [],
      warnings: [],
      changed: [
        "controls.channelPair.x",
        "controls.channelPair.y",
        "controls.mode",
        "controls.maxHold",
      ],
    });
    expect(result.panelControls).toMatchObject({
      vectorscopePair: { x: 2, y: 5 },
      vectorscopeMode: "polarLevel",
      vectorscopePolarLevelMaxHold: "hold",
    });
  });

  it("rejects an unavailable or reversed Vectorscope pair atomically", () => {
    const result = planPublicPanelControlPatch(
      "vectorscope",
      DEFAULT_PANEL_CONTROLS,
      { channelPair: { x: 2, y: 1 } },
      { channelCount: 2 }
    );

    expect(result.issues).toEqual([
      expect.objectContaining({ code: "outOfRange", path: "$.channelPair" }),
    ]);
    expect(result.changed).toEqual([]);
    expect(result.panelControls).toEqual(DEFAULT_PANEL_CONTROLS);
  });

  it("warns when Vectorscope Max Hold is configured outside Polar Level", () => {
    const result = planPublicPanelControlPatch("vectorscope", DEFAULT_PANEL_CONTROLS, {
      maxHold: "hold",
    });

    expect(result.warnings).toEqual([
      {
        code: "currentlyInactive",
        path: "controls.maxHold",
        inactiveReason: "nonPolarLevelMode",
      },
    ]);
  });

  it("maps Polar Sample Persistence and warns when it is inactive", () => {
    const active = planPublicPanelControlPatch(
      "vectorscope",
      { ...DEFAULT_PANEL_CONTROLS, vectorscopeMode: "polarSample" },
      { persistenceMs: 650 }
    );
    expect(active).toMatchObject({
      issues: [],
      warnings: [],
      changed: ["controls.persistenceMs"],
      panelControls: { vectorscopePolarSamplePersistenceMs: 650 },
    });

    const inactive = planPublicPanelControlPatch("vectorscope", DEFAULT_PANEL_CONTROLS, {
      persistenceMs: 650,
    });
    expect(inactive.warnings).toEqual([
      {
        code: "currentlyInactive",
        path: "controls.persistenceMs",
        inactiveReason: "nonPolarSampleMode",
      },
    ]);

    const invalid = planPublicPanelControlPatch("vectorscope", DEFAULT_PANEL_CONTROLS, {
      persistenceMs: 1001,
    });
    expect(invalid.issues).toEqual([
      expect.objectContaining({ code: "outOfRange", path: "$.persistenceMs" }),
    ]);
  });

  it("maps a valid Waveform patch", () => {
    const result = planPublicPanelControlPatch("waveform", DEFAULT_PANEL_CONTROLS, {
      frequencyColor: true,
      frequencyBandsHz: { lowMid: 300, midHigh: 3000 },
      amplitudeRangeDbfs: -6,
      centroid: true,
    });

    expect(result).toMatchObject({
      issues: [],
      warnings: [],
      changed: [
        "controls.frequencyColor",
        "controls.frequencyBandsHz.lowMid",
        "controls.frequencyBandsHz.midHigh",
        "controls.amplitudeRangeDbfs",
        "controls.centroid",
      ],
    });
    expect(result.panelControls).toMatchObject({
      waveformFrequencyColor: true,
      waveformLowMidSplitHz: 300,
      waveformMidHighSplitHz: 3000,
      waveformAmplitudeRangeDbfs: -6,
      waveformCentroid: true,
    });
  });

  it.each([-49, 1, -1.5, "0"])(
    "rejects invalid amplitude range %s atomically",
    (amplitudeRangeDbfs) => {
      const plan = planPublicPanelControlPatch("waveform", DEFAULT_PANEL_CONTROLS, {
        centroid: true,
        amplitudeRangeDbfs,
      });
      expect(plan.issues).toMatchObject([{ path: "$.amplitudeRangeDbfs" }]);
      expect(plan.changed).toEqual([]);
    }
  );

  it("rejects invalid Waveform bands and warns for dormant valid bands", () => {
    const invalid = planPublicPanelControlPatch("waveform", DEFAULT_PANEL_CONTROLS, {
      frequencyBandsHz: { lowMid: 2000, midHigh: 200 },
    });
    expect(invalid.issues).toEqual([
      expect.objectContaining({ code: "outOfRange", path: "$.frequencyBandsHz" }),
    ]);
    expect(invalid.changed).toEqual([]);

    const dormant = planPublicPanelControlPatch("waveform", DEFAULT_PANEL_CONTROLS, {
      frequencyBandsHz: { lowMid: 300, midHigh: 3000 },
    });
    expect(dormant.warnings).toEqual([
      {
        code: "currentlyInactive",
        path: "controls.frequencyBandsHz",
        inactiveReason: "frequencyColorOff",
      },
    ]);
  });

  it("maps a valid Loudness layer and range patch", () => {
    const result = planPublicPanelControlPatch(
      "loudness",
      DEFAULT_PANEL_CONTROLS,
      {
        layers: ["shortTerm", "reference"],
        grid: true,
        loudnessRangeLufs: { min: -48, max: -6 },
      },
      { hasLoudnessReference: true }
    );

    expect(result).toMatchObject({
      issues: [],
      warnings: [],
      changed: [
        "controls.layers",
        "controls.loudnessRangeLufs.min",
        "controls.loudnessRangeLufs.max",
        "controls.grid",
      ],
    });
    expect(result.panelControls).toMatchObject({
      loudnessHistoryVisibleLayerIds: ["shortTerm", "ref"],
      loudnessGrid: true,
      loudnessYMinDb: -48,
      loudnessYMaxDb: -6,
    });
  });

  it("preserves hidden Loudness reference preference and rejects selecting it while unavailable", () => {
    const hidden = planPublicPanelControlPatch(
      "loudness",
      DEFAULT_PANEL_CONTROLS,
      { layers: ["momentary"] },
      { hasLoudnessReference: false }
    );
    expect(hidden.issues).toEqual([]);
    expect(hidden.panelControls.loudnessHistoryVisibleLayerIds).toEqual(["momentary", "ref"]);

    const unavailable = planPublicPanelControlPatch(
      "loudness",
      DEFAULT_PANEL_CONTROLS,
      { layers: ["reference"] },
      { hasLoudnessReference: false }
    );
    expect(unavailable.issues).toEqual([
      expect.objectContaining({ code: "controlUnavailable", path: "$.layers" }),
    ]);
    expect(unavailable.changed).toEqual([]);
  });

  it("maps a partial Stats metrics patch and canonicalizes visible order", () => {
    const result = planPublicPanelControlPatch("stats", DEFAULT_PANEL_CONTROLS, {
      metrics: { visible: ["truePeak", "momentary"] },
    });

    expect(result).toMatchObject({
      issues: [],
      warnings: [],
      changed: ["controls.metrics.visible"],
    });
    expect(result.panelControls.statsVisibleIds).toEqual(["momentary", "truePeak"]);
    expect(result.panelControls.statsOrder).toEqual(DEFAULT_PANEL_CONTROLS.statsOrder);
  });

  it("requires a complete Stats order and reflects order changes in visible output", () => {
    const invalid = planPublicPanelControlPatch("stats", DEFAULT_PANEL_CONTROLS, {
      metrics: { order: ["momentary"] },
    });
    expect(invalid.issues).toEqual([
      expect.objectContaining({ code: "invalidEnum", path: "$.metrics.order" }),
    ]);
    expect(invalid.changed).toEqual([]);

    const reversed = [...DEFAULT_PANEL_CONTROLS.statsOrder].reverse();
    const valid = planPublicPanelControlPatch("stats", DEFAULT_PANEL_CONTROLS, {
      metrics: { order: reversed },
    });
    expect(valid.changed).toEqual(["controls.metrics.visible", "controls.metrics.order"]);
    expect(valid.panelControls.statsVisibleIds).toEqual(
      [...DEFAULT_PANEL_CONTROLS.statsVisibleIds].reverse()
    );
  });

  it("maps valid Spectrum display controls", () => {
    const result = planPublicPanelControlPatch("spectrum", DEFAULT_PANEL_CONTROLS, {
      view: "ms",
      maxHold: "hold",
      peakMarkers: true,
      speedPercent: 70,
      tiltDbPerOctave: 4.5,
      octaveSmoothing: "1/6",
      grid: true,
      levelRangeDb: { min: -72, max: -6 },
    });

    expect(result).toMatchObject({
      issues: [],
      warnings: [],
      changed: [
        "controls.view",
        "controls.maxHold",
        "controls.peakMarkers",
        "controls.grid",
        "controls.speedPercent",
        "controls.tiltDbPerOctave",
        "controls.octaveSmoothing",
        "controls.levelRangeDb.min",
        "controls.levelRangeDb.max",
      ],
    });
    expect(result.panelControls).toMatchObject({
      spectrumView: "ms",
      spectrumMaxHold: "hold",
      spectrumPeakMarkers: true,
      spectrumSpeedPercent: 70,
      spectrumTiltDbPerOctave: 4.5,
      spectrumOctaveSmoothing: "1/6",
      spectrumGrid: true,
      spectrumYMinDb: -72,
      spectrumYMaxDb: -6,
    });
  });

  it("validates Spectrum channel choices and warns when pair view is dormant", () => {
    const available = planPublicPanelControlPatch(
      "spectrum",
      DEFAULT_PANEL_CONTROLS,
      { channel: { type: "single", ch: 2 }, view: "ms" },
      { channelCount: 6 }
    );
    expect(available.issues).toEqual([]);
    expect(available.warnings).toEqual([
      {
        code: "currentlyInactive",
        path: "controls.view",
        inactiveReason: "singleChannel",
      },
    ]);

    const unavailable = planPublicPanelControlPatch(
      "spectrum",
      DEFAULT_PANEL_CONTROLS,
      { channel: { type: "single", ch: 2 } },
      { channelCount: 4 }
    );
    expect(unavailable.issues).toEqual([
      expect.objectContaining({ code: "controlUnavailable", path: "$.channel" }),
    ]);
    expect(unavailable.changed).toEqual([]);
  });

  it("maps valid Spectrogram controls including a partial threeD patch", () => {
    const result = planPublicPanelControlPatch("spectrogram", DEFAULT_PANEL_CONTROLS, {
      mode: "surface",
      tiltDbPerOctave: 2.25,
      octaveSmoothing: "1/3",
      dbFloor: -66,
      threeD: { elevationDeg: 45, heightScale: 1.5, grid: true },
    });

    expect(result).toMatchObject({
      issues: [],
      warnings: [],
      changed: [
        "controls.mode",
        "controls.tiltDbPerOctave",
        "controls.octaveSmoothing",
        "controls.dbFloor",
        "controls.threeD.elevationDeg",
        "controls.threeD.heightScale",
        "controls.threeD.grid",
      ],
    });
    expect(result.panelControls).toMatchObject({
      spectrogramMode: "surface",
      spectrumTiltDbPerOctave: 2.25,
      spectrumOctaveSmoothing: "1/3",
      spectrogramDbFloor: -66,
      spectrogram3dElevationDeg: 45,
      spectrogram3dHeightGain: 1.5,
      spectrogram3dFloor: true,
    });
  });

  it("rejects invalid Spectrogram camera values and warns for dormant valid fields", () => {
    const invalid = planPublicPanelControlPatch("spectrogram", DEFAULT_PANEL_CONTROLS, {
      threeD: { azimuthDeg: 360, elevationDeg: 4 },
    });
    expect(invalid.issues).toEqual([
      expect.objectContaining({ code: "outOfRange", path: "$.threeD.azimuthDeg" }),
      expect.objectContaining({ code: "outOfRange", path: "$.threeD.elevationDeg" }),
    ]);
    expect(invalid.changed).toEqual([]);

    const dormant = planPublicPanelControlPatch("spectrogram", DEFAULT_PANEL_CONTROLS, {
      threeD: { heightScale: 1.5, grid: false },
    });
    expect(dormant.warnings).toEqual([
      {
        code: "currentlyInactive",
        path: "controls.threeD.heightScale",
        inactiveReason: "heatmapMode",
      },
      {
        code: "currentlyInactive",
        path: "controls.threeD.grid",
        inactiveReason: "heatmapMode",
      },
    ]);
  });

  it("maps valid Stereo Map controls", () => {
    const result = planPublicPanelControlPatch(
      "stereo-map",
      DEFAULT_PANEL_CONTROLS,
      {
        mode: "msRatioDb",
        channelPair: { x: 1, y: 4 },
        maxHold: "hold",
        speedPercent: 80,
        energyFadePercent: 60,
        colorBlendPercent: 35,
        octaveSmoothing: "off",
        grid: true,
        monoLossFloorDb: -30,
        msRatioRangeDb: { min: -36, max: 18 },
      },
      { channelCount: 6 }
    );

    expect(result).toMatchObject({
      issues: [],
      warnings: [
        expect.objectContaining({
          path: "controls.colorBlendPercent",
          inactiveReason: "nonPositionMode",
        }),
        expect.objectContaining({
          path: "controls.monoLossFloorDb",
          inactiveReason: "nonMonoLossMode",
        }),
      ],
      changed: [
        "controls.mode",
        "controls.channelPair.x",
        "controls.channelPair.y",
        "controls.maxHold",
        "controls.grid",
        "controls.speedPercent",
        "controls.octaveSmoothing",
        "controls.energyFadePercent",
        "controls.colorBlendPercent",
        "controls.monoLossFloorDb",
        "controls.msRatioRangeDb.min",
        "controls.msRatioRangeDb.max",
      ],
    });
    expect(result.panelControls).toMatchObject({
      stereoMapMode: "msRatioDb",
      stereoMapPair: { x: 1, y: 4 },
      stereoMapMaxHold: "hold",
      stereoMapSpeedPercent: 80,
      stereoMapEnergyFadePercent: 60,
      stereoMapColorBlendPercent: 35,
      stereoMapOctaveSmoothing: "off",
      stereoMapGrid: true,
      stereoMapMonoLossYMinDb: -30,
      stereoMapMsRatioYMinDb: -36,
      stereoMapMsRatioYMaxDb: 18,
    });
  });

  it("rejects the retired per-mode Stereo Map Grid object", () => {
    const result = planPublicPanelControlPatch(
      "stereo-map",
      DEFAULT_PANEL_CONTROLS,
      { grid: { position: true } },
      { channelCount: 2 }
    );

    expect(result.issues).toEqual([expect.objectContaining({ path: "$.grid" })]);
    expect(result.changed).toEqual([]);
    expect(result.panelControls).toEqual(DEFAULT_PANEL_CONTROLS);
  });

  it("rejects invalid Stereo Map pair and M/S ratio range atomically", () => {
    const result = planPublicPanelControlPatch(
      "stereo-map",
      DEFAULT_PANEL_CONTROLS,
      {
        channelPair: { x: 2, y: 2 },
        msRatioRangeDb: { min: 1, max: 12 },
      },
      { channelCount: 6 }
    );

    expect(result.issues).toEqual([
      expect.objectContaining({ code: "outOfRange", path: "$.channelPair" }),
      expect.objectContaining({ code: "outOfRange", path: "$.msRatioRangeDb" }),
    ]);
    expect(result.changed).toEqual([]);
    expect(result.panelControls).toEqual(DEFAULT_PANEL_CONTROLS);
  });
});

describe("planPublicPanelReset", () => {
  it("resets Spectrum controls and its local frequency-axis state without changing shared axes", () => {
    const current = {
      ...DEFAULT_PANEL_CONTROLS,
      spectrumMaxHold: "hold",
      spectrumSpeedPercent: 80,
      spectrumGrid: true,
      linkFrequencyViewport: false,
      spectrumXMinFreq: 200,
      spectrumXMaxFreq: 5000,
    };

    const result = planPublicPanelReset("spectrum", current);

    expect(result.issues).toEqual([]);
    expect(result.changed).toContain("controls.maxHold");
    expect(result.changed).toContain("controls.speedPercent");
    expect(result.changed).toContain("controls.grid");
    expect(result.changed).toContain("axes.frequency.linked");
    expect(result.panelControls).toMatchObject({
      spectrumMaxHold: "off",
      spectrumSpeedPercent: 25,
      linkFrequencyViewport: true,
      spectrumXMinFreq: 20,
      spectrumXMaxFreq: 20000,
    });
  });

  it("restores Loudness reference visibility even while the active Profile hides it", () => {
    const current = {
      ...DEFAULT_PANEL_CONTROLS,
      loudnessHistoryVisibleLayerIds: ["momentary"],
      loudnessYMinDb: -48,
      loudnessYMaxDb: -6,
    };

    const result = planPublicPanelReset("loudness", current, {
      hasLoudnessReference: false,
    });

    expect(result.issues).toEqual([]);
    expect(result.changed).toEqual([
      "controls.layers",
      "controls.loudnessRangeLufs.min",
      "controls.loudnessRangeLufs.max",
    ]);
    expect(result.panelControls.loudnessHistoryVisibleLayerIds).toEqual([
      "momentary",
      "shortTerm",
      "ref",
    ]);
  });

  it("treats a hidden Loudness reference reset as an effective layers change", () => {
    const result = planPublicPanelReset(
      "loudness",
      {
        ...DEFAULT_PANEL_CONTROLS,
        loudnessHistoryVisibleLayerIds: ["momentary", "shortTerm"],
      },
      { hasLoudnessReference: false }
    );

    expect(result.changed).toEqual(["controls.layers"]);
    expect(result.panelControls.loudnessHistoryVisibleLayerIds).toEqual([
      "momentary",
      "shortTerm",
      "ref",
    ]);
  });

  it("is a no-op when all public controls and axis state already use defaults", () => {
    const result = planPublicPanelReset("spectrogram", DEFAULT_PANEL_CONTROLS);

    expect(result).toMatchObject({ changed: [], warnings: [], issues: [] });
    expect(result.panelControls).toEqual(DEFAULT_PANEL_CONTROLS);
  });
});

it("stores Peak dynamics across modes and rejects invalid options atomically", () => {
  const patch = (value) => planPublicPanelControlPatch("levelMeter", DEFAULT_PANEL_CONTROLS, value);
  const next = patch({ mode: "rms", release: "fast", maxHold: "decay" });
  expect(next.panelControls).toMatchObject({
    levelMeterRelease: "fast",
    levelMeterMaxHold: "decay",
  });
  expect(next.warnings.map((x) => x.path)).toEqual(["controls.release", "controls.maxHold"]);
  expect(patch({ release: "faster", maxHold: "hold" }).changed).toEqual([]);
  expect(patch({ maxHold: "1s" }).issues).toHaveLength(1);
});

it("accepts Sample Peak Max independently of Max Hold and rejects the former readout", () => {
  const readoutByMode = { peak: "samplePeakMax", rms: "playbackMax" };
  const patch = (controls, changes) => planPublicPanelControlPatch("levelMeter", controls, changes);
  expect(patch(DEFAULT_PANEL_CONTROLS, { readoutByMode }).issues).toEqual([]);
  expect(patch(DEFAULT_PANEL_CONTROLS, { readoutByMode: { peak: "maxHold" } }).issues[0].path).toBe(
    "$.readoutByMode.peak"
  );
  const enabled = patch(DEFAULT_PANEL_CONTROLS, { maxHold: "hold", readoutByMode });
  expect(enabled.issues).toEqual([]);
  expect(enabled.panelControls.levelMeterReadoutByMode).toEqual(readoutByMode);
  const off = patch(enabled.panelControls, { maxHold: "off" });
  expect(
    patch(off.panelControls, { maxHold: "decay" }).panelControls.levelMeterReadoutByMode
  ).toEqual(readoutByMode);
});
