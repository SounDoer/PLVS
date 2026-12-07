import { cn } from "@/lib/utils";
import { useLayoutEffect, useRef } from "react";
import { DialogueActivityDot } from "../DialogueActivityDot.jsx";
import { UI_PREFERENCES } from "../../uiPreferences";
import {
  useFrameData,
  useMetricsData,
  usePanelInstanceData,
} from "../../workspace/AudioDataContext.jsx";
import { HoverTip } from "@/components/HoverTip";
import { useLoudnessProfile } from "../../hooks/LoudnessProfileContext.jsx";
import { loudnessProfileEvaluate } from "../../lib/loudnessProfileEvaluate.js";
import { watchedMetricIds } from "../../lib/loudnessProfileCatalog.js";
import { buildStatsValues } from "../../lib/statsCatalog.js";
import {
  forgetStatsViewport,
  measureStatsViewport,
  publishStatsViewport,
} from "../../lib/statsViewport.js";
import {
  loudnessLabelClass,
  loudnessStatusValueClass,
} from "../../lib/loudnessProfileStatusClasses.js";

const METRIC_ROW_LAYOUT =
  "flex min-h-[var(--ui-metric-row-min-h)] items-baseline gap-[var(--ui-metric-row-gap)] px-[var(--ui-metric-row-pad-x)]";

const METRIC_NUMERIC = "font-[family-name:var(--ui-font-mono)] tabular-nums";

/** Stats whose value depends on how channels are summed into loudness. */
export const LAYOUT_DEPENDENT_STAT_IDS = new Set([
  "momentary",
  "shortTerm",
  "integrated",
  "momentaryMax",
  "shortTermMax",
  "lra",
  "psr",
  "plr",
  "dialogueIntegrated",
  "dialogueRange",
  "loudnessToDialogueRatio",
]);

function MetricRow({ id, label, shortLabel, value, unit, active, hint, status, watched }) {
  const { valueColumnCh, unitColumnEm } = UI_PREFERENCES.modules.stats.metrics;
  const labelClass = cn(
    "min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-left text-[length:var(--ui-fs-metric-meta)] font-medium tracking-wide leading-normal",
    loudnessLabelClass(watched)
  );
  const valueClass = cn(
    METRIC_NUMERIC,
    "shrink-0 text-right text-[length:var(--ui-fs-metric-value)] font-semibold leading-none",
    loudnessStatusValueClass(status)
  );
  const unitClass =
    "@max-[180px]:hidden shrink-0 text-right text-[length:var(--ui-fs-metric-meta)] font-medium leading-none text-muted-foreground";
  const content = (
    <>
      {id === "dialogueCoverage" && <DialogueActivityDot active={active} />}
      <span className={labelClass} data-loudness-watched={watched ? "true" : "false"}>
        <span data-stats-label className="@max-[240px]:hidden">
          {label}
        </span>
        <span data-stats-label className="hidden @max-[240px]:inline">
          {shortLabel ?? label}
        </span>
      </span>
      <span className="flex shrink-0 items-baseline gap-[var(--ui-metric-row-gap)]">
        {/* data-stat-value: the one thing Stats and Dock Stats must agree on, addressable so a
            test can compare the two surfaces' colouring directly. */}
        <span
          data-stat-value={id}
          data-loudness-status={status ?? "off"}
          className={valueClass}
          style={{ width: `${valueColumnCh}ch` }}
        >
          {value}
        </span>
        <span className={unitClass} style={{ width: `${unitColumnEm}em` }}>
          {unit}
        </span>
      </span>
    </>
  );

  return (
    <HoverTip tip={hint} tipClassName="whitespace-normal w-max max-w-[15rem]">
      <div data-stats-row={id} className={METRIC_ROW_LAYOUT}>
        {content}
      </div>
    </HoverTip>
  );
}

export function StatsPanel() {
  const { statsMetrics, dialogueActiveNow } = useMetricsData();
  const { displayAudio } = useFrameData() ?? {};
  const { panelControls, panelId, panelVisible } = usePanelInstanceData();
  const { document: loudnessProfileDocument } = useLoudnessProfile();
  const statsVisibleIds = panelControls?.statsVisibleIds;
  const statsOrder = panelControls?.statsOrder;
  const visibleIds = Array.isArray(statsVisibleIds) ? statsVisibleIds : [];
  const allMetrics = Array.isArray(statsMetrics) ? statsMetrics : [];
  const metricById = new Map(allMetrics.map((metric) => [metric.id, metric]));
  const orderedMetrics = Array.isArray(statsOrder)
    ? statsOrder.map((id) => metricById.get(id)).filter(Boolean)
    : allMetrics;
  const visibleMetrics = orderedMetrics.filter((metric) => visibleIds.includes(metric.id));
  const rowOrder = visibleMetrics.map(({ id }) => id).join("|");
  const listRef = useRef(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !panelId || panelVisible === false) return undefined;
    let frame = 0;
    const publish = () => {
      frame = 0;
      const viewport = measureStatsViewport(list);
      if (viewport) publishStatsViewport(panelId, list, viewport);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(publish);
    };
    publish();
    list.addEventListener("scroll", schedule, { passive: true });
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    observer?.observe(list);
    for (const row of list.querySelectorAll("[data-stats-row]")) observer?.observe(row);
    return () => {
      list.removeEventListener("scroll", schedule);
      observer?.disconnect();
      cancelAnimationFrame(frame);
      forgetStatsViewport(panelId, list);
    };
  }, [panelId, panelVisible, rowOrder]);

  const values = displayAudio ? buildStatsValues(displayAudio) : {};
  const statuses = loudnessProfileEvaluate(loudnessProfileDocument, {
    values,
    integratedReady: Number.isFinite(values.integrated),
  });
  const watchedIds = new Set(watchedMetricIds(loudnessProfileDocument));

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden py-[var(--ui-panel-pad-y)] px-[calc(var(--ui-panel-pad-x)-var(--ui-metric-row-pad-x))]">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-0">
        <div
          ref={listRef}
          data-stats-viewport
          className="flex min-h-0 flex-1 flex-col gap-[var(--ui-metric-list-gap)] overflow-y-auto"
        >
          {visibleMetrics.length > 0 ? (
            visibleMetrics.map((metric) => (
              <MetricRow
                key={metric.id}
                {...metric}
                status={statuses[metric.id]}
                watched={watchedIds.has(metric.id)}
                active={metric.id === "dialogueCoverage" && dialogueActiveNow}
              />
            ))
          ) : (
            <div className="px-[var(--ui-metric-row-pad-x)] text-[length:var(--ui-fs-metric-meta)] font-medium text-muted-foreground">
              No stats selected
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
