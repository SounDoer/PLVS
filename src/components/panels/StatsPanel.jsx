import { PanelNotice } from "./PanelNotice.jsx";
import { cn } from "@/lib/utils";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { StatsOff } from "../StatsOff.jsx";
import { DialogueActivityDot } from "../DialogueActivityDot.jsx";
import { UI_PREFERENCES } from "../../preferences/data.js";
import {
  useFrameData,
  useMetricsData,
  usePanelInstanceData,
} from "../../workspace/AudioDataContext.jsx";
import { HoverTip } from "@/components/HoverTip";
import { usePanelProfile } from "../../hooks/PanelProfile.jsx";
import { loudnessProfileEvaluate } from "../../lib/loudnessProfileEvaluate.js";
import { watchedMetricIds } from "../../lib/loudnessProfileCatalog.js";
import { buildStatsValues, DIALOGUE_STAT_IDS } from "../../lib/statsCatalog.js";
import { forgetStatsViewport, publishStatsViewport } from "../../lib/statsViewport.js";
import {
  loudnessLabelClass,
  loudnessStatusValueClass,
} from "../../lib/loudnessProfileStatusClasses.js";

const METRIC_ROW_LAYOUT =
  "flex min-h-[var(--ui-metric-row-min-h)] items-baseline gap-[var(--ui-space-2)] px-[var(--ui-space-1)]";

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

function measureLabelMode(list) {
  const widths = [];
  let shortFits = true;
  const rows = [...list.querySelectorAll("[data-stats-row]")];
  const unitWidth = Math.ceil(
    Math.max(
      0,
      ...rows.map(
        (row) => row.querySelector("[data-stats-unit-text]").getBoundingClientRect().width
      )
    )
  );
  const unitWidthCss = `${unitWidth}px`;
  if (list.style.getPropertyValue("--stats-unit-width") !== unitWidthCss) {
    list.style.setProperty("--stats-unit-width", unitWidthCss);
  }
  for (const row of rows) {
    const label = row.querySelector("[data-stats-label-box]");
    const value = row.querySelector("[data-stat-value]");
    const full = row.querySelector("[data-stats-full]");
    const short = row.querySelector("[data-stats-short]");
    const marker = row.querySelector("[data-stats-activity]");
    const rowStyle = getComputedStyle(row);
    const gap = parseFloat(rowStyle.columnGap) || 0;
    const paddingRight = parseFloat(rowStyle.paddingRight) || 0;
    const withoutUnit =
      row.getBoundingClientRect().right -
      label.getBoundingClientRect().left -
      value.getBoundingClientRect().width -
      paddingRight -
      gap;
    const markerWidth = marker ? marker.getBoundingClientRect().width : 0;
    const shortWidth = short.getBoundingClientRect().width;
    if (withoutUnit < Math.min(12, shortWidth) + markerWidth)
      return { mode: "too-small", shortIds: [] };
    const withUnit = withoutUnit - (unitWidth > 0 ? unitWidth + gap : 0);
    widths.push({
      id: row.dataset.statsRow,
      full: full.getBoundingClientRect().width + markerWidth,
      withUnit,
      withoutUnit,
    });
    shortFits &&= shortWidth + markerWidth <= withUnit;
  }
  // The unit column is shared. Refit every name after deciding whether it stays.
  const shortIds = widths
    .filter((row) => row.full > (shortFits ? row.withUnit : row.withoutUnit))
    .map((row) => row.id);
  return { mode: !shortFits ? "no-unit" : shortIds.length ? "short" : "full", shortIds };
}

/**
 * @typedef {ReturnType<typeof import("../../lib/statsCatalog.js").buildStatsMetrics>[number] & {
 *   shortLabel?: string, active?: boolean, status?: string, watched: boolean,
 *   offHint?: string, full: boolean, mode: string, hasUnits: boolean, panelId?: string
 * }} MetricRowProps
 */

