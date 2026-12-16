import { PANEL_ORIENTATIONS } from "../math/panelOrientation.js";
import { STATS_CANONICAL_ORDER, STATS_OPTIONS } from "./statsCatalog.js";
import { STEREO_MAP_MODES } from "../math/stereoMapMath.js";
import {
  ELEVATION_MAX_DEG,
  ELEVATION_MIN_DEG,
  HEIGHT_GAIN_MAX,
  HEIGHT_GAIN_MIN,
} from "../math/spectrogram3dProjection.js";
import { PEAK_DB_MAX, PEAK_DB_MIN, SPECTROGRAM_DB_MIN } from "../config/scales.js";
import { AXIS_VIEWPORTS } from "../workspace/axisViewports.js";
import { LEVEL_METER_CHOICE_FIELDS, normalizeLevelMeterChoices } from "./levelMeterReadouts.js";
import { clampNumber, isNumber, normalizeRange, readStored } from "./rangeNormalization.js";

export const SPATIAL_MIN_ELEVATION_DEG = (0.12 * 180) / Math.PI;

export const ORIENTATION_OPTIONS = [
  { id: "left-to-right", label: "→ Left to Right" },
  { id: "right-to-left", label: "← Right to Left" },
  { id: "top-to-bottom", label: "↓ Top to Bottom" },
  { id: "bottom-to-top", label: "↑ Bottom to Top" },
];

export const LOUDNESS_HISTORY_LAYER_OPTIONS = [
  { id: "momentary", label: "Momentary" },
  { id: "shortTerm", label: "Short-term" },
  { id: "ref", label: "Reference" },
];

export const LEVEL_METER_MODE_OPTIONS = [
  { id: "peak", label: "Peak" },
  { id: "rms", label: "RMS" },
  { id: "momentary", label: "Momentary" },
  { id: "shortTerm", label: "Short-term" },
];

export const LEVEL_METER_BAR_COLOR_OPTIONS = [
  { id: "gradient", label: "Gradient" },
  { id: "levelZones", label: "Level Zones" },
];

const SPATIAL_SCOPE_VIEW_OPTIONS = [
  { id: "layered", label: "Top" },
  { id: "spatial", label: "3D" },
];

export const VECTORSCOPE_MODE_OPTIONS = [
  { id: "lissajous", label: "Lissajous" },
  { id: "polarSample", label: "Polar Sample" },
  { id: "polarLevel", label: "Polar Level" },
];

/// Spectrogram view modes. The 2D/3D prefix is carried in the label because that is the
/// distinction users are choosing between; the ids stay short because they are persisted.
export const SPECTROGRAM_MODE_OPTIONS = [
  { id: "heatmap", label: "2D Heatmap" },
  { id: "lines", label: "3D Lines" },
  { id: "surface", label: "3D Surface" },
];

/// Frequency-axis smoothing. Distinct from Speed, which is the time axis. Ids are the wire
/// values parsed by `parse_octave_smoothing` in src-tauri/src/ipc/commands.rs.
export const SPECTRUM_OCTAVE_SMOOTHING_OPTIONS = [
  { id: "off", label: "Off", keyToken: "off" },
  { id: "1/12", label: "1/12 oct", keyToken: "12" },
  { id: "1/6", label: "1/6 oct", keyToken: "6" },
  { id: "1/3", label: "1/3 oct", keyToken: "3" },
];

const SPECTRUM_VIEW_IDS = ["combined", "lr", "ms"];

/// One string for both tabs: the Spectrum renders its own row, the Spectrogram takes it from the
/// ordered row list below, and the control means the same thing in each.
/// The Dock strip has no 3D mode, so it takes this sentence without the clause the panel adds.
export const SPECTROGRAM_DB_FLOOR_TOOLTIP =
  "Raises the bottom of the display range so the loud part of the signal gets the resolution " +
  "instead of the noise floor.";

export const SPECTRUM_TILT_TOOLTIP =
  "Lifts the display by this many dB per octave above 1 kHz and drops it by as much below, so " +
  "material that slopes downward reads level. Display only: it does not change what is measured.";

// All four meters use the same persisted and public choices.
export const MAX_HOLD_OPTIONS = [
  { id: "off", label: "Off" },
  { id: "decay", label: "Decay" },
  { id: "hold", label: "Hold" },
];

export const MAX_HOLD_IDS = ids(MAX_HOLD_OPTIONS);

export const STEREO_MAP_MODE_OPTIONS = [
  { id: STEREO_MAP_MODES.POSITION, label: "Position" },
  { id: STEREO_MAP_MODES.CORRELATION, label: "Correlation" },
  { id: STEREO_MAP_MODES.MONO_LOSS_DB, label: "Mono Loss" },
  { id: STEREO_MAP_MODES.MS_RATIO_DB, label: "M/S Ratio" },
];

/// Stereo Map kept one Grid switch per mode until they were merged into `stereoMapGrid`.
const LEGACY_STEREO_MAP_GRID_KEYS = [
  "stereoMapPositionGrid",
  "stereoMapCorrelationGrid",
  "stereoMapMonoLossGrid",
  "stereoMapMsRatioGrid",
];

export const GRID_TOOLTIP = "Show grid lines aligned with the chart axes.";

/// Every 3D-only row shares this condition; the 2D heatmap has no camera.
function is3dSpectrogram(controls) {
  return controls.spectrogramMode !== "heatmap";
}

function ids(options) {
  return options.map((option) => option.id);
}

function migrateMetricId(row, id) {
  return id === "dialogueOffset" && row.options.includes("loudnessToDialogueRatio")
    ? "loudnessToDialogueRatio"
    : id;
}

// ---------------------------------------------------------------------------
// The control table
//
// One row per persisted control: its default, the rule that repairs a stored
// value, and any key it used to be stored under. Everything that has an opinion
// about a control's range says it here and only here -- the dock and the panel
// axes read the row rather than restating the numbers, which is what they used
// to do (three copies of `-120, 0, 12` for the Spectrum dB range alone).
//
// `kind` picks the repair rule from KINDS below; a row that needs something no
// kind covers carries its own `normalize`. Row order is the key order of both
// DEFAULT_PANEL_CONTROLS and normalizePanelControls' output.
// ---------------------------------------------------------------------------

