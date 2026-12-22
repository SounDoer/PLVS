import { loudnessProfileEvaluate } from "../lib/loudnessProfileEvaluate.js";
import {
  buildStatsValues,
  limitedStats,
  hasCorrelationSignal,
  STATS_META,
} from "../lib/statsCatalog.js";
import { METRIC_NEGATIVE_INFINITY_FLOOR } from "../math/formatMath.js";

export const MEASUREMENT_SCHEMA_VERSION = 2;
export const MEASUREMENT_FRESHNESS_THRESHOLD_MS = 2000;
export const MEASUREMENT_AVAILABILITY_REASONS = Object.freeze([
  "noSample",
  "notReady",
  "precisionLimited",
  "dialogueInactive",
  "detectorError",
  "noDialogue",
  "insufficientChannels",
  "belowSignalFloor",
]);

/**
 * @param {string} path
 * @param {string} label
 * @param {string} unit
 * @param {string} basis
 */
function descriptor(path, label, unit, basis) {
  return Object.freeze({ path, label, unit, basis });
}

export const MEASUREMENT_METRICS = Object.freeze([
  descriptor("levels.channels[].peakDbfs", "Sample Peak", "dBFS", "currentFrame"),
  descriptor("levels.channels[].rmsDbfs", "RMS", "dBFS", "liveWindow"),
  descriptor("levels.truePeak.leftDbtp", "True Peak Left", "dBTP", "currentFrame"),
  descriptor("levels.truePeak.rightDbtp", "True Peak Right", "dBTP", "currentFrame"),
  descriptor("levels.truePeak.maxDbtp", STATS_META.truePeak.label, "dBTP", "liveSession"),
  descriptor("loudness.momentaryLufs", STATS_META.momentary.label, "LUFS", "liveWindow"),
  descriptor("loudness.shortTermLufs", STATS_META.shortTerm.label, "LUFS", "liveWindow"),
  descriptor("loudness.integratedLufs", STATS_META.integrated.label, "LUFS", "liveSession"),
  descriptor("loudness.momentaryMaxLufs", STATS_META.momentaryMax.label, "LUFS", "liveSession"),
  descriptor("loudness.shortTermMaxLufs", STATS_META.shortTermMax.label, "LUFS", "liveSession"),
  descriptor("loudness.rangeLu", STATS_META.lra.label, "LU", "liveSession"),
  descriptor("loudness.psrDb", STATS_META.psr.label, "dB", "derived"),
  descriptor("loudness.plrDb", STATS_META.plr.label, "dB", "derived"),
  descriptor("stereo.correlation", STATS_META.correlation.label, "", "currentFrame"),
  descriptor("stereo.sideToMidDb", STATS_META.sideToMid.label, "dB", "currentFrame"),
  descriptor("dialogue.activeNow", "Dialogue Active Now", "boolean", "currentFrame"),
  descriptor("dialogue.coveragePercent", STATS_META.dialogueCoverage.label, "%", "liveSession"),
  descriptor("dialogue.loudnessLufs", STATS_META.dialogueIntegrated.label, "LUFS", "liveSession"),
  descriptor("dialogue.rangeLu", STATS_META.dialogueRange.label, "LU", "liveSession"),
  descriptor(
    "dialogue.loudnessToDialogueRatioLu",
    STATS_META.loudnessToDialogueRatio.label,
    "LU",
    "derived"
  ),
  descriptor("profile.overall", "Loudness Profile Overall", "status", "evaluation"),
]);

/**
 * @param {number} revision
 */
export function buildMeasurementDescription(revision) {
  return {
    revision,
    schemaVersion: MEASUREMENT_SCHEMA_VERSION,
    source: "live",
    freshnessThresholdMs: MEASUREMENT_FRESHNESS_THRESHOLD_MS,
    metrics: MEASUREMENT_METRICS.map((metric) => ({ ...metric })),
    availabilityReasons: [...MEASUREMENT_AVAILABILITY_REASONS],
  };
}