// The catalog rebuilds on each frame. Compare the displayed fields and the
// independently evaluated profile status so rounding never hides a warning.
const MetricRow = memo(function MetricRow(
  /** @type {MetricRowProps} */ {
    panelId,
    id,
    label,
    shortLabel,
    value,
    unit,
    active,
    hint,
    offHint,
    status,
    watched,
    mode,
    full,
    hasUnits,
  }
) {
  const { valueColumnCh } = UI_PREFERENCES.modules.stats.metrics;
  const labelClass = cn(
    "min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-left text-[length:var(--ui-font-m)] font-normal tracking-wide leading-normal",
    loudnessLabelClass(!offHint && watched)
  );
  const valueClass = cn(
    METRIC_NUMERIC,
    "shrink-0 text-right text-[length:var(--ui-font-l)] font-semibold leading-none",
    offHint ? "text-muted-foreground" : loudnessStatusValueClass(status)
  );
  const tooSmall = mode === "too-small";
  const hideUnit = !hasUnits || mode === "no-unit" || tooSmall;
  const measureOnly = "invisible pointer-events-none absolute left-0 top-0";
  const unitClass =
    "shrink-0 text-right text-[length:var(--ui-font-m)] font-normal leading-normal text-muted-foreground";
  const content = (
    <>
      <span data-stats-label-box className="flex min-w-0 flex-1 items-baseline">
        <span className="flex min-w-0 max-w-full items-center">
          <span
            className={cn(labelClass, "relative")}
            data-loudness-watched={!offHint && watched ? "true" : "false"}
          >
            <span
              data-stats-full
              data-stats-label={full && !tooSmall ? "" : undefined}
              aria-hidden={!full}
              className={!full ? cn("w-max", measureOnly) : undefined}
            >
              {label}
            </span>
            <span
              data-stats-short
              data-stats-label={!full && !tooSmall ? "" : undefined}
              aria-hidden={full}
              className={full ? cn("w-max", measureOnly) : undefined}
            >
              {shortLabel ?? label}
            </span>
          </span>
          {id === "dialogueCoverage" && (
            <span
              data-stats-activity
              className={cn("inline-flex shrink-0 items-center pl-1", offHint && "invisible")}
              aria-hidden={!!offHint}
            >
              <DialogueActivityDot active={!offHint && active} />
            </span>
          )}
        </span>
      </span>
      <span className="relative flex shrink-0 items-baseline gap-[var(--ui-space-2)]">
        {/* data-stat-value: the one thing Stats and Dock Stats must agree on, addressable so a
            test can compare the two surfaces' colouring directly. */}
        <span
          data-stat-value={id}
          data-loudness-status={offHint ? "off" : (status ?? "off")}
          className={valueClass}
          style={{ width: `${valueColumnCh}ch` }}
        >
          {offHint ? <StatsOff /> : value}
        </span>
        <span
          data-stats-unit
          aria-hidden={hideUnit || !!offHint}
          className={cn(unitClass, hideUnit && measureOnly, offHint && "invisible order-first")}
          style={{ width: "var(--stats-unit-width, 0px)" }}
        >
          <span data-stats-unit-text className="inline-block">
            {unit}
          </span>
        </span>
      </span>
    </>
  );

  return (
    <HoverTip tip={offHint ?? hint} tipClassName="whitespace-normal w-max max-w-[15rem]">
      <div
        data-stats-row={id}
        data-ui-target={panelId ? `stat:${panelId}:${id}` : undefined}
        aria-hidden={tooSmall || undefined}
        className={METRIC_ROW_LAYOUT}
      >
        {content}
      </div>
    </HoverTip>
  );
});