/// Shared by the Peak and RMS rows. The Dock's settings row reads it from the row's ui.tooltip.
const LEVEL_METER_THRESHOLD_TOOLTIP = "Levels where the bar turns warning and critical color.";

/// Warning and critical are repaired as a unit: each clamps to the scale and rounds, and a pair
/// out of order falls back to the defaults. Equal values are allowed and mean "no warning band".
function normalizeThresholdPair(row, raw) {
  const warning = Math.round(
    clampNumber(raw?.[row.minKey], row.absMin, row.absMax, row.defaultMin)
  );
  const critical = Math.round(
    clampNumber(raw?.[row.maxKey], row.absMin, row.absMax, row.defaultMax)
  );
  return warning <= critical
    ? { [row.minKey]: warning, [row.maxKey]: critical }
    : { [row.minKey]: row.defaultMin, [row.maxKey]: row.defaultMax };
}

/**
 * @param {string} mode
 * @param {string} minKey
 * @param {string} maxKey
 * @param {number} defaultMin
 * @param {number} defaultMax
 */
function levelMeterThresholdRow(mode, minKey, maxKey, defaultMin, defaultMax) {
  return {
    minKey,
    maxKey,
    defaultMin,
    defaultMax,
    absMin: PEAK_DB_MIN,
    absMax: PEAK_DB_MAX,
    normalize: normalizeThresholdPair,
    ui: {
      tab: "levelMeter",
      label: "Warning / Critical",
      widget: "thresholds",
      ariaLabel: `level meter ${mode} thresholds`,
      order: 80,
      tooltip: LEVEL_METER_THRESHOLD_TOOLTIP,
      showWhen: (controls) =>
        controls.levelMeterBarColors === "levelZones" && controls.levelMeterMode === mode,
    },
  };
}

const KINDS = {
  /**
   * One of a fixed id list; anything else falls back to the default.
   */
  enum(row, raw) {
    const value = readStored(raw, row);
    return row.options.includes(value) ? value : row.default;
  },

  boolean(row, raw) {
    const value = readStored(raw, row);
    return typeof value === "boolean" ? value : row.default;
  },

  number(row, raw) {
    const value = clampNumber(readStored(raw, row), row.min, row.max, row.default);
    return row.round ? Math.round(value) : value;
  },

  /**
   * Wraps into [0, 360) rather than clamping -- spinning past 360 in a drag is legitimate.
   */
  degrees(row, raw) {
    const value = readStored(raw, row);
    if (!isNumber(value)) return row.default;
    if (value >= 0 && value < 360) return value;
    return ((value % 360) + 360) % 360;
  },

  /**
   * A channel-index pair `{ x, y }`. `legacyMembers` names the fields a control used to store the
   * pair under, for the same reason `legacyKeys` exists one level up.
   */
  pair(row, raw) {
    const value = readStored(raw, row);
    if (value && isNumber(value.x) && isNumber(value.y)) return { x: value.x, y: value.y };
    const [legacyX, legacyY] = row.legacyMembers ?? [];
    if (value && isNumber(value[legacyX]) && isNumber(value[legacyY])) {
      return { x: value[legacyX], y: value[legacyY] };
    }
    return { ...row.default };
  },

  /**
   * A subset of known ids, deduped, unknown ids dropped, order as stored.
   */
  idList(row, raw) {
    const value = readStored(raw, row);
    if (!Array.isArray(value)) return [...row.default];
    const normalized = [];
    for (const id of value) {
      const migratedId = migrateMetricId(row, id);
      if (row.options.includes(migratedId) && !normalized.includes(migratedId)) {
        normalized.push(migratedId);
      }
    }
    return normalized;
  },

  /**
   * Every known id exactly once: stored order first, then the template backfills the rest.
   */
  orderedIdList(row, raw) {
    const value = readStored(raw, row);
    const ordered = [];
    if (Array.isArray(value)) {
      for (const id of value) {
        const migratedId = migrateMetricId(row, id);
        if (row.options.includes(migratedId) && !ordered.includes(migratedId)) {
          ordered.push(migratedId);
        }
      }
    }
    for (const id of row.options) {
      if (!ordered.includes(id)) ordered.push(id);
    }
    return ordered;
  },
};

// One membership flag per linkable axis kind, defaulting to linked. Panel controls are one flat
// shape shared by every module -- a spectrum keeps a `waveformCentroid` it never reads — so these
// live alongside the rest rather than being gated by module.
const AXIS_LINK_CONTROLS = Object.values(AXIS_VIEWPORTS).map((kind) => ({
  key: kind.linkKey,
  kind: "boolean",
  default: true,
}));

/**
 * The settings-panel face of a row: where it shows, what draws it, and the widget's own limits.
 * A control shown on more than one tab carries a list of these, one per tab, because the label,
 * position and `aria-label` are the tab's and not the control's.
 *
 * @typedef {{
 *   tab: string,
 *   label?: string,
 *   widget?: string,
 *   ariaLabel?: string,
 *   tooltip?: string,
 *   order?: number,
 *   options?: readonly any[],
 *   showWhen?: (controls: any) => boolean,
 *   resettable?: boolean,
 *   commitOnRelease?: boolean,
 *   min?: number,
 *   max?: number,
 *   step?: number,
 *   fixedMax?: number,
 *   suffix?: string,
 *   format?: (value: number) => string,
 * }} PanelControlRowUi
 */

/**
 * One row of the table. A single-value row has `key`, `kind` and `default`; a range row has
 * `minKey` / `maxKey` and their defaults and bounds instead. Read `key ?? minKey` for a row's
 * identity.
 *
 * @typedef {{
 *   key?: string,
 *   kind?: string,
 *   default?: any,
 *   options?: readonly string[],
 *   min?: number,
 *   max?: number,
 *   round?: boolean,
 *   legacyKeys?: string[],
 *   legacyMembers?: string[],
 *   minKey?: string,
 *   maxKey?: string,
 *   defaultMin?: number,
 *   defaultMax?: number,
 *   absMin?: number,
 *   absMax?: number,
 *   minSpan?: number,
 *   readMin?: (raw: any) => any,
 *   normalize?: (row: PanelControlRow, raw: any) => any,
 *   ui?: PanelControlRowUi | PanelControlRowUi[],
 * }} PanelControlRow
 */