/** Stats loudness and True Peak fields the GUI shows as "-" at or below its display floor. */
const FLOORED_AUDIO_FIELDS = Object.freeze([
  "momentary",
  "shortTerm",
  "integrated",
  "mMax",
  "stMax",
  "truePeakL",
  "truePeakR",
  "tpMax",
  "dialogueIntegrated",
]);

/**
 * Decaying filter state after silence or Stop leaves finite but meaningless values such as
 * -1832 LUFS. Read them as silence, matching the Stats readout, so derived values such as PSR and
 * PLR are not computed from them either.
 */
function floorSilence(audio) {
  const floored = { ...audio };
  const fields = new Set();
  for (const field of FLOORED_AUDIO_FIELDS) {
    const value = floored[field];
    if (Number.isFinite(value) && Math.round(value * 10) / 10 <= METRIC_NEGATIVE_INFINITY_FLOOR) {
      floored[field] = -Infinity;
      fields.add(field);
    }
  }
  return { audio: floored, fields };
}

/**
 * @param {string} path
 * @param {string} reason
 */
function finiteOrNull(value, path, reason, unavailable) {
  if (Number.isFinite(value)) return value;
  unavailable[path] = reason;
  return null;
}

/**
 * @param {string} path
 * @param {string} reason
 */
function nullWithReason(path, reason, unavailable) {
  unavailable[path] = reason;
  return null;
}

function overallProfileStatus(byMetric) {
  const rank = { ok: 0, pending: 1, warn: 2, fail: 3 };
  let overall = "ok";
  for (const status of Object.values(byMetric)) {
    if ((rank[status] ?? -1) > rank[overall]) overall = status;
  }
  return overall;
}

function profileResult(profile, values) {
  if (!profile?.document) {
    return { mode: "off", id: null, name: null, overall: "off", byMetric: {} };
  }
  const byMetric = loudnessProfileEvaluate(profile.document, {
    values,
    integratedReady: Number.isFinite(values.integrated),
  });
  return {
    mode: profile.mode === "preview" ? "preview" : "saved",
    id: typeof profile.id === "string" ? profile.id : null,
    name: typeof profile.name === "string" ? profile.name : null,
    overall: overallProfileStatus(byMetric),
    byMetric,
  };
}

/**
 * @param {string} value
 */
function sourceState(value) {
  return ["starting", "running", "stopping", "stopped", "error"].includes(value)
    ? value
    : "stopped";
}

/**
 * Format one immutable LIVE record. This function is deliberately pure and bounded: it reads no
 * presentation/history state and cannot create optional analysis demand.
 */
