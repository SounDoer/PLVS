import { useCallback, useLayoutEffect, useRef } from "react";
import { useHoverTip } from "../HoverTip.jsx";
import { useAxisRailWidthReport, widestLabel } from "@/lib/axisRailWidth.js";
import { cn } from "@/lib/utils";

const ANNOTATION =
  "font-[family-name:var(--ui-font-sans)] text-[length:var(--ui-fs-axis)] leading-none text-[color:var(--ui-text-annotation)]";
const LAYOUT_ROUNDING_PX = 1 / 64;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** @param {{ text: string } & import("react").ComponentPropsWithoutRef<"span">} props */
export function ChannelLabel({ text, className, ...props }) {
  const { anchorRef, showTip, hideTip, tipNode } = useHoverTip({
    tip: text,
    side: "top",
    align: "start",
  });
  return (
    <span
      {...props}
      ref={anchorRef}
      className={cn(
        ANNOTATION,
        "block w-full min-w-0 cursor-default truncate select-none",
        className
      )}
      onMouseEnter={({ currentTarget }) => {
        // Compare layout widths so a fractionally clipped glyph can still open the tip.
        const label = currentTarget.firstElementChild;
        if (
          label.getBoundingClientRect().width >
          currentTarget.getBoundingClientRect().width + LAYOUT_ROUNDING_PX
        ) {
          showTip();
        }
      }}
      onMouseLeave={hideTip}
    >
      <span>{text}</span>
      {tipNode}
    </span>
  );
}

/**
 * Measure text even when the visible rail is clipped or collapsed.
 * @param {{ names: string[], probesRef?: import("react").Ref<HTMLDivElement>, sizesRail?: boolean }} props
 *   `sizesRail`: the names sit in the shared `--ui-chart-y-axis-rail-w` column, which the widest
 *   one then widens for the whole window.
 */
export function ChannelLabelProbes({ names, probesRef, sizesRail = false }) {
  const ownRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const railWidth = useAxisRailWidthReport();
  const namesKey = JSON.stringify(names);
  useLayoutEffect(() => {
    const probes = ownRef.current;
    if (!sizesRail || !probes) {
      railWidth.withdraw();
      return undefined;
    }
    const full = [...probes.querySelectorAll("[data-channel-label-full]")];
    const measure = () => railWidth.report(widestLabel(full));
    measure();
    if (typeof ResizeObserver !== "function") return undefined;
    const observer = new ResizeObserver(measure);
    for (const probe of full) observer.observe(probe);
    return () => observer.disconnect();
  }, [sizesRail, namesKey, railWidth]);
  const setRef = useCallback(
    (node) => {
      ownRef.current = node;
      if (typeof probesRef === "function") probesRef(node);
      else if (probesRef) probesRef.current = node;
    },
    [probesRef]
  );
  return (
    <div
      ref={setRef}
      aria-hidden="true"
      className="pointer-events-none invisible absolute inset-0 overflow-hidden"
    >
      {names.map((name, index) => {
        const first = graphemes.segment(name).containing(0)?.segment ?? "";
        return (
          <div key={index}>
            <span
              data-channel-label-full={name}
              className={cn(
                "block w-max whitespace-nowrap before:content-[attr(data-channel-label-full)]",
                ANNOTATION
              )}
            />
            <span
              data-channel-label-minimum={first + "…"}
              className={cn(
                "block w-max whitespace-nowrap before:content-[attr(data-channel-label-minimum)]",
                ANNOTATION
              )}
            />
          </div>
        );
      })}
    </div>
  );
}
