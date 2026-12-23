import { buildMeasurementInspection } from "../../src/agentControl/measurementControl.js";
import {
  buildFileAnalysisReport,
  stringifyFileAnalysisReport,
} from "../../src/lib/fileAnalysisReport.js";
import { buildFileAnalysisStatisticsCsv } from "../../src/lib/fileAnalysisStatisticsCsv.js";
import { buildStatsMetrics, buildStatsValues } from "../../src/lib/statsCatalog.js";
import { loudnessProfileEvaluate } from "../../src/lib/loudnessProfileEvaluate.js";
import {
  CLEARED_AUDIO_STATE,
  reduceLiveAudioFrame,
  reduceMeterAudioFrame,
} from "../../src/lib/tauriFrameApply.js";
import { settings } from "./displaySignals.mjs";

const exact = (metric, expected) => ({ metric, expected });
const difference = (metric, unit) => ({ metric, unit, expected: 0, min: -1e-9, max: 1e-9 });

// Only one generated result, with no embedded newlines. The profile JSON fields
// contain escaped quotes and commas. Read by column name rather than position.
function csvFields(session, options) {
  const [head, line, end] = buildFileAnalysisStatisticsCsv([session], options)
    .slice(1)
    .split("\r\n");
  const fields = Array.from(
    line.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,\r\n]*)(?=,|$)/g),
    (match) => match[1]
  );
  const headers = head.split(",");
  if (end !== "" || fields.length !== headers.length) throw new Error("Malformed CSV row");
  return Object.fromEntries(headers.map((h, i) => [h, fields[i]]));
}

function inspect(audio, profile, age = 0, dialogue = false) {
  return buildMeasurementInspection({
    revision: 1,
    liveState: "running",
    profile,
    observedAtMs: 4000 + age,
    dialogueActive: dialogue,
    record: {
      audio,
      receivedAtMs: 4000,
      sequence: audio.frameSequence,
      elapsedMs: audio.frameElapsedMs,
      dialogueActive: dialogue,
    },
  });
}

function sessionFor(levels) {
  return {
    state: "complete",
    decodedFrames: levels.decoded,
    analysisSettings: settings,
    summary: levels.summary,
  };
}

function profileCase(threshold, status) {
  const profile = {
    id: "display",
    name: "Display precision",
    document: { rules: [{ metricId: "integrated", op: "<", value: threshold, severity: "fail" }] },
  };
  return {
    id: "stats/profile-" + status,
    input: { signal: "levels", threshold },
    reference: "Raw Integrated below −18.6 LUFS, Stats and rules evaluated to one decimal",
    checks: [
      exact("raw below threshold", true),
      exact("Stats", "-18.6"),
      exact("File Stats", "-18.6"),
      ...["profile", "measurement", "report", "CSV"].map((metric) => exact(metric, status)),
    ],
    measure({ levels }) {
      const audio = levels.live.reduce(reduceLiveAudioFrame, CLEARED_AUDIO_STATE);
      const file = levels.file.reduce(reduceMeterAudioFrame, CLEARED_AUDIO_STATE);
      const session = sessionFor(levels),
        options = { loudnessProfile: profile };
      const reading = (a) => buildStatsMetrics(a).find((row) => row.id === "integrated").value;
      return {
        "raw below threshold": levels.raw.at(-1).integrated < threshold,
        Stats: reading(audio),
        "File Stats": reading(file),
        profile: loudnessProfileEvaluate(profile.document, {
          values: buildStatsValues(audio),
          integratedReady: true,
        }).integrated,
        measurement: inspect(audio, profile).profile.byMetric.integrated,
        report: buildFileAnalysisReport(session, options).loudnessProfile.byMetric.integrated,
        CSV: csvFields(session, options).profile_integrated_lufs_verdict,
      };
    },
  };
}

const metrics = [
  ["integrated", "integratedLufs", "integrated_lufs", "LUFS"],
  ["truePeak", "truePeakMaxDbtp", "true_peak_max_dbtp", "dBTP"],
  ["momentaryMax", "mMaxLufs", "momentary_max_lufs", "LUFS"],
  ["shortTermMax", "stMaxLufs", "short_term_max_lufs", "LUFS"],
  ["lra", "lra", "lra_lu", "LU"],
];

