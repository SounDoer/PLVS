import { useMemo } from "react";
import { CircleAlert, SlidersHorizontal } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.jsx";
import { Button } from "./ui/button.jsx";
import { FileAnalysisHistoryMenu } from "./FileAnalysisHistoryMenu.jsx";
import { HoverTip } from "./HoverTip.jsx";
import { FileDetailPopover } from "./FileDetailPopover.jsx";
import { PanelSettingsHeader } from "./PanelSettingsHeader.jsx";
import { SortableStatsList } from "./panel-settings/StatsSettings.jsx";
import { useDropdownNavigation } from "../uiNavigation/useDropdownNavigation.js";
import { formatContainer, formatTrackLabel } from "../lib/fileAnalysisDisplay.js";
import {
  describeFile,
  warningDetails,
  fileMetricReading,
  metricNumber,
} from "../lib/fileSummaryPresentation.js";
import {
  FileSummaryRow,
  MetricColumn,
  FittedMetrics,
  METRIC_ANNOTATION,
  NO_MEASUREMENT,
} from "./FileSummaryRow.jsx";
import { getSuccessfulFileSession } from "../lib/fileAnalysisSessionRegistry.js";
import { buildFileAnalysisReport } from "../lib/fileAnalysisReport.js";
import { FILE_METRICS, FILE_UNAVAILABLE_EXPLANATIONS } from "../lib/fileAnalysisMeasurements.js";
import { normalizeFileSummaryMetrics } from "../lib/fileSummaryPreferences.js";
import { formatClock } from "../hooks/useSessionTimer.js";
import { cn } from "../lib/utils.js";
import { DIALOGUE_VAD_ENGINE_OPTIONS } from "../lib/dialogueVadEngines.js";

const DEFAULT_METRICS = normalizeFileSummaryMetrics(null);
const icon = "size-[length:var(--ui-icon)] shrink-0";
const detailButton =
  "flex shrink-0 items-center p-1 text-muted-foreground hover:bg-ui-hover hover:text-foreground";

