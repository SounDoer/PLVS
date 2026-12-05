import { TruncatingLabel } from "../TruncatingLabel.jsx";
import { cn } from "@/lib/utils";

const ANNOTATION =
  "font-[family-name:var(--ui-font-sans)] text-[length:var(--ui-fs-axis)] leading-none text-[color:var(--ui-text-annotation)]";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** @param {{ text: string } & import("react").ComponentPropsWithoutRef<"span">} props */
export function ChannelLabel({ text, className, ...props }) {
  return (
    <TruncatingLabel
      {...props}
      text={text}
      className={cn(ANNOTATION, "block w-full min-w-0", className)}
    />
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
