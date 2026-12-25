import { fmtMetric, isMetricDisplayable } from "../math/formatMath.js";

// Only these two metrics can tint the traces in a Loudness chart.
export function loudnessTraceRules(profile) {
  const rules = profile?.rules ?? [];
  return {
    momentaryRules: rules.filter((rule) => rule.metricId === "momentary"),
    shortTermRules: rules.filter((rule) => rule.metricId === "shortTerm"),
  };
}

const CORRELATION_SIGNAL_FLOOR_DB = -90;

export const STATS_META = {
  momentary: {
    label: "Momentary",
    shortLabel: "M",
    unit: "LUFS",
    hint: "Loudness over a 400ms window",
  },
  shortTerm: {
    label: "Short-term",
    shortLabel: "ST",
    unit: "LUFS",
    hint: "Loudness over a 3s window",
  },
  integrated: {
    label: "Integrated",
    shortLabel: "I",
    unit: "LUFS",
    hint: "Loudness over the complete current measurement or file, using the −70 LUFS absolute and −10 LU relative gates",
  },
  momentaryMax: {
    label: "Momentary Max",
    shortLabel: "M Max",
    unit: "LUFS",
    hint: "Highest Momentary (400ms) loudness in the current measurement or file",
  },
  shortTermMax: {
    label: "Short-term Max",
    shortLabel: "ST Max",
    unit: "LUFS",
    hint: "Highest Short-term (3s) loudness in the current measurement or file",
  },
  lra: {
    label: "Loudness Range",
    shortLabel: "LRA",
    unit: "LU",
    hint: "LRA, loudness range over the complete current measurement or file",
  },
  psr: {
    label: "Short-term Dynamics",
    shortLabel: "PSR",
    unit: "dB",
    hint: "PSR, measurement or file True Peak Max relative to current Short-term loudness",
  },
  plr: {
    label: "Integrated Dynamics",
    shortLabel: "PLR",
    unit: "dB",
    hint: "PLR, True Peak Max relative to Integrated loudness over the measurement or file",
  },
  dialogueCoverage: {
    label: "Dialogue Coverage",
    shortLabel: "Dlg Cov",
    unit: "%",
    hint: "Share of valid measurement time automatically classified as dialogue; a PLVS auxiliary metric",
  },
  dialogueIntegrated: {
    label: "Dialogue Loudness",
    shortLabel: "DL",
    unit: "LUFS",
    hint: "BS.1770 loudness over automatically detected dialogue, using the −70 LUFS absolute gate without the programme-relative gate",
  },
  dialogueRange: {
    label: "Dialogue Range",
    shortLabel: "Dlg Rng",
    unit: "LU",
    hint: "Weighted 10th–95th percentile variation of dialogue-masked 3s loudness; a PLVS auxiliary metric",
  },
  loudnessToDialogueRatio: {
    label: "Loudness-to-Dialogue Ratio",
    shortLabel: "LDR",
    unit: "LU",
    hint: "LDR, Programme Loudness minus Dialogue Loudness over the same measurement or file",
  },
  truePeak: {
    label: "True Peak Max",
    shortLabel: "TP Max",
    unit: "dBTP",
    hint: "Highest inter-sample (true) peak level in the current measurement or file",
  },
  correlation: {
    label: "Correlation",
    shortLabel: "Corr",
    unit: "",
    hint: "Phase correlation of the stereo pair (+1 in phase, −1 out of phase)",
  },
  sideToMid: {
    label: "Side/Mid",
    shortLabel: "S/M",
    unit: "dB",
    hint: "Side energy relative to Mid energy for the selected stereo pair",
  },
};

export const STATS_CANONICAL_ORDER = [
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
];

export const DIALOGUE_STAT_IDS = new Set([
  "dialogueCoverage",
  "dialogueIntegrated",
  "dialogueRange",
  "loudnessToDialogueRatio",
]);

/// Decimals the readout shows. Anything not listed goes through `fmtMetric`, which is fixed at 1.
/// Editors round to this so a typed threshold can never be finer than the number it is judged
/// against -- a rule of `-23.04` against a panel reading `-23.0` fails with nothing on screen to
/// explain it.
const STAT_DECIMALS = { correlation: 2, dialogueCoverage: 0 };

/// @returns {number} decimals for `metricId`, defaulting to the 1 that `fmtMetric` renders.
/**
 * @param {string} metricId
 */
export function statDecimals(metricId) {
  return STAT_DECIMALS[metricId] ?? 1;
}

/// Round `value` to what the panel can show for `metricId`. Non-finite input passes through.
/**
 * @param {string} metricId
 */
export function roundToStatPrecision(metricId, value) {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** statDecimals(metricId);
  return Math.round(value * factor) / factor;
}

/// Match the Stats readout, including metrics formatted directly with toFixed.
export function statReadingValue(metricId, value) {
  if (!Number.isFinite(value)) return value;
  if (
    metricId === "correlation" ||
    metricId === "dialogueCoverage" ||
    metricId === "sideToMid" ||
    metricId === "loudnessToDialogueRatio"
  ) {
    return Number(value.toFixed(statDecimals(metricId)));
  }
  return roundToStatPrecision(metricId, value);
}

export const STATS_OPTIONS = STATS_CANONICAL_ORDER.map((id) => ({
  id,
  label: STATS_META[id].label,
  hint: STATS_META[id].hint,
}));

export function ldrText(dialogueIntegrated, integrated) {
  if (!Number.isFinite(dialogueIntegrated) || !Number.isFinite(integrated)) return "-";
  const d = integrated - dialogueIntegrated;
  return `${d >= 0 ? "+" : "-"}${Math.abs(d).toFixed(1)}`;
}