function levelsCase(signals) {
  const samples = signals.levels;
  const peaks = [0, 0],
    indices = [0, 0];
  samples.forEach((v, i) => {
    const ch = i % 2;
    if (Math.abs(v) > peaks[ch]) {
      peaks[ch] = Math.abs(v);
      indices[ch] = Math.floor(i / 2);
    }
  });
  const paths = ["Stats", "Agent", "File", "JSON", "CSV"];
  return {
    id: "stats/raw",
    input: { signal: "levels", frames: samples.length / 2 },
    reference: "Identical 4 s windows from reset, pre-wire Live and decoded File, unrounded deltas",
    checks: [
      exact("Live samples", 192000),
      exact("File samples", 192000),
      exact("File time", 4000),
      exact("same sequence", true),
      exact("peak sample", indices[0]),
      exact("CSV channel", 1),
      difference("CSV peak time", "s"),
      ...["L", "R"].flatMap((ch) =>
        ["Live", "JSON", "CSV"].map((path) => difference(path + " peak " + ch, "dBFS"))
      ),
      ...metrics.flatMap(([name, , , unit]) =>
        paths.map((path) => difference(path + " " + name, unit))
      ),
      ...["psr", "plr"].flatMap((name) => [
        difference("Stats " + name, "dB"),
        difference("Agent " + name, "dB"),
        exact(name, "2.8"),
      ]),
    ],
    measure({ levels }) {
      const frame = levels.live.at(-1),
        raw = levels.raw.at(-1);
      const audio = levels.live.reduce(reduceLiveAudioFrame, CLEARED_AUDIO_STATE);
      const stats = buildStatsValues(audio);
      const file = buildStatsValues(levels.file.reduce(reduceMeterAudioFrame, CLEARED_AUDIO_STATE));
      const cli = inspect(audio);
      const session = sessionFor(levels);
      const summary = JSON.parse(
        stringifyFileAnalysisReport(buildFileAnalysisReport(session))
      ).summary;
      const csv = csvFields(session);
      const number = (field) => (csv[field] ? Number(csv[field]) : NaN);
      const values = {
        "Live samples": raw.samples,
        "File samples": levels.decoded,
        "File time": levels.file.at(-1).timestampMs,
        "same sequence": Number.isInteger(frame.seq) && cli.sample.sequence === frame.seq,
        "peak sample": summary.maximaLocations.samplePeakMax.framePosition,
        "CSV channel": number("sample_peak_max_channel"),
        "CSV peak time": number("sample_peak_max_time_s") - indices[0] / 48000,
      };
      for (const [i, ch] of ["L", "R"].entries()) {
        const db = 20 * Math.log10(peaks[i]);
        values["Live peak " + ch] = audio["samplePeakMax" + ch] - db;
        values["JSON peak " + ch] = summary.channelPeaks[i].samplePeakMaxDb - db;
        values["CSV peak " + ch] = number("ch" + (i + 1) + "_sample_peak_max_dbfs") - db;
      }
      const source = [raw.integrated, raw.peak, frame.lufsMMax, frame.lufsStMax, frame.lra];
      const agent = [
        cli.loudness.integratedLufs,
        cli.levels.truePeak.maxDbtp,
        cli.loudness.momentaryMaxLufs,
        cli.loudness.shortTermMaxLufs,
        cli.loudness.rangeLu,
      ];
      for (const [i, [metric, field, header]] of metrics.entries()) {
        const readings = [stats[metric], agent[i], file[metric], summary[field], number(header)];
        paths.forEach((path, j) => {
          values[path + " " + metric] =
            Number.isFinite(readings[j]) && Number.isFinite(source[i])
              ? readings[j] - source[i]
              : NaN;
        });
      }
      for (const [name, base] of [
        ["plr", raw.integrated],
        ["psr", raw.shortTerm],
      ]) {
        const expected = raw.peak - base;
        values["Stats " + name] = stats[name] - expected;
        values["Agent " + name] = cli.loudness[name + "Db"] - expected;
        values[name] = buildStatsMetrics(audio).find((row) => row.id === name).value;
      }
      return values;
    },
  };
}

function unavailableCase() {
  return {
    id: "stats/unavailable",
    input: { signal: "levels", ageMs: [2000, 2001], precisionLimited: 1 },
    reference:
      "First block, two-second freshness boundary, simulated precision flag and detector error",
    checks: [
      exact("warm-up", null),
      exact("reason", "notReady"),
      exact("at limit", "fresh"),
      exact("past limit", "stale"),
      exact("limited", "loudness.integratedLufs,loudness.plrDb"),
      exact("disabled", "notEnabled"),
      exact("Live failure", "detectorError"),
      exact("File failure", "detectorFailed"),
      exact("File value", null),
      exact("CSV failure", "detectorFailed"),
      exact("CSV value", ""),
    ],
    measure({ levels }) {
      const warm = inspect(reduceLiveAudioFrame(CLEARED_AUDIO_STATE, levels.live[0]));
      const audio = reduceLiveAudioFrame(CLEARED_AUDIO_STATE, levels.live.at(-1));
      const error = "fixture detector failed";
      const failed = inspect(
        { ...audio, precisionLimited: 1, dialogueDetectionError: error },
        null,
        0,
        true
      );
      const session = sessionFor(levels);
      const failedSession = {
        ...session,
        analysisSettings: { dialogue: { enabled: true } },
        summary: { ...session.summary, dialogueIntegrated: -23, dialogueDetectionError: error },
      };
      const report = buildFileAnalysisReport(failedSession),
        csv = csvFields(failedSession);
      return {
        "warm-up": warm.loudness.integratedLufs,
        reason: warm.unavailable["loudness.integratedLufs"],
        "at limit": inspect(audio, null, 2000).sample.freshness,
        "past limit": inspect(audio, null, 2001).sample.freshness,
        limited: failed.precisionLimited?.join(","),
        disabled: buildFileAnalysisReport(session).unavailableReasons.dialogueLoudnessLufs,
        "Live failure": failed.unavailable["dialogue.loudnessLufs"],
        "File failure": report.unavailableReasons.dialogueLoudnessLufs,
        "File value": report.summary.dialogueLoudnessLufs,
        "CSV failure": csv.dialogue_loudness_lufs_reason,
        "CSV value": csv.dialogue_loudness_lufs,
      };
    },
  };
}

export function statsCases(signals) {
  return [
    levelsCase(signals),
    profileCase(-18.6, "ok"),
    profileCase(-18.5, "fail"),
    unavailableCase(),
  ];
}
