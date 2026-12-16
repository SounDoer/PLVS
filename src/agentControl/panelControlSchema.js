import {
  LEVEL_METER_CHOICE_FIELDS,
  LEVEL_METER_MODES,
  levelMeterLegacyInactiveReasons,
  levelMeterChoiceOptions,
} from "../lib/levelMeterReadouts.js";
import { PANEL_ORIENTATIONS } from "../math/panelOrientation.js";
import {
  DEFAULT_PANEL_CONTROLS,
  MAX_HOLD_IDS,
  normalizePanelControls,
  SPATIAL_MIN_ELEVATION_DEG,
} from "../lib/panelControls.js";
import { STATS_CANONICAL_ORDER } from "../lib/statsCatalog.js";
import { buildSpectrumChannelOptions } from "../math/spectrumChannelOptions.js";
import { readPublicPanelControls } from "../workspace/panelControlDocument.js";

const smoothingOptions = ["off", "1/12", "1/6", "1/3"];

/**
 * @param {string} type
 * @param {string} title
 * @param {string} description
 */
function field(type, title, description, additions = {}) {
  return { type, title, description, ...additions };
}

/**
 * @param {boolean} [effective]
 * @param {string} [inactiveReason]
 */
function active(schema, effective, inactiveReason) {
  return {
    ...schema,
    effective,
    ...(!effective && inactiveReason ? { inactiveReason } : {}),
  };
}

/**
 * @param {string} title
 * @param {string} unit
 * @param {number} minimum
 * @param {number} maximum
 * @param {number} minimumSpan
 */
function range(title, unit, defaultValue, minimum, maximum, minimumSpan, additions = {}) {
  return field("object", title, `Stored ${title.toLowerCase()} minimum and maximum.`, {
    unit,
    default: defaultValue,
    patchMode: "replace",
    required: ["min", "max"],
    properties: {
      min: field("number", "Minimum", `Minimum ${title.toLowerCase()}.`, { minimum, maximum }),
      max: field("number", "Maximum", `Maximum ${title.toLowerCase()}.`, { minimum, maximum }),
    },
    constraints: [
      { kind: "ordered", lower: "min", upper: "max" },
      ...(minimumSpan === undefined ? [] : [{ kind: "minimumSpan", value: minimumSpan }]),
    ],
    ...additions,
  });
}

/**
 * @param {string} title
 */
function thresholds(title, defaultValue) {
  const bound = (/** @type {string} */ name, /** @type {string} */ description) =>
    field("integer", name, description, { minimum: -60, maximum: 3 });
  return field("object", title, "Levels where the Level Zones bar turns warning and critical.", {
    unit: "dBFS",
    default: defaultValue,
    patchMode: "replace",
    required: ["warning", "critical"],
    properties: {
      warning: bound("Warning", "Level where the warning zone starts."),
      critical: bound("Critical", "Level where the critical zone starts."),
    },
    constraints: [{ kind: "ordered", lower: "warning", upper: "critical", inclusive: true }],
  });
}

function topology(context) {
  const detected = Number.isInteger(context.channelCount) && context.channelCount > 0;
  return {
    status: detected ? "detected" : "assumed",
    channelCount: detected ? context.channelCount : 2,
  };
}

function channelSchema(defaultValue, context) {
  const channelTopology = topology(context);
  const options = buildSpectrumChannelOptions(
    channelTopology.channelCount,
    context.channelLabels ?? []
  ).map(({ label, sel }) => ({ title: label, value: sel }));
  return field("object", "Channel", "Channel or channel pair used by this panel.", {
    default: defaultValue,
    patchMode: "replace",
    options,
    effective: true,
  });
}

function pairSchema(defaultValue, context) {
  const channelTopology = topology(context);
  const labels = context.channelLabels ?? [];
  const options = [];
  for (let x = 0; x < channelTopology.channelCount; x += 1) {
    for (let y = x + 1; y < channelTopology.channelCount; y += 1) {
      options.push({
        title: `${labels[x] ?? `Ch ${x + 1}`}+${labels[y] ?? `Ch ${y + 1}`}`,
        value: { x, y },
      });
    }
  }
  return field("object", "Channel Pair", "Ordered pair of distinct channels.", {
    default: defaultValue,
    patchMode: "replace",
    options,
    effective: true,
  });
}

function root(properties, additions = {}) {
  return { type: "object", patchMode: "merge", properties, ...additions };
}

