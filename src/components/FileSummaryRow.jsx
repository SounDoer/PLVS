import { useRef, useLayoutEffect, useState } from "react";
import { CircleAlert } from "lucide-react";
import { MiddleTruncatedText } from "./MiddleTruncatedText.jsx";
import { fitFileMetrics } from "../lib/fileSummaryPreferences.js";
import { SHELL_SURFACE_BASE } from "../lib/shellLayout.js";
import { cn } from "../lib/utils.js";

const inlineGap = "gap-[var(--ui-space-2)]";
const metricGap = "gap-[var(--ui-space-1)]";

export const NO_MEASUREMENT = "-";
export const METRIC_ANNOTATION = "text-[length:var(--ui-font-m)] text-muted-foreground";

export function MetricColumn({ metric }) {
  const value = metric.value;
  const available = value != null;
  return (
    <span className="flex w-max min-w-max flex-col items-start -my-1 px-[var(--ui-space-1)] py-1 whitespace-nowrap">
      <span className={METRIC_ANNOTATION}>{metric.label}</span>
      <span className="text-[length:var(--ui-font-l)] leading-normal">
        <span className="font-[family-name:var(--ui-font-mono)] font-semibold tabular-nums text-foreground">
          {available ? value : NO_MEASUREMENT}
        </span>
        {available && (
          <>
            {" "}
            <span className={METRIC_ANNOTATION}>{metric.unit}</span>
          </>
        )}
      </span>
    </span>
  );
}

export function FileSummaryRow({
  fileName,
  metadata,
  warning,
  history = null,
  target = undefined,
  children,
}) {
  return (
    <section
      aria-label="File Summary"
      data-ui-target={target}
      className={cn(
        "flex w-full min-w-0 items-center bg-[color:var(--ui-surface-panel)] py-[var(--ui-space-1)] text-[length:var(--ui-font-m)]",
        inlineGap,
        SHELL_SURFACE_BASE
      )}
    >
      <div
        className={cn(
          // Grows into width the metrics leave unused; never shrinks below the old fixed width.
          "flex max-w-max min-w-[min(40%,var(--ui-width-s))] flex-[1_1_0px] items-center",
          inlineGap
        )}
      >
        {history}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-[var(--ui-height-s)] min-w-0 items-center">
            <MiddleTruncatedText text={fileName} className="font-semibold text-foreground" />
            {warning}
          </div>
          <div className="min-w-0 text-[length:var(--ui-font-s)] text-muted-foreground [contain:inline-size]">
            {metadata}
          </div>
        </div>
      </div>

      {children}
    </section>
  );
}

export function FittedMetrics({ metrics, renderMetric = undefined, renderOverflow = undefined }) {
  const area = useRef(null);
  const sizing = useRef(null);
  const overflowSizer = useRef(null);
  const [visibleCount, setVisibleCount] = useState(metrics.length);

  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined" || !area.current || !sizing.current) return;
    const measure = () => {
      const width = area.current.getBoundingClientRect().width;
      const widths = Array.from(
        sizing.current.children,
        (child) => child.getBoundingClientRect().width
      );
      const gutter = parseFloat(getComputedStyle(sizing.current).columnGap) || 0;
      setVisibleCount(
        width >= sizing.current.getBoundingClientRect().width
          ? widths.length
          : fitFileMetrics(
              width,
              widths,
              gutter,
              overflowSizer.current.getBoundingClientRect().width
            )
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(area.current);
    observer.observe(sizing.current);
    measure();
    return () => observer.disconnect();
  }, [metrics]);
  const visible = metrics.slice(0, visibleCount);
  const hidden = metrics.slice(visibleCount);

  return (
    <div ref={area} className="relative flex min-w-0 flex-auto justify-end">
      {/* Reserve the natural width of all selected metrics before the filename grows. */}
      <div aria-hidden="true" className="pointer-events-none invisible shrink-0">
        <div ref={sizing} className={cn("flex w-max", metricGap)}>
          {metrics.map((metric) => (
            <MetricColumn key={metric.id} metric={metric} />
          ))}
        </div>
        <span ref={overflowSizer} className="absolute w-[var(--ui-height-s)]" />
      </div>
      <div className={cn("absolute inset-0 flex items-center justify-end", metricGap)}>
        {visible.map((metric) =>
          renderMetric ? renderMetric(metric) : <MetricColumn key={metric.id} metric={metric} />
        )}
        {hidden.length ? (
          renderOverflow ? (
            renderOverflow(hidden)
          ) : (
            <span
              className="w-[var(--ui-height-s)] text-center"
              aria-label={hidden
                .map(
                  (m) => m.label + " " + (m.value == null ? NO_MEASUREMENT : m.value + " " + m.unit)
                )
                .join(", ")}
            >
              +{hidden.length}
            </span>
          )
        ) : null}
      </div>
    </div>
  );
}

export function DisplayFileSummary({ summary }) {
  const { fileName, metadata, warnings, metrics } = summary;
  return (
    <FileSummaryRow
      fileName={fileName}
      warning={
        warnings.length ? (
          <CircleAlert
            role="img"
            aria-label={warnings.join(" ")}
            className="size-[length:var(--ui-icon)] shrink-0 text-[color:var(--ui-feedback-warning)]"
          />
        ) : null
      }
      metadata={<span className="block truncate">{metadata || "No Media Metadata"}</span>}
    >
      <div className="ml-auto flex min-w-0 items-center gap-[var(--ui-space-1)]">
        <FittedMetrics metrics={metrics} />
      </div>
    </FileSummaryRow>
  );
}