export function hasCorrelationSignal(displayAudio) {
  const peakDb = displayAudio?.peakDb;
  if (Array.isArray(peakDb)) {
    return peakDb.some((v) => Number.isFinite(v) && v > CORRELATION_SIGNAL_FLOOR_DB);
  }
  return true;
}

/** Whether a raw reading has a numeric representation in the Stats panel. */
export function isStatReadingVisible(metricId, value, displayAudio) {
  switch (metricId) {
    case "correlation":
    case "sideToMid":
      return Number.isFinite(value) && hasCorrelationSignal(displayAudio);
    case "dialogueCoverage":
    case "loudnessToDialogueRatio":
      return Number.isFinite(value);
    default:
      return isMetricDisplayable(value);
  }
}

/**
 * Raw numeric value per stat id, before any formatting.
 *
 * Shared with Loudness Profile evaluation, which has to compare numbers rather than the display
 * strings. Keeping one mapping from engine fields to stat ids is the point: a second copy would
 * be free to drift from what the panel actually shows.
 *
 * @param {Partial<ReturnType<typeof import("./tauriFrameApply.js").reduceMeterAudioFrame>>} displayAudio
 * @param {boolean} [dialogueEnabled]
 * @returns {Record<string, number>} non-finite where the metric has no usable value
 */
export function buildStatsValues(displayAudio, dialogueEnabled = true) {
  const psr =
    Number.isFinite(displayAudio.tpMax) && Number.isFinite(displayAudio.shortTerm)
      ? displayAudio.tpMax - displayAudio.shortTerm
      : -Infinity;
  const plr =
    Number.isFinite(displayAudio.tpMax) && Number.isFinite(displayAudio.integrated)
      ? displayAudio.tpMax - displayAudio.integrated
      : -Infinity;
  const loudnessToDialogueRatio =
    Number.isFinite(displayAudio.dialogueIntegrated) && Number.isFinite(displayAudio.integrated)
      ? displayAudio.integrated - displayAudio.dialogueIntegrated
      : -Infinity;
  const dialogueRange =
    Number.isFinite(displayAudio.dialogueIntegrated) && Number.isFinite(displayAudio.dialogueLra)
      ? displayAudio.dialogueLra
      : -Infinity;

  return {
    momentary: displayAudio.momentary,
    shortTerm: displayAudio.shortTerm,
    integrated: displayAudio.integrated,
    momentaryMax: displayAudio.mMax,
    shortTermMax: displayAudio.stMax,
    lra: displayAudio.lra,
    psr,
    plr,
    dialogueCoverage: dialogueEnabled ? displayAudio.dialoguePercent : -Infinity,
    dialogueIntegrated: dialogueEnabled ? displayAudio.dialogueIntegrated : -Infinity,
    dialogueRange: dialogueEnabled ? dialogueRange : -Infinity,
    loudnessToDialogueRatio: dialogueEnabled ? loudnessToDialogueRatio : -Infinity,
    truePeak: displayAudio.tpMax,
    correlation: displayAudio.correlation,
    sideToMid: displayAudio.sideToMidDb,
  };
}

/**
 * The same bit follows Integrated into its two derived readings.
 */
export function limitedStats(audio) {
  const bits = audio?.precisionLimited ?? 0;
  const ids = new Set();
  if (bits & 1) {
    ids.add("integrated");
    if (Number.isFinite(audio.tpMax)) ids.add("plr");
    if (Number.isFinite(audio.dialogueIntegrated)) ids.add("loudnessToDialogueRatio");
  }
  if (bits & 2) ids.add("lra");
  if (bits & 4) ids.add("dialogueRange");
  return ids;
}

/**
 * Assemble the full ordered list of stat readouts from the live/display audio object.
 * @param {Partial<ReturnType<typeof import("./tauriFrameApply.js").reduceMeterAudioFrame>>} displayAudio
 * @returns {{ id: string, label: string, value: string, unit: string, hint: string }[]}
 */
export function buildStatsMetrics(displayAudio) {
  const raw = buildStatsValues(displayAudio);

  const value = {
    momentary: fmtMetric(raw.momentary),
    shortTerm: fmtMetric(raw.shortTerm),
    integrated: fmtMetric(raw.integrated),
    momentaryMax: fmtMetric(raw.momentaryMax),
    shortTermMax: fmtMetric(raw.shortTermMax),
    lra: fmtMetric(raw.lra),
    psr: fmtMetric(raw.psr),
    plr: fmtMetric(raw.plr),
    dialogueCoverage: Number.isFinite(raw.dialogueCoverage)
      ? `${raw.dialogueCoverage.toFixed(0)}`
      : "-",
    dialogueIntegrated: fmtMetric(raw.dialogueIntegrated),
    dialogueRange: fmtMetric(raw.dialogueRange),
    loudnessToDialogueRatio: ldrText(displayAudio.dialogueIntegrated, displayAudio.integrated),
    truePeak: fmtMetric(raw.truePeak),
    correlation: isStatReadingVisible("correlation", raw.correlation, displayAudio)
      ? raw.correlation.toFixed(2)
      : "-",
    sideToMid: isStatReadingVisible("sideToMid", raw.sideToMid, displayAudio)
      ? raw.sideToMid.toFixed(1)
      : "-",
  };

  const limited = limitedStats(displayAudio);
  return STATS_CANONICAL_ORDER.map((id) => {
    const metric = { id, ...STATS_META[id], value: value[id] };
    if (limited.has(id)) {
      metric.value = Number.isFinite(raw[id]) ? "≈" + value[id] : "≈ —";
      metric.hint =
        "Limited precision for this Live reading. PLVS rechecks it as more audio arrives.";
    }
    return metric;
  });
}