/** @type {PanelControlRow[]} */
const CONTROLS = [
  {
    key: "levelMeterMode",
    kind: "enum",
    options: ids(LEVEL_METER_MODE_OPTIONS),
    default: "peak",
    ui: {
      tab: "levelMeter",
      label: "Mode",
      widget: "select",
      ariaLabel: "level meter mode",
      options: LEVEL_METER_MODE_OPTIONS,
    },
  },
  {
    key: "levelMeterRelease",
    kind: "enum",
    default: "medium",
    options: ["slow", "medium", "fast"],
    ui: {
      tab: "levelMeter",
      label: "Release",
      widget: "select",
      ariaLabel: "release",
      options: [
        { id: "slow", label: "Slow" },
        { id: "medium", label: "Medium" },
        { id: "fast", label: "Fast" },
      ],
      tooltip: "Peak bars fall at 12 (Slow), 24 (Medium) or 48 (Fast) dB/s.",
      showWhen: (controls) => controls.levelMeterMode === "peak",
    },
  },
  {
    key: "levelMeterMaxHold",
    kind: "enum",
    default: "off",
    options: MAX_HOLD_IDS,
    normalize(row, raw) {
      const mode = raw?.levelMeterMaxHold ?? raw?.levelMeterPeakHold;
      if (mode === "3s") return "decay";
      if (mode === "infinite") return "hold";
      return MAX_HOLD_IDS.includes(mode) ? mode : row.default;
    },
    ui: {
      tab: "levelMeter",
      label: "Max Hold",
      widget: "select",
      ariaLabel: "max hold",
      options: MAX_HOLD_OPTIONS,
      tooltip:
        "Decay shows a falling peak line. Click it to clear this panel. Hold shows Sample Peak Max. Clicking it resets that measurement across all Level Meters.",
      showWhen: (controls) => controls.levelMeterMode === "peak",
    },
  },
  ...[
    { tab: "loudness", order: 29 },
    { tab: "waveform", order: 39 },
    { tab: "spectrogram", order: 89 },
  ].map(({ tab, order }) => ({
    key: `${tab}Orientation`,
    kind: "enum",
    options: [...PANEL_ORIENTATIONS],
    default: "right-to-left",
    ui: {
      tab,
      label: "Orientation",
      widget: "select",
      ariaLabel: `${tab} orientation`,
      order,
      options: ORIENTATION_OPTIONS,
      tooltip: "The arrow shows how live history moves. New data enters from the opposite edge.",
      ...(tab === "spectrogram"
        ? { showWhen: (controls) => controls.spectrogramMode === "heatmap" }
        : {}),
    },
  })),
  {
    key: "levelMeterOrientation",
    kind: "enum",
    options: [...PANEL_ORIENTATIONS],
    default: "bottom-to-top",
    ui: {
      tab: "levelMeter",
      label: "Orientation",
      widget: "select",
      ariaLabel: "level meter orientation",
      order: 76,
      options: ORIENTATION_OPTIONS,
      tooltip: "The arrow points from lower to higher level.",
    },
  },
  { key: "levelMeterPlaybackMax", kind: "boolean", default: false },
  { key: "levelMeterValueMarker", kind: "boolean", default: false },
  { key: "levelMeterTpMaxMarker", kind: "boolean", default: false },
  ...LEVEL_METER_CHOICE_FIELDS.map(([, key, options]) => ({
    key,
    default: {},
    normalize: (row, raw) => {
      const value = raw?.[row.key];
      return normalizeLevelMeterChoices(
        row.key === "levelMeterReadoutByMode" && ["peakHold", "maxHold"].includes(value?.peak)
          ? { ...value, peak: "samplePeakMax" }
          : value,
        options
      );
    },
    ui: { tab: "levelMeter", widget: /** @type {const} */ ("customRow") },
  })),
  {
    key: "levelMeterBarColors",
    kind: "enum",
    options: ids(LEVEL_METER_BAR_COLOR_OPTIONS),
    default: "gradient",
    ui: {
      tab: "levelMeter",
      label: "Bar Colors",
      widget: "select",
      ariaLabel: "level meter bar colors",
      order: 75,
      options: LEVEL_METER_BAR_COLOR_OPTIONS,
      tooltip:
        "Gradient is appearance only. Level Zones color the bar by level: Warning / Critical for " +
        "Peak and RMS, the Loudness Profile's rules for Momentary and Short-term.",
    },
  },
  {
    key: "vectorscopePair",
    kind: "pair",
    default: { x: 0, y: 1 },
    // `custom` for the same reason as stereoMapPair below: the options are the device's.
    ui: { tab: "vectorscope", label: "Channel Pair", widget: "custom", order: 20 },
  },
  {
    key: "spatialScopeView",
    kind: "enum",
    options: ids(SPATIAL_SCOPE_VIEW_OPTIONS),
    default: "layered",
    ui: {
      tab: "spatial-scope",
      label: "View",
      widget: "select",
      ariaLabel: "spatial scope view",
      options: SPATIAL_SCOPE_VIEW_OPTIONS,
      order: 20,
    },
  },
  { key: "spatialScopeAzimuthDeg", kind: "degrees", default: (0.28 * 180) / Math.PI },
  {
    key: "spatialScopeElevationDeg",
    kind: "number",
    min: SPATIAL_MIN_ELEVATION_DEG,
    max: 90,
    default: (0.52 * 180) / Math.PI,
  },
  {
    key: "spatialScopeFrequencyBands",
    kind: "boolean",
    default: false,
    ui: {
      tab: "spatial-scope",
      widget: "switch",
      label: "Frequency Bands",
      ariaLabel: "spatial scope frequency bands",
      order: 40,
    },
  },
  {
    key: "spatialScopeEnergyCenters",
    kind: "boolean",
    default: false,
    ui: {
      tab: "spatial-scope",
      widget: "switch",
      label: "Energy Centers",
      ariaLabel: "spatial scope energy centers",
      order: 30,
    },
  },
  {
    key: "vectorscopeMode",
    kind: "enum",
    options: ids(VECTORSCOPE_MODE_OPTIONS),
    default: "lissajous",
    ui: {
      tab: "vectorscope",
      label: "Mode",
      widget: "select",
      ariaLabel: "vectorscope mode",
      options: VECTORSCOPE_MODE_OPTIONS,
      order: 10,
    },
  },
  {
    key: "vectorscopePolarSamplePersistenceMs",
    kind: "number",
    min: 0,
    max: 1000,
    default: 400,
    ui: {
      tab: "vectorscope",
      label: "Persistence",
      widget: "slider",
      ariaLabel: "vectorscope polar sample persistence",
      order: 30,
      step: 50,
      format: (value) => `${value.toFixed(0)} ms`,
      tooltip:
        "Controls how long Polar Sample points remain visible. 0 ms shows only the newest samples.",
      showWhen: (controls) => controls.vectorscopeMode === "polarSample",
    },
  },
  {
    key: "vectorscopePolarLevelMaxHold",
    default: "off",
    normalize(row, raw) {
      const mode = raw?.vectorscopePolarLevelMaxHold ?? raw?.vectorscopePolarLevelPeakHold;
      if (MAX_HOLD_IDS.includes(mode)) return mode;
      return mode === true ? "hold" : row.default;
    },
    ui: {
      tab: "vectorscope",
      label: "Max Hold",
      widget: "select",
      options: MAX_HOLD_OPTIONS,
      tooltip:
        "Decay briefly retains each direction’s peak before it falls. Hold keeps it until cleared.",
      ariaLabel: "vectorscope polar level max hold",
      order: 40,
      showWhen: (controls) => controls.vectorscopeMode === "polarLevel",
    },
  },
  {
    key: "spectrumChannel",
    default: { type: "pair", x: 0, y: 1 },
    normalize(row, raw) {
      const value = readStored(raw, row);
      if (value?.type === "single" && isNumber(value.ch)) return { type: "single", ch: value.ch };
      if (value?.type === "pair" && isNumber(value.x) && isNumber(value.y)) {
        return { type: "pair", x: value.x, y: value.y };
      }
      return { ...row.default };
    },
    // `custom` on both tabs: the channels on offer are the device's, and the row is absent for a
    // stereo source.
    ui: [
      { tab: "spectrum", label: "Channel", widget: "custom", order: 10 },
      { tab: "spectrogram", label: "Channel", widget: "custom", order: 5 },
    ],
  },
  {
    key: "spectrumView",
    kind: "enum",
    options: SPECTRUM_VIEW_IDS,
    default: "combined",
    // `custom`: the row exists only for a channel pair, and its label carries the curve legend.
    ui: { tab: "spectrum", label: "View", widget: "custom", order: 20 },
  },
  {
    /// Decay and Hold both track the smoothed spectrum in the frontend.
    /// They are one choice rather than two switches because they are
    /// two readings of the same fill: drawing both at once produced three overlapping shapes per
    /// curve, doubled in L/R and M/S.
    ///
    /// The older keys are read here and nowhere else. Decay wins when a stored record carries
    /// both, because Decay is the one users have actually been running.
    key: "spectrumMaxHold",
    default: "off",
    normalize(row, raw) {
      const mode = raw?.spectrumMaxHold ?? raw?.spectrumPeakHold;
      if (MAX_HOLD_IDS.includes(mode)) return mode;
      const stored = raw?.spectrumMaxMode;
      if (MAX_HOLD_IDS.includes(stored)) return stored;
      if (
        raw?.spectrumMaxDecay === true ||
        raw?.spectrumMaxHold === true ||
        raw?.spectrumPeakHold === true
      ) {
        return "decay";
      }
      if (raw?.spectrumMaxHoldTrace === true) return "hold";
      return row.default;
    },
    ui: {
      tab: "spectrum",
      label: "Max Hold",
      widget: "select",
      ariaLabel: "spectrum max hold",
      options: MAX_HOLD_OPTIONS,
      order: 30,
      tooltip:
        "What the filled area shows. Decay holds each band's peak briefly, then lets it fall. Hold keeps the highest level since it was selected — click the edge of the fill to clear it.",
    },
  },
  {
    key: "spectrumPeakMarkers",
    normalize: (row, raw) => (raw?.spectrumPeakMarkers ?? raw?.spectrumPeakLabels) === true,
    kind: "boolean",
    default: false,
    ui: {
      tab: "spectrum",
      label: "Peak Markers",
      widget: "switch",
      ariaLabel: "spectrum peak markers",
      order: 75,
      tooltip:
        "Mark prominent peaks on the current curve with their frequencies, even when Max Hold is off.",
    },
  },
  {
    /// spectrumSpeedPercent was named spectrumSmoothingPercent until the frequency-smoothing
    /// control arrived and needed the "smoothing" name. Presets written before the rename still
    /// carry the old key; normalizing rewrites it, so this only has to survive one load per
    /// stored preset.
    key: "spectrumSpeedPercent",
    kind: "number",
    min: 0,
    max: 100,
    default: 25,
    legacyKeys: ["spectrumSmoothingPercent"],
    ui: {
      tab: "spectrum",
      label: "Speed",
      widget: "slider",
      ariaLabel: "spectrum speed",
      order: 50,
      step: 1,
      format: (value) => `${value.toFixed(0)}%`,
      // In the Spectrum request key -- see SettingsSlider's commitOnRelease note.
      commitOnRelease: true,
    },
  },
  {
    key: "spectrumTiltDbPerOctave",
    kind: "number",
    min: 0,
    max: 6,
    default: 3,
    // One control, two tabs: each places it among its own rows and names it for itself.
    ui: [
      {
        tab: "spectrum",
        label: "Tilt",
        widget: "slider",
        ariaLabel: "spectrum tilt",
        order: 60,
        step: 0.25,
        format: (value) => `${value.toFixed(2)} dB/oct`,
        tooltip: SPECTRUM_TILT_TOOLTIP,
      },
      {
        tab: "spectrogram",
        label: "Tilt",
        widget: "slider",
        ariaLabel: "spectrogram tilt",
        order: 15,
        step: 0.25,
        format: (value) => `${value.toFixed(2)} dB/oct`,
        tooltip: SPECTRUM_TILT_TOOLTIP,
      },
    ],
  },
  {
    key: "spectrumOctaveSmoothing",
    kind: "enum",
    options: ids(SPECTRUM_OCTAVE_SMOOTHING_OPTIONS),
    default: "off",
    ui: [
      {
        tab: "spectrum",
        label: "Smoothing",
        widget: "choiceSelect",
        ariaLabel: "spectrum octave smoothing",
        options: SPECTRUM_OCTAVE_SMOOTHING_OPTIONS,
        order: 70,
        tooltip:
          "Averages the curve across frequency to show tonal balance instead of individual partials. Speed smooths over time; this smooths over frequency.",
      },
      {
        tab: "spectrogram",
        label: "Smoothing",
        widget: "choiceSelect",
        ariaLabel: "spectrogram octave smoothing",
        options: SPECTRUM_OCTAVE_SMOOTHING_OPTIONS,
        order: 20,
        tooltip:
          "Averages the curve across frequency to show tonal balance instead of individual partials. Applies in both 2D and 3D.",
      },
    ],
  },
  {
    kind: "logRange",
    minKey: "spectrumXMinFreq",
    maxKey: "spectrumXMaxFreq",
    defaultMin: 20,
    defaultMax: 20000,
    absMin: 20,
    absMax: 20000,
    minSpan: 1,
    ui: {
      tab: "spectrum",
      label: "Frequency Range",
      widget: "range",
      ariaLabel: "spectrum frequency range",
      order: 90,
    },
  },
  {
    kind: "linearRange",
    minKey: "spectrumYMinDb",
    maxKey: "spectrumYMaxDb",
    defaultMin: -96,
    defaultMax: -12,
    absMin: -120,
    absMax: 0,
    minSpan: 12,
    ui: {
      tab: "spectrum",
      label: "Level Range",
      suffix: "dB",
      widget: "range",
      ariaLabel: "spectrum level range",
      order: 85,
    },
    /// The min was once stored as a span below the max (`spectrumYRangeDb`) rather than as an
    /// absolute bound. Convert before the shared range repair sees it.
    readMin(raw) {
      if (isNumber(raw?.spectrumYMinDb) || !isNumber(raw?.spectrumYRangeDb)) {
        return raw?.spectrumYMinDb;
      }
      return (
        clampNumber(raw?.spectrumYMaxDb, -120, 0, -12) -
        clampNumber(raw.spectrumYRangeDb, 12, 126, 84)
      );
    },
  },
  {
    kind: "logRange",
    minKey: "spectrogramYMinFreq",
    maxKey: "spectrogramYMaxFreq",
    defaultMin: 20,
    defaultMax: 20000,
    absMin: 20,
    absMax: 20000,
    minSpan: 1,
    ui: {
      tab: "spectrogram",
      label: "Frequency Range",
      widget: "range",
      ariaLabel: "spectrogram frequency range",
      order: 90,
    },
  },
  {
    key: "spectrogramDbFloor",
    kind: "number",
    min: -96,
    max: -12,
    default: SPECTROGRAM_DB_MIN,
    ui: {
      tab: "spectrogram",
      label: "dB Floor",
      widget: "slider",
      ariaLabel: "spectrogram db floor",
      order: 30,
      step: 1,
      format: (value) => `${value.toFixed(0)} dB`,
      tooltip: `${SPECTROGRAM_DB_FLOOR_TOOLTIP} Applies in both 2D and 3D.`,
    },
  },
  {
    key: "spectrogramMode",
    kind: "enum",
    options: ids(SPECTROGRAM_MODE_OPTIONS),
    default: "heatmap",
    ui: {
      tab: "spectrogram",
      label: "Mode",
      widget: "select",
      ariaLabel: "spectrogram mode",
      order: 10,
      options: SPECTROGRAM_MODE_OPTIONS,
      tooltip:
        "3D is a presentation view of the waterfall surface. There is no hover readout in 3D -- switch back to 2D Heatmap to read exact values.",
    },
  },
  {
    key: "spectrogram3dColorize",
    kind: "boolean",
    default: true,
    ui: {
      tab: "spectrogram",
      label: "Colorize",
      widget: "switch",
      ariaLabel: "spectrogram 3d colorize",
      order: 70,
      showWhen: is3dSpectrogram,
    },
  },
  {
    // Ranges come from the projection, which is the thing that actually has an opinion about
    // them; see the export there for why they are not restated.
    key: "spectrogram3dHeightGain",
    kind: "number",
    min: HEIGHT_GAIN_MIN,
    max: HEIGHT_GAIN_MAX,
    default: 1,
    ui: {
      tab: "spectrogram",
      label: "Height Scale",
      widget: "slider",
      ariaLabel: "spectrogram 3d height scale",
      order: 60,
      step: 0.05,
      format: (value) => `${value.toFixed(2)}x`,
      showWhen: is3dSpectrogram,
    },
  },
  {
    key: "spectrogram3dAzimuthDeg",
    kind: "degrees",
    default: 135,
    ui: {
      tab: "spectrogram",
      label: "Azimuth",
      widget: "slider",
      ariaLabel: "spectrogram 3d azimuth",
      order: 50,
      // The slider stops one degree short of a full turn; the row itself wraps, so 359 and 0 are
      // neighbours rather than the two ends of a range.
      min: 0,
      max: 359,
      step: 1,
      format: (value) => `${value.toFixed(0)}\u00b0`,
      resettable: true,
      showWhen: is3dSpectrogram,
    },
  },
  {
    /// Clamped at both ends; the projection's own doc says why those two ends.
    key: "spectrogram3dElevationDeg",
    kind: "number",
    min: ELEVATION_MIN_DEG,
    max: ELEVATION_MAX_DEG,
    default: 60,
    ui: {
      tab: "spectrogram",
      label: "Elevation",
      widget: "slider",
      ariaLabel: "spectrogram 3d elevation",
      order: 40,
      step: 1,
      format: (value) => `${value.toFixed(0)}\u00b0`,
      resettable: true,
      showWhen: is3dSpectrogram,
    },
  },
  {
    // Surfaced as "Grid": it draws the floor grid, and "Floor" sat one row below "dB Floor" with
    // no relation to it. The key keeps the old name -- it is persisted, and renaming it would
    // need a migration to buy nothing a reader of this line does not already get.
    key: "spectrogram3dFloor",
    kind: "boolean",
    default: false,
    ui: {
      tab: "spectrogram",
      label: "Grid",
      widget: "switch",
      ariaLabel: "spectrogram 3d grid",
      order: 80,
      showWhen: is3dSpectrogram,
    },
  },
  {
    kind: "linearRange",
    minKey: "loudnessYMinDb",
    maxKey: "loudnessYMaxDb",
    defaultMin: -64,
    defaultMax: 0,
    absMin: -64,
    absMax: 0,
    minSpan: 12,
    ui: {
      tab: "loudness",
      label: "Loudness Range",
      suffix: "LUFS",
      widget: "range",
      ariaLabel: "loudness range",
      order: 30,
    },
  },
  levelMeterThresholdRow("peak", "levelMeterPeakWarningDb", "levelMeterPeakCriticalDb", -6, -1),
  levelMeterThresholdRow("rms", "levelMeterRmsWarningDb", "levelMeterRmsCriticalDb", -18, -9),
  {
    kind: "linearRange",
    minKey: "levelMeterYMinDb",
    maxKey: "levelMeterYMaxDb",
    defaultMin: -60,
    defaultMax: 3,
    absMin: -60,
    absMax: 3,
    minSpan: 12,
    // `customRow`: the Level Meter's range row reads and writes one of two stored pairs depending
    // on the mode, which a one-key row cannot express, so the settings surface supplies the whole
    // row. It is in the table anyway so that its position is an `order` like every other row's --
    // a row rendered after the table's output would be unreachable from here.
    ui: { tab: "levelMeter", widget: "customRow", order: 90 },
  },
  {
    key: "statsVisibleIds",
    kind: "idList",
    options: ids(STATS_OPTIONS),
    default: [
      "momentary",
      "shortTerm",
      "integrated",
      "momentaryMax",
      "shortTermMax",
      "lra",
      "psr",
      "plr",
    ],
    // `customRow`: one sortable list edits this key and statsOrder together.
    ui: { tab: "stats", widget: "customRow" },
  },
  {
    key: "statsOrder",
    kind: "orderedIdList",
    options: [...STATS_CANONICAL_ORDER],
    default: [...STATS_CANONICAL_ORDER],
  },
  {
    key: "loudnessHistoryVisibleLayerIds",
    kind: "idList",
    options: ids(LOUDNESS_HISTORY_LAYER_OPTIONS),
    default: ["momentary", "shortTerm", "ref"],
    // `custom`: which layers are on offer depends on the active Loudness Profile.
    ui: { tab: "loudness", label: "Layers", widget: "custom", order: 10 },
  },
  {
    key: "loudnessGrid",
    kind: "boolean",
    default: false,
    ui: {
      tab: "loudness",
      label: "Grid",
      widget: "switch",
      ariaLabel: "loudness grid",
      tooltip: GRID_TOOLTIP,
      order: 20,
    },
  },
  {
    key: "spectrumGrid",
    kind: "boolean",
    default: false,
    ui: {
      tab: "spectrum",
      label: "Grid",
      widget: "switch",
      ariaLabel: "spectrum grid",
      tooltip: GRID_TOOLTIP,
      order: 80,
    },
  },
  {
    key: "stereoMapMode",
    kind: "enum",
    options: Object.values(STEREO_MAP_MODES),
    default: STEREO_MAP_MODES.POSITION,
    ui: {
      tab: "stereo-map",
      label: "Mode",
      widget: "select",
      ariaLabel: "stereo map mode",
      options: STEREO_MAP_MODE_OPTIONS,
      order: -10,
    },
  },
  {
    /// One switch for every mode, as on the other panels. Presets and settings saved while each
    /// mode had its own switch still carry those keys: the Grid is on when any of them was.
    key: "stereoMapGrid",
    kind: "boolean",
    default: false,
    normalize(row, raw) {
      if (typeof raw?.[row.key] === "boolean") return raw[row.key];
      return LEGACY_STEREO_MAP_GRID_KEYS.some((key) => raw?.[key] === true);
    },
    ui: {
      tab: "stereo-map",
      label: "Grid",
      widget: "switch",
      ariaLabel: "stereo map grid",
      tooltip: GRID_TOOLTIP,
      order: 80,
    },
  },
  {
    /// Stored as `{ x, y }` like every other channel-index pair. It was `{ first, second }` until
    /// the Dock and the panel were put on one set of keys; the analysis request payload still
    /// says `{ first, second }`, because that shape belongs to the Rust request type, not here.
    /// Only shape/type is validated at this point; falling back to a pair the current channel
    /// count offers happens in analysis/effectiveChannels.js, same split as vectorscopePair, and
    /// never rewrites the stored pair.
    key: "stereoMapPair",
    kind: "pair",
    legacyMembers: ["first", "second"],
    default: { x: 0, y: 1 },
    // The widget is supplied by the settings surface, because the options are the channel pairs
    // the current device offers, not anything the table knows. The row still owns where the
    // control sits among the others.
    ui: { tab: "stereo-map", label: "Channel Pair", widget: "custom" },
  },
  {
    key: "stereoMapMaxHold",
    default: "off",
    normalize(row, raw) {
      const mode = raw?.stereoMapMaxHold ?? raw?.stereoMapPeakHold;
      if (MAX_HOLD_IDS.includes(mode)) return mode;
      return raw?.stereoMapHold === true ? "hold" : row.default;
    },
    ui: {
      tab: "stereo-map",
      label: "Max Hold",
      widget: "select",
      options: MAX_HOLD_OPTIONS,
      tooltip: "Decay briefly retains each band’s extremes. Hold keeps them until cleared.",
      ariaLabel: "stereo map max hold",
    },
  },
  {
    key: "stereoMapSpeedPercent",
    kind: "number",
    min: 0,
    max: 100,
    default: 50,
    ui: {
      tab: "stereo-map",
      label: "Speed",
      widget: "slider",
      ariaLabel: "stereo map speed",
      step: 1,
      format: (value) => `${value.toFixed(0)}%`,
      // In the Stereo Map request key -- see SettingsSlider's commitOnRelease note.
      commitOnRelease: true,
    },
  },
  {
    key: "stereoMapOctaveSmoothing",
    kind: "enum",
    options: ids(SPECTRUM_OCTAVE_SMOOTHING_OPTIONS),
    default: "1/12",
    ui: {
      tab: "stereo-map",
      label: "Smoothing",
      widget: "choiceSelect",
      ariaLabel: "stereo map octave smoothing",
      options: SPECTRUM_OCTAVE_SMOOTHING_OPTIONS,
      tooltip:
        "Averages the primitives across frequency before deriving Mode values. Speed smooths over time; this smooths over frequency.",
    },
  },
  {
    key: "stereoMapEnergyFadePercent",
    kind: "number",
    min: 0,
    max: 100,
    default: 75,
    ui: {
      tab: "stereo-map",
      label: "Energy Fade Strength",
      widget: "slider",
      ariaLabel: "stereo map energy fade strength",
      step: 1,
      format: (value) => `${value.toFixed(0)}%`,
      tooltip:
        "Controls how strongly low-energy frequency bands fade. 0% keeps every band above the gate fully visible; 100% matches the original fade.",
    },
  },
  {
    key: "stereoMapColorBlendPercent",
    kind: "number",
    min: 0,
    max: 100,
    default: 50,
    ui: {
      tab: "stereo-map",
      label: "Color Blend",
      widget: "slider",
      ariaLabel: "stereo map color blend",
      step: 1,
      format: (value) => `${value.toFixed(0)}%`,
      tooltip:
        "Controls the width of Position's Primary/Secondary color transition around center. 0% is a hard split; 100% blends across the full range.",
      showWhen: (controls) => controls.stereoMapMode === STEREO_MAP_MODES.POSITION,
    },
  },
  {
    kind: "logRange",
    minKey: "stereoMapXMinFreq",
    maxKey: "stereoMapXMaxFreq",
    defaultMin: 20,
    defaultMax: 20000,
    absMin: 20,
    absMax: 20000,
    minSpan: 1,
    ui: {
      tab: "stereo-map",
      label: "Frequency Range",
      widget: "range",
      ariaLabel: "stereo map frequency range",
      order: 90,
    },
  },
  {
    key: "stereoMapMonoLossYMinDb",
    kind: "number",
    min: -60,
    max: -6,
    default: -24,
    ui: {
      tab: "stereo-map",
      label: "Level Range",
      suffix: "dB",
      widget: "rangeMin",
      ariaLabel: "stereo map mono loss level range",
      order: 85,
      // Mono Loss is a loss, so the upper bound is fixed at 0 dB; only the floor is editable.
      fixedMax: 0,
      showWhen: (controls) => controls.stereoMapMode === STEREO_MAP_MODES.MONO_LOSS_DB,
    },
  },
  {
    /// M/S Ratio's Y range has no minimum span, only the design's "must include 0 dB" constraint:
    /// each bound clamps to the panel's absolute limits independently, then a bound that ends up
    /// on the wrong side of zero snaps to zero rather than being repaired against the other bound.
    minKey: "stereoMapMsRatioYMinDb",
    maxKey: "stereoMapMsRatioYMaxDb",
    defaultMin: -48,
    defaultMax: 24,
    absMin: -96,
    absMax: 48,
    ui: {
      tab: "stereo-map",
      label: "Level Range",
      suffix: "dB",
      widget: "range",
      ariaLabel: "stereo map m/s ratio level range",
      order: 85,
      showWhen: (controls) => controls.stereoMapMode === STEREO_MAP_MODES.MS_RATIO_DB,
    },
    normalize(row, raw) {
      let min = clampNumber(raw?.[row.minKey], row.absMin, row.absMax, row.defaultMin);
      let max = clampNumber(raw?.[row.maxKey], row.absMin, row.absMax, row.defaultMax);
      if (min > 0) min = 0;
      if (max < 0) max = 0;
      return { [row.minKey]: min, [row.maxKey]: max };
    },
  },
  {
    key: "waveformFrequencyColor",
    kind: "boolean",
    default: false,
    ui: {
      tab: "waveform",
      label: "Frequency Color",
      widget: "switch",
      ariaLabel: "waveform frequency color",
      order: 10,
    },
  },
  {
    /// The two splits are repaired as a unit: a stored pair that is out of order is not repaired
    /// bound by bound, both fall back to their defaults.
    minKey: "waveformLowMidSplitHz",
    maxKey: "waveformMidHighSplitHz",
    defaultMin: 200,
    defaultMax: 2000,
    absMin: 20,
    absMax: 20000,
    // `customRow`: the pair is two labelled rows, each refusing a value on the wrong side of the
    // other, which no single widget draws.
    ui: {
      tab: "waveform",
      widget: "customRow",
      order: 20,
      showWhen: (controls) => controls.waveformFrequencyColor,
    },
    normalize(row, raw) {
      const lowMid = Math.round(
        clampNumber(raw?.[row.minKey], row.absMin, row.absMax, row.defaultMin)
      );
      const midHigh = Math.round(
        clampNumber(raw?.[row.maxKey], row.absMin, row.absMax, row.defaultMax)
      );
      return lowMid < midHigh
        ? { [row.minKey]: lowMid, [row.maxKey]: midHigh }
        : { [row.minKey]: row.defaultMin, [row.maxKey]: row.defaultMax };
    },
  },
  {
    key: "waveformAmplitudeRangeDbfs",
    kind: "number",
    min: -48,
    max: 0,
    round: true,
    default: 0,
    ui: {
      tab: "waveform",
      label: "Amplitude Range",
      widget: "number",
      suffix: "dBFS",
      ariaLabel: "waveform amplitude range",
      order: 40,
      tooltip: "Level at both edges of each channel. Lower values enlarge the waveform.",
    },
  },
  {
    key: "waveformCentroid",
    kind: "boolean",
    default: false,
    ui: {
      tab: "waveform",
      label: "Centroid",
      widget: "switch",
      ariaLabel: "waveform centroid",
      order: 30,
    },
  },
  {
    key: "historyWindowSec",
    kind: "number",
    min: AXIS_VIEWPORTS.time.minWindowSec,
    max: Number.MAX_SAFE_INTEGER,
    default: AXIS_VIEWPORTS.time.defaultWindowSec,
    // The Time Range row, anchored here because this is the control it edits. `customRow` for the
    // same reason as the Level Meter range above: the row owns its own label and axis-link toggle,
    // and its value comes from the live history viewport rather than from a panel control.
    // One face per tab that has a time axis.
    ui: [
      { tab: "spectrogram", widget: "customRow", order: 100 },
      { tab: "waveform", widget: "customRow", order: 41 },
      { tab: "loudness", widget: "customRow", order: 40 },
    ],
  },
  {
    key: "historyOffsetSec",
    kind: "number",
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
    default: 0,
  },
  ...AXIS_LINK_CONTROLS,
];