export function buildMeasurementInspection({
  revision,
  observedAtMs = Date.now(),
  liveState,
  sessionGeneration = 0,
  record = null,
  channelLabels = [],
  vectorscopeRequest = null,
  dialogueActive = false,
  profile = null,
}) {
  const observed = Number.isFinite(observedAtMs) ? observedAtMs : Date.now();
  const unavailable = {};
  const noSample = !record;
  const { audio, fields: flooredFields } = floorSilence(record?.audio ?? {});
  const stats = buildStatsValues(audio);
  const limited = limitedStats(audio);
  const labels = Array.isArray(channelLabels) ? channelLabels : [];
  const peaks = Array.isArray(audio.peakDb) ? audio.peakDb : [];
  const rms = Array.isArray(audio.rmsDb) ? audio.rmsDb : [];
  const channelCount = noSample ? 0 : Math.max(peaks.length, rms.length);
  // A real engine silence reading uses finite floor values or -Infinity. Keep malformed/non-finite
  // payloads and audible warm-up distinct: those still mean the metric is not ready.
  const belowSignalFloor =
    peaks.length > 0 &&
    peaks.every((value) => value === -Infinity || Number.isFinite(value)) &&
    !hasCorrelationSignal(audio);
  const missingReason = noSample ? "noSample" : belowSignalFloor ? "belowSignalFloor" : "notReady";
  const channels = Array.from({ length: channelCount }, (_, index) => ({
    index,
    label: String(labels[index] ?? `Ch ${index + 1}`),
    peakDbfs: finiteOrNull(
      peaks[index],
      `levels.channels[${index}].peakDbfs`,
      missingReason,
      unavailable
    ),
    rmsDbfs: finiteOrNull(
      rms[index],
      `levels.channels[${index}].rmsDbfs`,
      missingReason,
      unavailable
    ),
  }));

  // A value floored as silence is below the signal floor even while other channels still carry
  // a decaying tail.
  const scalar = (
    /** @type {number} */ value,
    /** @type {string} */ path,
    /** @type {string[]} */ sources = []
  ) =>
    finiteOrNull(
      value,
      path,
      !noSample && sources.some((field) => flooredFields.has(field))
        ? "belowSignalFloor"
        : missingReason,
      unavailable
    );
  const levels = {
    channels,
    truePeak: {
      leftDbtp: scalar(audio.truePeakL, "levels.truePeak.leftDbtp", ["truePeakL"]),
      rightDbtp: scalar(audio.truePeakR, "levels.truePeak.rightDbtp", ["truePeakR"]),
      maxDbtp: scalar(stats.truePeak, "levels.truePeak.maxDbtp", ["tpMax"]),
    },
  };
  const loudness = {
    momentaryLufs: scalar(stats.momentary, "loudness.momentaryLufs", ["momentary"]),
    shortTermLufs: scalar(stats.shortTerm, "loudness.shortTermLufs", ["shortTerm"]),
    integratedLufs: scalar(stats.integrated, "loudness.integratedLufs", ["integrated"]),
    momentaryMaxLufs: scalar(stats.momentaryMax, "loudness.momentaryMaxLufs", ["mMax"]),
    shortTermMaxLufs: scalar(stats.shortTermMax, "loudness.shortTermMaxLufs", ["stMax"]),
    rangeLu:
      (Number.isFinite(stats.integrated) || limited.has("integrated")) && Number.isFinite(stats.lra)
        ? stats.lra
        : nullWithReason("loudness.rangeLu", missingReason, unavailable),
    psrDb: scalar(stats.psr, "loudness.psrDb", ["tpMax", "shortTerm"]),
    plrDb: scalar(stats.plr, "loudness.plrDb", ["tpMax", "integrated"]),
  };

  // With no Vectorscope open, the engine measures Ch1/Ch2 for Stats.
  const pair = vectorscopeRequest ?? { x: 0, y: 1 };
  const validPair =
    Number.isInteger(pair.x) &&
    Number.isInteger(pair.y) &&
    pair.x >= 0 &&
    pair.y >= 0 &&
    pair.x < channelCount &&
    pair.y < channelCount &&
    pair.x !== pair.y;
  let stereoReason = null;
  if (noSample) stereoReason = "noSample";
  else if (channelCount < 2) stereoReason = "insufficientChannels";
  else if (!validPair) stereoReason = "insufficientChannels";
  else if (audio.vectorscopePairX !== pair.x || audio.vectorscopePairY !== pair.y) {
    stereoReason = "notReady";
  } else if (!hasCorrelationSignal(audio)) stereoReason = "belowSignalFloor";
  const stereoPair = validPair
    ? {
        x: pair.x,
        y: pair.y,
        labels: [
          String(labels[pair.x] ?? `Ch ${pair.x + 1}`),
          String(labels[pair.y] ?? `Ch ${pair.y + 1}`),
        ],
      }
    : null;
  const stereo = {
    pair: stereoPair,
    correlation:
      stereoReason === null
        ? finiteOrNull(audio.correlation, "stereo.correlation", "notReady", unavailable)
        : nullWithReason("stereo.correlation", stereoReason, unavailable),
    sideToMidDb:
      stereoReason === null
        ? finiteOrNull(audio.sideToMidDb, "stereo.sideToMidDb", "notReady", unavailable)
        : nullWithReason("stereo.sideToMidDb", stereoReason, unavailable),
  };

  const sampleDialogueActive = record?.dialogueActive === true;
  let dialogueReason = null;
  if (noSample) dialogueReason = "noSample";
  else if (!dialogueActive || !sampleDialogueActive) dialogueReason = "dialogueInactive";
  else if (typeof audio.dialogueDetectionError === "string") dialogueReason = "detectorError";
  const dialogue = {
    active: dialogueActive === true,
    activeNow:
      dialogueReason === null
        ? Boolean(audio.dialogueActiveNow)
        : nullWithReason("dialogue.activeNow", dialogueReason, unavailable),
    coveragePercent:
      dialogueReason === null
        ? finiteOrNull(stats.dialogueCoverage, "dialogue.coveragePercent", "notReady", unavailable)
        : nullWithReason("dialogue.coveragePercent", dialogueReason, unavailable),
    loudnessLufs:
      dialogueReason === null
        ? finiteOrNull(stats.dialogueIntegrated, "dialogue.loudnessLufs", "noDialogue", unavailable)
        : nullWithReason("dialogue.loudnessLufs", dialogueReason, unavailable),
    rangeLu:
      dialogueReason === null && Number.isFinite(stats.dialogueIntegrated)
        ? finiteOrNull(stats.dialogueRange, "dialogue.rangeLu", "notReady", unavailable)
        : nullWithReason("dialogue.rangeLu", dialogueReason ?? "noDialogue", unavailable),
    loudnessToDialogueRatioLu:
      dialogueReason === null && Number.isFinite(stats.dialogueIntegrated)
        ? finiteOrNull(
            stats.loudnessToDialogueRatio,
            "dialogue.loudnessToDialogueRatioLu",
            "notReady",
            unavailable
          )
        : nullWithReason(
            "dialogue.loudnessToDialogueRatioLu",
            dialogueReason ?? "noDialogue",
            unavailable
          ),
  };

  const precisionLimited = [];
  for (const [id, path] of Object.entries({
    integrated: "loudness.integratedLufs",
    lra: "loudness.rangeLu",
    plr: "loudness.plrDb",
    ...(dialogueReason === null
      ? {
          dialogueRange: "dialogue.rangeLu",
          loudnessToDialogueRatio: "dialogue.loudnessToDialogueRatioLu",
        }
      : {}),
  })) {
    if (!limited.has(id)) continue;
    precisionLimited.push(path);
    if (path in unavailable) unavailable[path] = "precisionLimited";
  }

  const receivedAtMs = Number.isFinite(record?.receivedAtMs) ? record.receivedAtMs : null;
  const ageMs = receivedAtMs === null ? null : Math.max(0, observed - receivedAtMs);
  const state = sourceState(liveState);
  const freshness = noSample
    ? "unavailable"
    : state === "running" && ageMs <= MEASUREMENT_FRESHNESS_THRESHOLD_MS
      ? "fresh"
      : "stale";

  return {
    revision,
    schemaVersion: MEASUREMENT_SCHEMA_VERSION,
    observedAt: new Date(observed).toISOString(),
    source: {
      kind: "live",
      state,
      sessionGeneration,
    },
    sample: {
      sequence: Number.isSafeInteger(record?.sequence) ? record.sequence : null,
      elapsedMs: Number.isFinite(record?.elapsedMs) ? record.elapsedMs : null,
      receivedAt: receivedAtMs === null ? null : new Date(receivedAtMs).toISOString(),
      ageMs,
      freshness,
    },
    topology: {
      channelCount,
      channelLabels: channels.map((channel) => channel.label),
      loudnessLayout: noSample ? null : String(record.loudnessLayout ?? "unknown"),
      loudnessLayoutKnown: noSample ? false : record.loudnessLayoutKnown === true,
    },
    levels,
    loudness,
    stereo,
    dialogue,
    profile: profileResult(profile, stats),
    ...(precisionLimited.length ? { precisionLimited } : {}),
    unavailable,
  };
}
