import { adaptiveTimeTicks } from "../../math/historyMath.js";
import { cn } from "@/lib/utils";
import { CAPTION_TEXT } from "@/lib/shellLayout";
import { axisLabelClass } from "@/lib/axisLabelClasses.js";
import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import { axisTickPosition, layoutAxisLabels } from "../../lib/axisLabelLayout.js";

const RAIL_HOVER = "hover:bg-ui-hover";

// The chart display area insets its content at the top; a rail whose plot does that has to match,
// or its labels name positions the plot draws elsewhere. Passing `inset` is how a rail declares it
// is paired with such a plot -- the spectrogram's canvas fills its box edge to edge, so its rail
// leaves this off.
const SCALE_INSET = "top-[var(--ui-chart-inset-top)] bottom-[var(--ui-space-0)]";

// The first and last labels are tucked against their edges instead of being centred on their
// value, so that neither overhangs the plot. Which edge a pinned tick belongs to comes from its
// fraction, not its index: frequency ticks run low to high,
// so their first entry is the bottom one, while dB ticks run the other way.
/**
 * @param {number} index
 * @param {number} frac
 * @param {number} count
 */
export const tickPosition = axisTickPosition;

function useAxisLabels(axis, ticks, policy, referenceKey) {
  const [track, setTrack] = useState(null);
  const [hidden, setHidden] = useState(/** @type {(string|number)[]} */ ([]));
  const [referenceEdge, setReferenceEdge] = useState(null);
  // Meter frames change marker opacity, but not the tick geometry. Do not remeasure on each frame.
  const key = JSON.stringify(ticks.map(({ key, frac, label }) => [key, frac, String(label)]));
  const descriptors = useMemo(() => JSON.parse(key), [key]);
  useLayoutEffect(() => {
    if (!track) return undefined;
    const labels = [...track.querySelectorAll("[data-axis-tick]")];
    const measure = () => {
      const rect = track.getBoundingClientRect();
      const extent = axis === "x" ? rect.width : rect.height;
      const trackStyle = getComputedStyle(track);
      const measured = descriptors.flatMap(([key, frac, text], index) => {
        // An empty label marks a tick that pins its edge without being named; it takes no room.
        if (text === "") return [];
        const label = labels[index];
        const style = label ? getComputedStyle(label) : trackStyle;
        return {
          key,
          frac,
          position: labelPosition(policy, index, frac, descriptors.length),
          size:
            axis === "x"
              ? (label?.getBoundingClientRect().width ?? 0)
              : (policy === "time" ? label?.getBoundingClientRect().height : 0) ||
                parseFloat(style.lineHeight) ||
                parseFloat(style.fontSize) ||
                parseFloat(trackStyle.fontSize) ||
                0,
        };
      });
      // A Profile can sit arbitrarily close to either edge. Tuck its text into
      // the track like an endpoint, and reserve the same box that we paint.
      if (policy === "loudness") {
        const ref = measured.find((tick) => tick.key === referenceKey);
        let edge = null;
        if (ref && Math.min(ref.frac, 1 - ref.frac) * extent < ref.size / 2) {
          edge = ref.frac < 0.5 ? "start" : "end";
          ref.position = edge;
        }
        setReferenceEdge(edge);
      }
      const next = layoutAxisLabels(measured, extent, {
        policy: policy === "loudness" ? "range" : policy,
        referenceKey,
      });
      const nextHidden = [...next.hidden];
      setHidden((current) =>
        JSON.stringify(current) === JSON.stringify(nextHidden) ? current : nextHidden
      );
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(track);
    for (const label of labels) observer?.observe(label);
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer?.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [track, axis, descriptors, policy, referenceKey]);
  const hiddenKeys = useMemo(() => new Set(hidden), [hidden]);
  return { trackRef: setTrack, hidden: hiddenKeys, referenceEdge };
}

/**
 * One axis rail: the label track beside or beneath a plot, and the surface its zoom/pan gestures
 * land on. Pass `interaction` from useAxisInteraction to make it editable, or leave it out for a
 * rail that only labels a fixed range.
 *
 * @param {object} props
 * @param {"x"|"y"} props.axis
 * @param {Array<{key: string|number, label: import("react").ReactNode, frac: number, className?: string, opacity?: number}>} props.ticks
 *   `frac` runs 0 at the rail's start (top for y, left for x) to 1 at its end. `opacity` fades a
 *   label that something drawn over the rail would otherwise collide with.
 * @param {{axisRef?: import("react").Ref<HTMLDivElement>, axisHandlers?: import("react").DOMAttributes<HTMLDivElement>, isActive?: boolean, cursorStyle?: string}} [props.interaction] Result of useAxisInteraction. Omit for a passive rail.
 * @param {boolean} [props.active] Highlight driven from the plot area, ORed with the rail's own.
 * @param {boolean} [props.inset] Apply the chart's vertical inset. Y rails only.
 * @param {import("react").Ref<HTMLDivElement>} [props.railRef] Ref for a passive rail that still has to be measured. Ignored
 *   when `interaction` is given, which brings its own.
 * @param {string} [props.className]
 * @param {import("react").CSSProperties} [props.style]
 * @param {import("react").ReactNode} [props.children]
 * @param {Record<string, unknown> & {ref?: import("react").Ref<HTMLDivElement>}} [props.scaleProps] Extra props for the tick track, for panels that hang test or
 *   layout hooks off it.
 * @param {"range"|"time"|"fixed"|"loudness"} [props.labelPolicy] Semantic label-selection policy.
 * @param {string|number} [props.referenceKey] Optional reference tick that outranks endpoints.
 * @param {(keys: Set<string|number>) => void} [props.onHiddenChange] Keep an optional grid in sync with fitted labels.
 */
export function AxisRail({
  axis,
  ticks,
  interaction,
  railRef,
  active = false,
  inset = false,
  className,
  style,
  scaleProps,
  labelPolicy = "range",
  referenceKey,
  onHiddenChange,
  children,
  ...rest
}) {
  const isY = axis === "y";
  const interactive = Boolean(interaction);
  const highlighted = (interaction?.isActive ?? false) || active;
  const layout = useAxisLabels(axis, ticks, labelPolicy, referenceKey);
  useLayoutEffect(() => {
    onHiddenChange?.(layout.hidden);
  }, [onHiddenChange, layout.hidden]);
  const setTrackRef = layout.trackRef;
  const suppliedTrackRef = scaleProps?.ref;
  const trackRef = useCallback(
    (node) => {
      setTrackRef(node);
      if (typeof suppliedTrackRef === "function") suppliedTrackRef(node);
      else if (suppliedTrackRef) suppliedTrackRef.current = node;
    },
    [setTrackRef, suppliedTrackRef]
  );
  return (
    <div
      ref={interaction?.axisRef ?? railRef}
      {...(interaction?.axisHandlers ?? {})}
      style={{
        cursor: interaction?.cursorStyle ?? "default",
        ...style,
      }}
      data-axis-label-policy={labelPolicy}
      data-axis-reference-key={referenceKey}
      data-active={highlighted ? "true" : "false"}
      className={cn(
        CAPTION_TEXT,
        "relative select-none",
        interactive && RAIL_HOVER,
        className,
        highlighted && "text-foreground"
      )}
      {...rest}
    >
      <div
        className={cn(
          "absolute",
          isY ? cn("inset-x-0", inset ? SCALE_INSET : "top-0 bottom-0") : "inset-0"
        )}
        {...scaleProps}
        ref={trackRef}
      >
        {ticks.map(({ key, label, frac, className: tickClassName, opacity }, index) => {
          const position =
            key === referenceKey && layout.referenceEdge
              ? layout.referenceEdge
              : labelPosition(labelPolicy, index, frac, ticks.length);
          const hidden = layout.hidden.has(key);
          const style = /** @type {import("react").CSSProperties} */ ({
            ...(position === "middle" ? { [isY ? "top" : "left"]: `${frac * 100}%` } : {}),
            ...(labelPolicy === "time" && isY ? { whiteSpace: "pre" } : {}),
            ...(opacity !== undefined ? { opacity } : {}),
            ...(hidden ? { visibility: "hidden" } : {}),
          });
          return (
            <span
              key={key}
              data-axis-tick=""
              aria-hidden={hidden || opacity === 0 ? true : undefined}
              className={axisLabelClass(
                axis,
                position,
                cn(tickClassName, labelPolicy === "time" && isY && "text-right")
              )}
              style={Object.keys(style).length > 0 ? style : undefined}
            >
              {label}
            </span>
          );
        })}
        {children}
      </div>
    </div>
  );
}

// Time axis rails are driven by useHistoryInteraction, which hands back bare handlers rather than a
// useAxisInteraction result. Wrap them into the shape AxisRail expects. Their highlight is passed
// separately as `active`, because a time axis also lights up when something else moves time.
export function timeAxisInteraction(handlers, vertical = false) {
  return handlers
    ? { axisHandlers: handlers, cursorStyle: vertical ? "ns-resize" : "ew-resize" }
    : undefined;
}

function labelPosition(policy, index, frac, count) {
  if (policy === "time" && frac > 0 && frac < 1) return "middle";
  return tickPosition(index, frac, count);
}

/** @param {Parameters<typeof AxisRail>[0] & {clock?: (t:number)=>number,reverse?:boolean}} props */
export function TimeAxisRail({ clock, reverse, ticks, ...props }) {
  const [track, setTrack] = useState(null);
  const [size, setSize] = useState({ extent: 0, font: 11 });
  const vertical = props.axis === "y";
  useLayoutEffect(() => {
    if (!track || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const rect = track.getBoundingClientRect();
      const extent = vertical ? rect.height : rect.width;
      const font = parseFloat(getComputedStyle(track).fontSize) || 11;
      setSize((prev) => (prev.extent === extent && prev.font === font ? prev : { extent, font }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, [track, vertical]);
  const labels =
    clock && size.extent > 0
      ? adaptiveTimeTicks(clock, size.extent, vertical, size.font, reverse)
      : ticks;
  return <AxisRail {...props} scaleProps={{ ref: setTrack }} ticks={labels} labelPolicy="time" />;
}