/**
 * A row's contribution to a normalized record: `{ key: value }`, or both bounds for a range.
 */
function normalizeRow(row, raw) {
  const source = row.readMin ? { ...raw, [row.minKey]: row.readMin(raw) } : raw;
  if (row.normalize) {
    const value = row.normalize(row, source);
    return row.key ? { [row.key]: value } : value;
  }
  if (row.minKey) return normalizeRange(row, source);
  return { [row.key]: KINDS[row.kind](row, source) };
}

/** @returns {import("../workspace/types.js").PanelControls} */
function buildDefaults() {
  // Filled in row by row below; complete once the loop has run.
  const defaults = /** @type {import("../workspace/types.js").PanelControls} */ ({});
  for (const row of CONTROLS) {
    if (row.key) {
      defaults[row.key] = Array.isArray(row.default)
        ? [...row.default]
        : row.default && typeof row.default === "object"
          ? { ...row.default }
          : row.default;
      continue;
    }
    defaults[row.minKey] = row.defaultMin;
    defaults[row.maxKey] = row.defaultMax;
  }
  return defaults;
}

export const DEFAULT_PANEL_CONTROLS = buildDefaults();

/**
 * @returns {import("../workspace/types.js").PanelControls}
 */
export function normalizePanelControls(raw) {
  if (raw?.spatialScopeMode === "frequency" && raw.spatialScopeFrequencyBands === undefined) {
    raw = { ...raw, spatialScopeFrequencyBands: true, spatialScopeView: "spatial" };
  }
  const normalized = /** @type {import("../workspace/types.js").PanelControls} */ ({});
  for (const row of CONTROLS) {
    Object.assign(normalized, normalizeRow(row, raw));
  }
  return normalized;
}

