import { formatClock } from "../hooks/useSessionTimer.js";
import {
  formatChannelLayout,
  formatSampleRate,
  formatSourceBitDepth,
} from "./fileAnalysisDisplay.js";
import { getSuccessfulFileSession } from "./fileAnalysisSessionRegistry.js";
import { buildFileAnalysisReport } from "./fileAnalysisReport.js";
import { FILE_METRICS } from "./fileAnalysisMeasurements.js";
import { normalizeFileSummaryMetrics } from "./fileSummaryPreferences.js";
import { statDecimals, statReadingValue } from "./statsCatalog.js";

export function showFileSummary(sourceMode, sessions, queue) {
  return sourceMode === "file" && (sessions.length > 0 || queue.items.length > 0);
}

function describeFileLayout(track, summary) {
  const reported = track?.channelLayout?.trim();
  const source = reported && !/^(unknown|\d+ channels)$/i.test(reported) ? reported : null;
  const count = summary?.channels ?? track?.channels;
  const unknown = summary?.loudnessLayoutKnown === false;
  const inferred =
    summary?.loudnessLayoutKnown === true &&
    !summary.channelRoles?.length &&
    !track?.channelRoles?.length;
  const compact = formatChannelLayout(count, unknown ? null : (summary?.loudnessLayout ?? source));
  const layout = summary?.loudnessLayout
    ? formatChannelLayout(count, summary.loudnessLayout)
    : null;
  return {
    source: track ? (source ?? "Unspecified") : null,
    calculation: unknown
      ? "Unknown · Loudness uses channels 1–2"
      : layout && inferred
        ? `${layout} (Inferred)`
        : layout,
    compact: unknown
      ? `${compact} (Layout Unknown)`
      : compact && inferred && count >= 3
        ? `${compact} (Inferred)`
        : compact,
    warning: unknown
      ? "Channel Layout Unknown. Loudness uses channels 1–2 only. True Peak Max covers every channel."
      : inferred && count >= 3
        ? `Channel Layout Inferred. PLVS used ${layout} to calculate loudness based on the track’s ${count} channels.`
        : null,
  };
}

export function warningDetails(session, result, settings, activeTask, layoutWarning, error = null) {
  const details = [];
  if (session?.state === "error")
    details.push(
      (error || "Analysis failed.") + (result ? " The previous result is still displayed." : "")
    );
  const previous = result?.analysisSettings;
  if (previous && settings) {
    const detectorChanged =
      previous.dialogue?.enabled !== settings.dialogue?.enabled ||
      previous.dialogue?.engine !== settings.dialogue?.engine;
    if (detectorChanged)
      details.push(
        "Dialogue Detection changed since this result. Reanalyze to use the current settings."
      );
    const needs = settings.requests;
    const actual = previous.requests;
    if (
      needs &&
      actual &&
      ((needs.spatialFrequency && !actual.spatialFrequency) ||
        (needs.spectralWaveform && !actual.spectralWaveform) ||
        ["spectrum", "vectorscope", "stereoMap"].some((family) =>
          (needs[family] ?? []).some(
            ({ key }) => !(actual[family] ?? []).some((request) => request.key === key)
          )
        ))
    ) {
      details.push(
        "A current view was not computed in this result. Reanalyze to create its browsing data."
      );
    }
  }
  if (layoutWarning) details.push(layoutWarning);
  if (details.length && activeTask && result)
    details.push("The previous successful result remains available while analysis runs.");
  return details;
}

export function metricNumber(metric, value) {
  if (metric.id === "samplePeakMax") return value.toFixed(1);
  return statReadingValue(metric.id, value).toFixed(statDecimals(metric.id));
}

export function describeFile(display) {
  const track = display?.metadata?.selectedTrack;
  const summary = display?.summary;
  const layout = describeFileLayout(track, summary);
  const duration = summary?.durationMs ?? display?.metadata?.durationMs;
  const metadata = [
    layout.compact,
    formatSampleRate(summary?.sampleRateHz ?? track?.sampleRateHz),
    formatSourceBitDepth(track),
    Number.isFinite(duration) ? formatClock(duration) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return { layout, metadata };
}

export function fileMetricReading(metric, report) {
  const value = report?.summary[metric.field];
  return {
    id: metric.id,
    label: metric.label,
    unit: metric.unit,
    value: Number.isFinite(value) ? metricNumber(metric, value) : null,
  };
}

export function displayFileName(session) {
  const name = session?.successfulResult?.fileName ?? session?.fileName;
  return name?.split(/[\\/]/).pop() || null;
}

// Only the selected file's display text leaves the host model. Decoder errors can
// contain paths. Neither those errors nor the report and its source belong here.
export function displayFileSummary({
  fileSession,
  activeFileId,
  analyzingFileId,
  currentSettings = null,
  summaryMetrics = null,
}) {
  const result = getSuccessfulFileSession(fileSession);
  const report = result?.summary ? buildFileAnalysisReport(result) : null;
  const display = result ?? fileSession;
  const { layout, metadata } = describeFile(display);
  const activeTask = Boolean(analyzingFileId && analyzingFileId === activeFileId);
  return {
    fileName: displayFileName(fileSession) ?? "No File",
    metadata,
    warnings: warningDetails(fileSession, result, currentSettings, activeTask, layout.warning),
    metrics: normalizeFileSummaryMetrics(summaryMetrics).visible.map((id) =>
      fileMetricReading(
        FILE_METRICS.find((metric) => metric.id === id),
        report
      )
    ),
  };
}
