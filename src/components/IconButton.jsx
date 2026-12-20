import { ICON_ACTION_CLASS } from "./ui/controlStyles.js";
import { cn } from "@/lib/utils";
import { HoverTip } from "@/components/HoverTip";

/**
 * A small icon-only button with an optional tooltip.
 *
 * @param {{
 *   icon: import("react").ReactNode,
 *   tip: string,
 *   disabled?: boolean,
 *   onClick?: (event: import("react").MouseEvent<HTMLButtonElement>) => void,
 *   onMouseDown?: (event: import("react").MouseEvent) => void,
 *   className?: string,
 *   tipSide?: "bottom" | "top" | "left" | "right",
 *   tipAlign?: "start" | "center" | "end",
 *   "aria-label"?: string,
 *   "aria-pressed"?: boolean,
 *   "data-tour-target"?: string,
 *   "data-ui-target"?: string,
 * }} props
 */
export function IconButton({
  icon,
  tip,
  disabled = false,
  onClick,
  onMouseDown,
  className,
  tipSide = "bottom",
  tipAlign = "center",
  "aria-label": ariaLabel,
  "aria-pressed": ariaPressed,
  "data-tour-target": tourTarget,
  "data-ui-target": uiTarget,
}) {
  return (
    <HoverTip tip={tip} side={tipSide} align={tipAlign}>
      <button
        type="button"
        data-tour-target={tourTarget}
        data-ui-target={uiTarget}
        aria-label={ariaLabel ?? tip}
        aria-pressed={ariaPressed}
        disabled={disabled}
        onClick={onClick}
        onMouseDown={onMouseDown}
        className={cn(ICON_ACTION_CLASS, className)}
      >
        {icon}
      </button>
    </HoverTip>
  );
}