function FileInfo({ session, layout }) {
  const metadata = session.metadata ?? {};
  const track = metadata.selectedTrack;
  const summary = session.summary;
  const dialogue = session.analysisSettings?.dialogue;
  const detector = DIALOGUE_VAD_ENGINE_OPTIONS.find(({ id }) => id === dialogue?.engine);
  const details = [
    ["Path", session.path ?? metadata.path],
    ["Container", formatContainer(metadata.container)],
    ["Track", track && formatTrackLabel(track, { detailed: true })],
    ["Track Name", track?.title],
    [
      "Declared Duration",
      Number.isFinite(metadata.durationMs) &&
      Number.isFinite(summary?.durationMs) &&
      Math.abs(metadata.durationMs - summary.durationMs) > 250
        ? formatClock(metadata.durationMs)
        : null,
    ],
    ["Source Layout", layout.source],
    ["Calculation Layout", layout.calculation],
    [
      "Dialogue Detection",
      summary && dialogue
        ? dialogue.enabled
          ? (detector?.label ?? dialogue.engine)
          : "Off"
        : null,
    ],
  ].filter(([, value]) => value != null);
  return (
    <dl className="grid gap-[var(--ui-space-1)] [overflow-wrap:anywhere]">
      {details.map(([label, value]) => (
        <div key={label}>
          <dt className="font-normal text-foreground">{label}</dt>
          <dd className="text-muted-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function DetailReading({ value, unit }) {
  return (
    <span className="whitespace-nowrap">
      <span className="font-[family-name:var(--ui-font-mono)] tabular-nums text-foreground">
        {value ?? NO_MEASUREMENT}
      </span>
      {value != null && (
        <>
          {" "}
          <span className={METRIC_ANNOTATION}>{unit}</span>
        </>
      )}
    </span>
  );
}

function detailSeconds(seconds) {
  return seconds.toFixed(3);
}

function TimelineTime({ timeSeconds, value, label, onJump }) {
  const reading = <DetailReading value={value} unit="s" />;
  if (!onJump || !Number.isFinite(timeSeconds)) return reading;
  return (
    <Button
      variant="quiet"
      className="h-auto rounded-xs px-1 text-[length:inherit] underline underline-offset-2"
      aria-label={`jump to ${label} at ${detailSeconds(timeSeconds)} seconds`}
      onClick={() => onJump(timeSeconds)}
    >
      {reading}
    </Button>
  );
}

function DetailPosition({ location, label, onJump }) {
  const time = Number.isFinite(location?.timeSeconds) ? detailSeconds(location.timeSeconds) : null;
  return (
    <>
      <TimelineTime
        timeSeconds={location?.timeSeconds}
        value={time}
        label={label}
        onJump={onJump}
      />
      {time != null && location.framePosition < 0 && (
        <span className={METRIC_ANNOTATION}> · Before Start</span>
      )}
    </>
  );
}

function loudestRange(metricId, position, sampleRateHz) {
  if (!Number.isFinite(position?.timeSeconds)) return null;
  // The meter counts four or thirty blocks of rounded 100 ms frames.
  const blocks = metricId === "momentaryMax" ? 4 : 30;
  const startSeconds =
    sampleRateHz > 0 && Number.isFinite(position.framePosition)
      ? (position.framePosition - blocks * Math.max(1, Math.round(sampleRateHz / 10))) /
        sampleRateHz
      : position.timeSeconds - blocks / 10;
  const start = detailSeconds(Math.max(0, startSeconds));
  return start + "–" + detailSeconds(position.timeSeconds);
}

function MetricDetail({ metric, report, onJump, historyReleased }) {
  const value = report?.summary[metric.field];
  const reason = report?.unavailableReasons?.[metric.field];
  const position = metric.location && report?.summary.maximaLocations?.[metric.location];
  const peak = metric.id === "truePeak" || metric.id === "samplePeakMax";
  const range = peak ? null : loudestRange(metric.id, position, report?.summary.sampleRateHz);
  const timeKey = metric.id === "truePeak" ? "truePeakMaxLocation" : "samplePeakMaxLocation";
  const reasonKey =
    metric.id === "truePeak" ? "truePeakMaxUnavailableReason" : "samplePeakMaxUnavailableReason";
  return (
    <div className="grid gap-[var(--ui-space-1)]">
      <p className="flex items-baseline justify-between gap-x-[var(--ui-space-2)]">
        <span className={cn("font-normal", METRIC_ANNOTATION)}>{metric.label}</span>{" "}
        <span className="shrink-0 text-right">
          <DetailReading
            value={Number.isFinite(value) ? metricNumber(metric, value) : null}
            unit={metric.unit}
          />
        </span>
      </p>
      {!report || reason ? (
        <p className="text-muted-foreground">
          {FILE_UNAVAILABLE_EXPLANATIONS[reason] ?? "No completed measurement yet."}
        </p>
      ) : null}
      {metric.location ? (
        <p className="flex items-baseline justify-between gap-x-[var(--ui-space-2)]">
          <span className={METRIC_ANNOTATION}>{peak ? "First Maximum" : "Loudest Range"}</span>{" "}
          <span className="text-right">
            {peak ? (
              <DetailPosition location={position} label={metric.label} onJump={onJump} />
            ) : (
              <TimelineTime
                timeSeconds={position?.timeSeconds}
                value={range}
                label={metric.label + " range end"}
                onJump={onJump}
              />
            )}
          </span>
        </p>
      ) : null}
      {peak && report?.summary.channelPeaks.length ? (
        <table className="w-full text-left tabular-nums">
          <thead>
            <tr>
              <th scope="col" className={cn("pr-2 font-normal", METRIC_ANNOTATION)}>
                Channel
              </th>
              <th scope="col" className={cn("pr-2 text-right font-normal", METRIC_ANNOTATION)}>
                Maximum
              </th>
              <th scope="col" className={cn("text-right font-normal", METRIC_ANNOTATION)}>
                Time
              </th>
            </tr>
          </thead>
          <tbody>
            {report.summary.channelPeaks.map((row) => (
              <tr key={row.channelIndex}>
                <td className="pr-2 text-foreground">{row.label}</td>
                <td
                  className="pr-2 text-right"
                  aria-description={FILE_UNAVAILABLE_EXPLANATIONS[row[reasonKey]]}
                >
                  <HoverTip
                    tip={FILE_UNAVAILABLE_EXPLANATIONS[row[reasonKey]]}
                    tipClassName="max-w-[calc(100vw-1rem)] whitespace-normal"
                  >
                    <DetailReading
                      value={
                        Number.isFinite(row[metric.field])
                          ? metricNumber(metric, row[metric.field])
                          : null
                      }
                      unit={metric.unit}
                    />
                  </HoverTip>
                </td>
                <td className="text-right">
                  <DetailPosition
                    location={row[timeKey]}
                    label={row.label + " " + metric.label}
                    onJump={onJump}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {historyReleased &&
      (Number.isFinite(position?.timeSeconds) ||
        (peak &&
          report?.summary.channelPeaks.some((row) =>
            Number.isFinite(row[timeKey]?.timeSeconds)
          ))) ? (
        <p className="text-muted-foreground">Choose Restore History to jump to a time.</p>
      ) : null}
    </div>
  );
}

function MetricTrigger({ metric, report, inOverflow = false, onJumpToTime, historyReleased }) {
  const value = report?.summary[metric.field];
  const available = Number.isFinite(value);
  return (
    <FileDetailPopover
      label={metric.label + " details"}
      target={"file-metric:" + metric.id + (inOverflow ? ":overflow" : "")}
      className={cn(
        "shrink-0 text-left hover:bg-ui-hover",
        inOverflow &&
          "col-span-3 grid min-h-[var(--ui-height-s)] grid-cols-subgrid items-baseline gap-x-[var(--ui-space-2)] px-2"
      )}
      trigger={
        inOverflow ? (
          <>
            <span className={cn("min-w-0 truncate", METRIC_ANNOTATION)}>{metric.label}</span>
            <span className="text-right font-[family-name:var(--ui-font-mono)] text-[length:var(--ui-font-l)] font-semibold tabular-nums text-foreground">
              {available ? metricNumber(metric, value) : NO_MEASUREMENT}
            </span>
            <span className={cn("text-right", METRIC_ANNOTATION)}>
              {available ? metric.unit : ""}
            </span>
          </>
        ) : (
          <MetricColumn metric={metric} />
        )
      }
    >
      {(close) => (
        <MetricDetail
          metric={metric}
          report={report}
          historyReleased={historyReleased}
          onJump={
            onJumpToTime &&
            ((timeSeconds) => {
              onJumpToTime(timeSeconds);
              close();
            })
          }
        />
      )}
    </FileDetailPopover>
  );
}

function SummaryMetrics({ preferences, onChange, report, onJumpToTime, historyReleased }) {
  const metrics = useMemo(
    () =>
      preferences.visible
        .map((id) => FILE_METRICS.find((metric) => metric.id === id))
        .filter(Boolean)
        .map((metric) => ({ ...metric, ...fileMetricReading(metric, report) })),
    [preferences, report]
  );
  const options = useDropdownNavigation("file-summary:metrics");
  return (
    <div className="ml-auto flex min-w-0 items-center gap-[var(--ui-space-1)]">
      <FittedMetrics
        metrics={metrics}
        renderMetric={(metric) => (
          <MetricTrigger key={metric.id} {...{ metric, report, onJumpToTime, historyReleased }} />
        )}
        renderOverflow={(hidden) => (
          <MetricOverflow {...{ hidden, report, onJumpToTime, historyReleased }} />
        )}
      />
      <Popover {...options.rootProps}>
        <HoverTip
          tip={options.rootProps.open ? "" : "Summary Metrics"}
          showOnFocus={false}
          className="shrink-0"
        >
          <PopoverTrigger asChild>
            <Button
              variant="quiet"
              size="icon"
              {...options.triggerProps}
              aria-label="summary metrics"
            >
              <SlidersHorizontal className="size-[length:var(--ui-icon)]" aria-hidden="true" />
            </Button>
          </PopoverTrigger>
        </HoverTip>
        <PopoverContent
          align="end"
          data-ui-target="scroll:file-metrics"
          className="w-max min-w-[12em] max-w-[min(var(--ui-width-s),calc(100vw-16px))] max-h-[var(--radix-popover-content-available-height)] overflow-auto p-1 text-[length:var(--ui-font-m)]"
        >
          <PanelSettingsHeader
            title="Summary Metrics"
            isDefault={JSON.stringify(preferences) === JSON.stringify(DEFAULT_METRICS)}
            onReset={() => onChange?.(DEFAULT_METRICS)}
          />
          <SortableStatsList
            label="Summary Metrics"
            options={FILE_METRICS}
            orderedIds={preferences.order}
            selectedIds={preferences.visible}
            onReorder={(order) => onChange?.({ ...preferences, order })}
            onToggle={(id) =>
              onChange?.({
                ...preferences,
                visible: preferences.visible.includes(id)
                  ? preferences.visible.filter((key) => key !== id)
                  : [...preferences.visible, id],
              })
            }
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

function MetricOverflow({ hidden, report, onJumpToTime, historyReleased }) {
  const overflow = useDropdownNavigation("file-summary:overflow");
  return (
    <Popover {...overflow.rootProps}>
      <HoverTip tip="More Summary Metrics" side="top">
        <PopoverTrigger asChild>
          <Button
            variant="quiet"
            size="icon"
            {...overflow.triggerProps}
            aria-label={hidden.length + " more summary metrics"}
          >
            +{hidden.length}
          </Button>
        </PopoverTrigger>
      </HoverTip>
      <PopoverContent
        align="end"
        data-ui-target="scroll:file-overflow"
        className="grid w-max max-h-[var(--radix-popover-content-available-height)] grid-cols-[minmax(0,1fr)_max-content_max-content] gap-x-[var(--ui-space-2)] overflow-auto p-1"
      >
        {hidden.map((metric) => (
          <MetricTrigger
            key={metric.id}
            {...{ metric, report, onJumpToTime, historyReleased }}
            inOverflow
          />
        ))}
      </PopoverContent>
    </Popover>
  );
}

export function FileAnalysisSummary({
  fileQueue = null,
  fileSession,
  fileSessions = [],
  activeFileId,
  analyzingFileId,
  onSelectFile,
  onReanalyzeFile,
  onRemoveFile,
  onClearAllFiles,
  onStopFile,
  onExportReport,
  onCopyReport,
  onExportStatistics = null,
  currentSettings = null,
  fileTaskBusy = false,
  summaryMetrics = DEFAULT_METRICS,
  onSummaryMetricsChange = null,
  onJumpToTime = null,
}) {
  const result = useMemo(() => getSuccessfulFileSession(fileSession), [fileSession]);
  const report = useMemo(() => (result ? buildFileAnalysisReport(result) : null), [result]);
  const display = result ?? fileSession;
  const fileName = display?.fileName ?? "No File";
  const activeTask = Boolean(analyzingFileId && analyzingFileId === activeFileId);
  const { layout, metadata } = describeFile(display);
  const details = warningDetails(
    fileSession,
    result,
    currentSettings,
    activeTask,
    layout.warning,
    fileSession?.error
  );
  return (
    <FileSummaryRow
      fileName={fileName}
      target="file-summary:bar"
      history={
        <FileAnalysisHistoryMenu
          {...{
            fileQueue,
            fileSessions,
            activeFileId,
            analyzingFileId,
            fileTaskBusy,
            onSelectFile,
            onReanalyzeFile,
            onRemoveFile,
            onClearAllFiles,
            onStopFile,
            onExportReport,
            onCopyReport,
            onExportStatistics,
          }}
        />
      }
      warning={
        details.length ? (
          <FileDetailPopover
            label="file analysis warning"
            target="file-summary:warning"
            className={cn(detailButton, "text-[color:var(--ui-feedback-warning)]")}
            trigger={<CircleAlert className={icon} aria-hidden="true" />}
          >
            <ul className="grid gap-[var(--ui-space-1)]">
              {details.map((detail) => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
          </FileDetailPopover>
        ) : null
      }
      metadata={
        <FileDetailPopover
          label="file details"
          target="file-summary:details"
          align="start"
          className="max-w-full justify-start bg-transparent text-left hover:bg-transparent"
          trigger={<span className="truncate">{metadata || "No Media Metadata"}</span>}
        >
          <FileInfo session={display} layout={layout} />
        </FileDetailPopover>
      }
    >
      <SummaryMetrics
        preferences={summaryMetrics}
        onChange={onSummaryMetricsChange}
        report={report}
        onJumpToTime={onJumpToTime}
        historyReleased={fileSession?.historyReleased === true}
      />
    </FileSummaryRow>
  );
}
