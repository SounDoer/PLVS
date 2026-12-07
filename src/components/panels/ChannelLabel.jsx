import { useHoverTip } from "../HoverTip.jsx";
import { cn } from "@/lib/utils";

const ANNOTATION =
  "font-[family-name:var(--ui-font-sans)] text-[length:var(--ui-fs-axis)] leading-none text-[color:var(--ui-text-annotation)]";
const LAYOUT_ROUNDING_PX = 1 / 64;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * A channel's name on a chart. A numbered channel shows only its number (`12` for `Ch 12`), so
 * every name fits the fixed label rail; the full name stays available on hover. Role names (`L`,
 * `LFE`, `Ltf`, ...) are unchanged.
 * @param {string} name
 */
export function chartChannelName(name) {
  return name.replace(/^Ch (\d+)$/, "$1");
}

/**
 * @param {{ text: string, rail?: boolean } & import("react").ComponentPropsWithoutRef<"span">} props
 *   `rail`: the label sits in the shared label rail, right-aligned with the value labels, half the
 *   axis gap into it. It is never truncated: the rail fits every chart name.
 */
export function ChannelLabel({ text: name, rail = false, className, ...props }) {
  const text = chartChannelName(name);
  const shortened = text !== name;
  const { anchorRef, showTip, hideTip, tipNode } = useHoverTip({
    tip: name,
    side: "top",
    align: "start",
  });
  return (
    <span
      {...props}
      ref={anchorRef}
      className={cn(
        ANNOTATION,
        "w-full min-w-0 cursor-default select-none",
        rail
          ? "flex translate-x-[calc(var(--ui-chart-axis-gap)*0.5)] justify-end whitespace-nowrap"
          : "block truncate",
        className
      )}
      onMouseEnter={({ currentTarget }) => {
        // Compare layout widths so a fractionally clipped glyph can still open the tip.
        const label = currentTarget.firstElementChild;
        if (
          shortened ||
          label.getBoundingClientRect().width >
            currentTarget.getBoundingClientRect().width + LAYOUT_ROUNDING_PX
        ) {
          showTip();
        }
      }}
      onMouseLeave={hideTip}
    >
      <span className={rail ? "shrink-0" : undefined}>{text}</span>
      {tipNode}
    </span>
  );
}

/**
 * Measure text even when the visible rail is clipped or collapsed.
 * @param {{ names: string[], probesRef?: import("react").Ref<HTMLDivElement> }} props
 */
export function ChannelLabelProbes({ names, probesRef }) {
  return (
    <div
      ref={probesRef}
      aria-hidden="true"
      className="pointer-events-none invisible absolute inset-0 overflow-hidden"
    >
      {names.map((fullName, index) => {
        const name = chartChannelName(fullName);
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