/**
 * The face a row shows on one tab, or undefined when the row is not on that tab.
 * @param {PanelControlRow} row
 * @param {string} tab
 * @returns {PanelControlRowUi | undefined}
 */
export function panelControlRowFace(row, tab) {
  if (Array.isArray(row.ui)) return row.ui.find((face) => face.tab === tab);
  return row.ui?.tab === tab ? row.ui : undefined;
}

/**
 * The rows one settings tab renders, in table order, each with `ui` resolved to that tab's face. A
 * row carries its own label, widget and visibility rule, so a new control appears in the settings
 * panel by being added to the table -- there is no second list of controls to keep in step.
 * @param {string} tab
 * @returns {(PanelControlRow & { ui: PanelControlRowUi })[]}
 */
export function panelControlUiRows(tab) {
  return CONTROLS.flatMap((row) => {
    const ui = panelControlRowFace(row, tab);
    return ui ? [{ ...row, ui }] : [];
  }).sort((a, b) => (a.ui.order ?? 0) - (b.ui.order ?? 0));
}

const ROW_BY_KEY = new Map();
const RANGE_ROW_BY_MIN_KEY = new Map();
for (const row of CONTROLS) {
  if (row.key) ROW_BY_KEY.set(row.key, row);
  else RANGE_ROW_BY_MIN_KEY.set(row.minKey, row);
}

/**
 * Repairs one control's value by its own row. For surfaces that store the same control under a
 * different key -- the Dock does -- so that the repair rule lives in one place even where the key
 * names do not match.
 */
/**
 * Repairs one control's value by its own row. For surfaces that store the same control under a
 * different key -- the Dock does -- so that the repair rule lives in one place even where the key
 * names do not match.
 * @param {string} key
 */
export function normalizePanelControlValue(key, value) {
  const row = ROW_BY_KEY.get(key);
  if (!row) throw new Error(`Unknown panel control: ${key}`);
  return normalizeRow(row, { [key]: value })[key];
}

/** The range counterpart of normalizePanelControlValue, keyed by the range's min key. */
/**
 * The range counterpart of normalizePanelControlValue, keyed by the range's min key.
 * @param {string} minKey
 */
export function normalizePanelControlRange(minKey, rawMin, rawMax) {
  const row = RANGE_ROW_BY_MIN_KEY.get(minKey);
  if (!row) throw new Error(`Unknown panel control range: ${minKey}`);
  return normalizeRow(row, { [row.minKey]: rawMin, [row.maxKey]: rawMax });
}