export function StatsPanel() {
  const { statsMetrics, dialogueActiveNow, dialogueOffHint } = useMetricsData();
  const { displayAudio } = useFrameData() ?? {};
  const { panelControls, panelId, panelVisible } = usePanelInstanceData();
  const loudnessProfileDocument = usePanelProfile();
  const statsVisibleIds = panelControls?.statsVisibleIds;
  const statsOrder = panelControls?.statsOrder;
  const visibleIds = Array.isArray(statsVisibleIds) ? statsVisibleIds : [];
  const allMetrics = Array.isArray(statsMetrics) ? statsMetrics : [];
  const metricById = new Map(allMetrics.map((metric) => [metric.id, metric]));
  const orderedMetrics = Array.isArray(statsOrder)
    ? statsOrder.map((id) => metricById.get(id)).filter(Boolean)
    : allMetrics;
  const visibleMetrics = orderedMetrics.filter((metric) => visibleIds.includes(metric.id));
  const [{ mode, shortIds }, setLayout] = useState(
    /** @type {{mode: string, shortIds: string[]}} */ ({ mode: "full", shortIds: [] })
  );
  const showTooSmall = mode === "too-small" && visibleMetrics.length > 0;
  const hasUnits = visibleMetrics.some(({ unit }) => Boolean(unit));
  const rowOrder = visibleMetrics.map(({ id }) => id).join("|");
  const listRef = useRef(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !panelId || panelVisible === false) return undefined;
    let frame = 0;
    const publish = () => {
      frame = 0;
      if (list.clientWidth > 0) {
        const next = measureLabelMode(list);
        setLayout((prev) =>
          prev.mode === next.mode &&
          prev.shortIds.length === next.shortIds.length &&
          prev.shortIds.every((id, i) => id === next.shortIds[i])
            ? prev
            : next
        );
      }
      publishStatsViewport(panelId, list);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(publish);
    };
    publish();
    list.addEventListener("scroll", schedule, { passive: true });
    const onResize = () => {
      // Capture each observed clamp before another resize can restore the old dimensions.
      publishStatsViewport(panelId, list, undefined, true);
      schedule();
    };
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(onResize) : null;
    observer?.observe(list);
    for (const target of list.querySelectorAll(
      "[data-stats-row], [data-stats-full], [data-stats-short], [data-stats-unit-text], [data-stats-activity]"
    )) {
      observer?.observe(target);
    }
    return () => {
      list.removeEventListener("scroll", schedule);
      observer?.disconnect();
      cancelAnimationFrame(frame);
      forgetStatsViewport(panelId, list);
    };
  }, [panelId, panelVisible, rowOrder]);
  useLayoutEffect(() => {
    if (listRef.current && panelId && panelVisible !== false) {
      publishStatsViewport(panelId, listRef.current);
    }
  }, [mode, panelId, panelVisible]);

  const values = displayAudio ? buildStatsValues(displayAudio, !dialogueOffHint) : {};
  const statuses = loudnessProfileEvaluate(loudnessProfileDocument, {
    values,
    integratedReady: Number.isFinite(values.integrated),
  });
  const watchedIds = new Set(watchedMetricIds(loudnessProfileDocument));

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden py-[var(--ui-space-1)] px-[calc(var(--ui-space-2)-var(--ui-space-1))]">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-0">
        <PanelNotice>{showTooSmall ? "Panel Too Small" : ""}</PanelNotice>
        <div
          ref={listRef}
          data-ui-target={panelId ? `scroll:stats:${panelId}` : undefined}
          data-stats-viewport
          data-stats-mode={mode}
          aria-hidden={showTooSmall}
          className={cn(
            "flex min-h-0 flex-1 flex-col gap-[var(--ui-space-0)] overflow-x-hidden overflow-y-auto [contain:layout_size]",
            showTooSmall && "invisible"
          )}
        >
          {visibleMetrics.length > 0 ? (
            visibleMetrics.map((metric) => (
              <MetricRow
                key={metric.id}
                {...metric}
                panelId={panelId}
                offHint={DIALOGUE_STAT_IDS.has(metric.id) ? dialogueOffHint : undefined}
                full={!shortIds.includes(metric.id)}
                mode={mode}
                hasUnits={hasUnits}
                status={statuses[metric.id]}
                watched={watchedIds.has(metric.id)}
                active={metric.id === "dialogueCoverage" && dialogueActiveNow}
              />
            ))
          ) : (
            <div className="px-[var(--ui-space-1)] text-[length:var(--ui-font-m)] font-normal text-muted-foreground">
              No stats selected
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