/**
 * @param {string} moduleId
 */
export function buildPublicPanelControlSchema(moduleId, panelControls, context = {}) {
  const controls = normalizePanelControls(panelControls);
  const defaults = readPublicPanelControls(moduleId, DEFAULT_PANEL_CONTROLS, context);

  if (moduleId === "levelMeter") {
    const legacyInactive = levelMeterLegacyInactiveReasons(controls);
    const loudnessMode =
      controls.levelMeterMode === "momentary" || controls.levelMeterMode === "shortTerm";
    const levelZones = controls.levelMeterBarColors === "levelZones";
    const thresholdsReason = (/** @type {string} */ mode, /** @type {string} */ modeReason) =>
      controls.levelMeterMode !== mode ? modeReason : "gradientBarColors";
    return root({
      orientation: field("string", "Orientation", "Direction of the meter bars.", {
        default: defaults.orientation,
        options: [...PANEL_ORIENTATIONS],
        effective: true,
      }),
      mode: field("string", "Mode", "Measurement displayed by the meter.", {
        default: defaults.mode,
        options: ["peak", "rms", "momentary", "shortTerm"],
        effective: true,
      }),
      release: active(
        field("string", "Release", "Peak bars fall at 12 (Slow), 24 (Medium) or 48 (Fast) dB/s.", {
          default: defaults.release,
          options: ["slow", "medium", "fast"],
        }),
        controls.levelMeterMode === "peak",
        "nonPeakMode"
      ),
      maxHold: active(
        field(
          "string",
          "Max Hold",
          "Decay lines fall independently of Release. Hold lines show shared Sample Peak Max.",
          { default: defaults.maxHold, options: MAX_HOLD_IDS }
        ),
        controls.levelMeterMode === "peak",
        "nonPeakMode"
      ),
      playbackMax: active(
        field("boolean", "Playback Max", "Show the highest measured playback value.", {
          default: defaults.playbackMax,
        }),
        !legacyInactive.playbackMax,
        legacyInactive.playbackMax
      ),
      floatingValue: active(
        field("boolean", "Floating Value", "Show a floating loudness value marker.", {
          default: defaults.floatingValue,
        }),
        !legacyInactive.floatingValue,
        legacyInactive.floatingValue
      ),
      tpMaxMarker: active(
        field("boolean", "TP Max Marker", "Show the true-peak maximum marker.", {
          default: defaults.tpMaxMarker,
        }),
        !legacyInactive.tpMaxMarker,
        legacyInactive.tpMaxMarker
      ),
      ...Object.fromEntries(
        LEVEL_METER_CHOICE_FIELDS.map(([key, , options]) => {
          const title = key === "readoutByMode" ? "Readout" : "Axis Marker";
          return [
            key,
            field("object", title, `Optional ${title.toLowerCase()} overrides keyed by mode.`, {
              default: defaults[key],
              patchMode: "replace",
              effective: true,
              properties: Object.fromEntries(
                LEVEL_METER_MODES.map((mode) => [
                  mode,
                  field(
                    "string",
                    mode,
                    mode === "peak" && key === "readoutByMode"
                      ? "Sample Peak Max and True Peak Max accumulate per channel independently of the line setting."
                      : `${title} for this mode.`,
                    {
                      options: levelMeterChoiceOptions(options, mode).map(({ id }) => id),
                    }
                  ),
                ])
              ),
            }),
          ];
        })
      ),
      barColors: field(
        "string",
        "Bar Colors",
        "Gradient is appearance only; Level Zones color the bar by thresholds or Profile rules.",
        { default: defaults.barColors, options: ["gradient", "levelZones"], effective: true }
      ),
      peakThresholdsDbfs: active(
        thresholds("Peak Thresholds", defaults.peakThresholdsDbfs),
        controls.levelMeterMode === "peak" && levelZones,
        thresholdsReason("peak", "nonPeakMode")
      ),
      rmsThresholdsDbfs: active(
        thresholds("RMS Thresholds", defaults.rmsThresholdsDbfs),
        controls.levelMeterMode === "rms" && levelZones,
        thresholdsReason("rms", "nonRmsMode")
      ),
      levelRangeDbfs: active(
        range("Level Range", "dBFS", defaults.levelRangeDbfs, -60, 3, 12),
        !loudnessMode,
        "loudnessMode"
      ),
      loudnessRangeLufs: active(
        range("Loudness Range", "LUFS", defaults.loudnessRangeLufs, -64, 0, 12),
        loudnessMode,
        "levelMode"
      ),
    });
  }

  if (moduleId === "loudness") {
    const options = [
      "momentary",
      "shortTerm",
      ...(context.hasLoudnessReference === true ? ["reference"] : []),
    ];
    return root({
      orientation: field(
        "string",
        "Orientation",
        "Direction of live history motion; new data enters from the opposite edge.",
        { default: defaults.orientation, options: [...PANEL_ORIENTATIONS], effective: true }
      ),
      layers: field("array", "Layers", "Visible loudness history layers.", {
        default: defaults.layers,
        patchMode: "replace",
        uniqueItems: true,
        options,
        items: { type: "string", options },
        effective: true,
      }),
      grid: field("boolean", "Grid", "Show major lines aligned with the Loudness axis.", {
        default: defaults.grid,
        effective: true,
      }),
      loudnessRangeLufs: active(
        range("Loudness Range", "LUFS", defaults.loudnessRangeLufs, -64, 0, 12),
        true
      ),
    });
  }

  if (moduleId === "vectorscope") {
    const channelTopology = topology(context);
    return root(
      {
        channelPair: pairSchema(defaults.channelPair, context),
        mode: field("string", "Mode", "Vectorscope display mode.", {
          default: defaults.mode,
          options: ["lissajous", "polarSample", "polarLevel"],
          effective: true,
        }),
        persistenceMs: active(
          field("integer", "Persistence", "Duration of the Polar Sample trail.", {
            unit: "ms",
            default: defaults.persistenceMs,
            minimum: 0,
            maximum: 1000,
          }),
          controls.vectorscopeMode === "polarSample",
          "nonPolarSampleMode"
        ),
        maxHold: active(
          field("string", "Max Hold", "Hold the maximum polar level.", {
            default: defaults.maxHold,
            options: MAX_HOLD_IDS,
          }),
          controls.vectorscopeMode === "polarLevel",
          "nonPolarLevelMode"
        ),
      },
      { channelTopology }
    );
  }

  if (moduleId === "waveform") {
    return root({
      orientation: field(
        "string",
        "Orientation",
        "Direction of live history motion; new data enters from the opposite edge.",
        { default: defaults.orientation, options: [...PANEL_ORIENTATIONS], effective: true }
      ),
      amplitudeRangeDbfs: field("integer", "Amplitude Range", "Peak level at each channel edge.", {
        default: defaults.amplitudeRangeDbfs,
        minimum: -48,
        maximum: 0,
        unit: "dBFS",
        effective: true,
      }),
      frequencyColor: field("boolean", "Frequency Color", "Color the waveform by spectral band.", {
        default: defaults.frequencyColor,
        effective: true,
      }),
      frequencyBandsHz: active(
        field("object", "Frequency Bands", "Frequency Color split points.", {
          unit: "Hz",
          default: defaults.frequencyBandsHz,
          patchMode: "replace",
          required: ["lowMid", "midHigh"],
          properties: {
            lowMid: field("integer", "Low/Mid", "Low-to-mid split frequency.", {
              minimum: 20,
              maximum: 20000,
            }),
            midHigh: field("integer", "Mid/High", "Mid-to-high split frequency.", {
              minimum: 20,
              maximum: 20000,
            }),
          },
          constraints: [{ kind: "ordered", lower: "lowMid", upper: "midHigh" }],
        }),
        controls.waveformFrequencyColor,
        "frequencyColorOff"
      ),
      centroid: field("boolean", "Centroid", "Show the spectral centroid overlay.", {
        default: defaults.centroid,
        effective: true,
      }),
    });
  }

  if (moduleId === "stats") {
    const array = (
      /** @type {string} */ title,
      /** @type {string} */ description,
      /** @type {string[]} */ defaultValue,
      constraints = []
    ) =>
      field("array", title, description, {
        default: defaultValue,
        patchMode: "replace",
        uniqueItems: true,
        options: [...STATS_CANONICAL_ORDER],
        items: { type: "string", options: [...STATS_CANONICAL_ORDER] },
        constraints,
        effective: true,
      });
    return root({
      metrics: field("object", "Metrics", "Visible metrics and their display order.", {
        default: defaults.metrics,
        patchMode: "merge",
        effective: true,
        properties: {
          visible: array(
            "Visible Metrics",
            "Complete set of visible metric identifiers.",
            defaults.metrics.visible
          ),
          order: array(
            "Metric Order",
            "Complete display ordering of all metrics.",
            defaults.metrics.order,
            [{ kind: "fullPermutation" }]
          ),
        },
      }),
    });
  }

  if (moduleId === "spectrum") {
    const channelTopology = topology(context);
    const pairSelected = controls.spectrumChannel?.type === "pair";
    return root(
      {
        channel: channelSchema(defaults.channel, context),
        view: active(
          field("string", "View", "Channel-pair rendering mode.", {
            default: defaults.view,
            options: ["combined", "lr", "ms"],
          }),
          pairSelected,
          "singleChannel"
        ),
        maxHold: field("string", "Max Hold", "Spectrum maximum trace behavior.", {
          default: defaults.maxHold,
          options: MAX_HOLD_IDS,
          effective: true,
        }),
        peakMarkers: field(
          "boolean",
          "Peak Markers",
          "Mark the frequencies of prominent peaks on the current curve independently of Max Hold.",
          {
            default: defaults.peakMarkers,
            effective: true,
          }
        ),
        grid: field("boolean", "Grid", "Show major lines aligned with both Spectrum axes.", {
          default: defaults.grid,
          effective: true,
        }),
        speedPercent: field("integer", "Speed", "Spectrum response speed.", {
          unit: "%",
          default: defaults.speedPercent,
          minimum: 0,
          maximum: 100,
          effective: true,
        }),
        tiltDbPerOctave: field("number", "Tilt", "Display compensation per octave.", {
          unit: "dB/oct",
          default: defaults.tiltDbPerOctave,
          minimum: 0,
          maximum: 6,
          suggestedStep: 0.25,
          effective: true,
        }),
        octaveSmoothing: field("string", "Octave Smoothing", "Frequency-domain smoothing.", {
          default: defaults.octaveSmoothing,
          options: smoothingOptions,
          effective: true,
        }),
        levelRangeDb: active(range("Level Range", "dB", defaults.levelRangeDb, -120, 0, 12), true),
      },
      { channelTopology }
    );
  }

  if (moduleId === "spectrogram") {
    const channelTopology = topology(context);
    const threeD = controls.spectrogramMode !== "heatmap";
    const threeDField = (
      /** @type {string} */ type,
      /** @type {string} */ title,
      /** @type {string} */ description,
      additions
    ) => active(field(type, title, description, additions), threeD, "heatmapMode");
    return root(
      {
        orientation: active(
          field(
            "string",
            "Orientation",
            "Direction of live history motion; new data enters from the opposite edge. Spectrogram orientation affects Heatmap only.",
            {
              default: defaults.orientation,
              options: [...PANEL_ORIENTATIONS],
            }
          ),
          moduleId !== "spectrogram" || controls.spectrogramMode === "heatmap",
          "threeDMode"
        ),
        channel: channelSchema(defaults.channel, context),
        mode: field("string", "Mode", "Spectrogram rendering mode.", {
          default: defaults.mode,
          options: ["heatmap", "lines", "surface"],
          effective: true,
        }),
        tiltDbPerOctave: field("number", "Tilt", "Display compensation per octave.", {
          unit: "dB/oct",
          default: defaults.tiltDbPerOctave,
          minimum: 0,
          maximum: 6,
          suggestedStep: 0.25,
          effective: true,
        }),
        octaveSmoothing: field("string", "Octave Smoothing", "Frequency-domain smoothing.", {
          default: defaults.octaveSmoothing,
          options: smoothingOptions,
          effective: true,
        }),
        dbFloor: field("integer", "dB Floor", "Lowest displayed spectrogram level.", {
          unit: "dB",
          default: defaults.dbFloor,
          minimum: -96,
          maximum: -12,
          effective: true,
        }),
        threeD: active(
          field("object", "3D", "Controls used by Lines and Surface modes.", {
            default: defaults.threeD,
            patchMode: "merge",
            properties: {
              azimuthDeg: threeDField("number", "Azimuth", "3D camera azimuth.", {
                unit: "deg",
                default: defaults.threeD.azimuthDeg,
                minimum: 0,
                exclusiveMaximum: 360,
              }),
              elevationDeg: threeDField("number", "Elevation", "3D camera elevation.", {
                unit: "deg",
                default: defaults.threeD.elevationDeg,
                minimum: 5,
                maximum: 85,
              }),
              heightScale: threeDField("number", "Height Scale", "Vertical 3D amplitude scale.", {
                default: defaults.threeD.heightScale,
                minimum: 0.3,
                maximum: 3,
              }),
              colorize: threeDField("boolean", "Colorize", "Color the 3D surface.", {
                default: defaults.threeD.colorize,
              }),
              grid: threeDField("boolean", "Grid", "Show the 3D floor grid.", {
                default: defaults.threeD.grid,
              }),
            },
          }),
          threeD,
          "heatmapMode"
        ),
      },
      { channelTopology }
    );
  }

  if (moduleId === "stereo-map") {
    const channelTopology = topology(context);
    return root(
      {
        mode: field("string", "Mode", "Stereo Map display mode.", {
          default: defaults.mode,
          options: ["position", "correlation", "monoLossDb", "msRatioDb"],
          effective: true,
        }),
        channelPair: pairSchema(defaults.channelPair, context),
        grid: field("boolean", "Grid", "Show major lines aligned with both Stereo Map axes.", {
          default: defaults.grid,
          effective: true,
        }),
        maxHold: field("string", "Max Hold", "Retain recent or cumulative Stereo Map extremes.", {
          default: defaults.maxHold,
          options: MAX_HOLD_IDS,
          effective: true,
        }),
        speedPercent: field("integer", "Speed", "Stereo Map response speed.", {
          unit: "%",
          default: defaults.speedPercent,
          minimum: 0,
          maximum: 100,
          effective: true,
        }),
        octaveSmoothing: field("string", "Octave Smoothing", "Frequency-domain smoothing.", {
          default: defaults.octaveSmoothing,
          options: smoothingOptions,
          effective: true,
        }),
        energyFadePercent: field(
          "integer",
          "Energy Fade Strength",
          "Strength of low-energy frequency-band fading.",
          {
            unit: "%",
            default: defaults.energyFadePercent,
            minimum: 0,
            maximum: 100,
            effective: true,
          }
        ),
        colorBlendPercent: active(
          field("integer", "Color Blend", "Width of Position's channel-color transition.", {
            unit: "%",
            default: defaults.colorBlendPercent,
            minimum: 0,
            maximum: 100,
          }),
          controls.stereoMapMode === "position",
          "nonPositionMode"
        ),
        monoLossFloorDb: active(
          field("number", "Mono Loss Floor", "Lowest displayed mono-loss value.", {
            unit: "dB",
            default: defaults.monoLossFloorDb,
            minimum: -60,
            maximum: -6,
          }),
          controls.stereoMapMode === "monoLossDb",
          "nonMonoLossMode"
        ),
        msRatioRangeDb: active(
          range("M/S Ratio Range", "dB", defaults.msRatioRangeDb, -96, 48, undefined, {
            constraints: [
              { kind: "ordered", lower: "min", upper: "max" },
              { kind: "includes", value: 0 },
            ],
          }),
          controls.stereoMapMode === "msRatioDb",
          "nonMsRatioMode"
        ),
      },
      { channelTopology }
    );
  }

  if (moduleId === "spatial-scope") {
    const camera = (schema) =>
      active(schema, controls.spatialScopeView === "spatial", "layeredView");
    return root({
      view: field("string", "View", "Speaker layout projection.", {
        default: defaults.view,
        options: ["layered", "spatial"],
        effective: true,
      }),
      threeD: camera(
        field("object", "3D", "Spatial camera angles.", {
          default: defaults.threeD,
          patchMode: "merge",
          properties: {
            azimuthDeg: camera(
              field("number", "Azimuth", "3D camera azimuth.", {
                unit: "deg",
                default: defaults.threeD.azimuthDeg,
                minimum: 0,
                exclusiveMaximum: 360,
              })
            ),
            elevationDeg: camera(
              field("number", "Elevation", "3D camera elevation.", {
                unit: "deg",
                default: defaults.threeD.elevationDeg,
                minimum: SPATIAL_MIN_ELEVATION_DEG,
                maximum: 90,
              })
            ),
          },
        })
      ),
      frequencyBands: field(
        "boolean",
        "Frequency Bands",
        "Show a filled frequency profile along each speaker direction.",
        { default: defaults.frequencyBands, effective: true }
      ),
      energyCenters: field(
        "boolean",
        "Energy Centers",
        "Show the energy center of each active bed.",
        { default: defaults.energyCenters, effective: true }
      ),
    });
  }
  throw new Error(`Unsupported panel module: ${String(moduleId)}.`);
}
