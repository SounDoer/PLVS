import { useCallback } from "react";
import { useHoverTip, useIdentifierFocus } from "../HoverTip.jsx";
import { cn } from "@/lib/utils";
import { chartChannelName } from "@/lib/chartChannelName.js";

const ANNOTATION =
  "font-[family-name:var(--ui-font-sans)] text-[length:var(--ui-font-s)] leading-none text-[color:var(--ui-text-annotation)]";
const RAIL_OVERHANG = "[--channel-label-overhang:calc(var(--ui-space-2)+var(--ui-space-1)*0.5)]";
const LAYOUT_ROUNDING_PX = 1 / 64;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * @param {{ text: string, rail?: boolean } & import("react").ComponentPropsWithoutRef<"span">} props
 *   `rail`: the label sits in the shared label rail, right-aligned with the value labels, half the
 *   axis gap into it. Its box includes the left padding available to the text.
 */
export function ChannelLabel({ text: name, rail = false, className, ...props }) {
  const text = chartChannelName(name);
  const shortened = text !== name;
  const { anchorRef, showTip, hideTip, tipNode } = useHoverTip({
    tip: name,
    side: "top",
    align: "start",
  });
  const clipped = useCallback(
    (target) => {
      const label = target.firstElementChild;
      const glyphs = rail ? label.firstElementChild : label;
      const clip = rail ? label : target;
      return (
        shortened ||
        glyphs.getBoundingClientRect().width >
          clip.getBoundingClientRect().width + LAYOUT_ROUNDING_PX
      );
    },
    [rail, shortened]
  );
  useIdentifierFocus(anchorRef, clipped, showTip, hideTip, name);
  return (
    <span
      {...props}
      ref={anchorRef}
      className={cn(
        ANNOTATION,
        "min-w-0 cursor-default select-none",
        rail
          ? cn(
              RAIL_OVERHANG,
              "-ml-[var(--channel-label-overhang)] flex w-[calc(100%+var(--channel-label-overhang))] shrink-0 translate-x-[calc(var(--ui-space-1)*0.5)] justify-end whitespace-nowrap"
            )
          : "block w-full truncate",
        className
      )}
      onMouseEnter={({ currentTarget }) => {
        if (clipped(currentTarget)) showTip();
      }}
      onMouseLeave={hideTip}
    >
      {rail ? (
        <span className="min-w-0 truncate text-start">
          <span>{text}</span>
        </span>
      ) : (
        <span>{text}</span>
      )}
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
      <span
        data-channel-label-overhang
        className={cn(RAIL_OVERHANG, "block w-[var(--channel-label-overhang)]")}
      />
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
