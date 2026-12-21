import { cn } from "@/lib/utils";
import { IconAction } from "@/components/ui/icon-action";

export const MANAGEMENT_ROW_CLASS =
  "group flex min-h-[var(--ui-height-m)] w-full items-center gap-2 rounded-xs px-2 text-[length:var(--ui-font-m)] hover:bg-ui-hover focus-within:bg-ui-hover";

export const LIST_ACTIONS_CLASS = "compact-actions gap-0";

export const MANAGEMENT_ROW_ACTIONS_CLASS = cn(
  LIST_ACTIONS_CLASS,
  "flex shrink-0 items-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
);

/**
 * @param {{
 *   label: string,
 *   icon: import("react").ReactNode,
 *   onClick: (...args: any[]) => any,
 *   onMouseDown?: (...args: any[]) => any,
 *   className?: string,
 *   disabled?: boolean,
 *   tip?: string,
 *   tipSide?: "top" | "bottom" | "left" | "right",
 *   tipAlign?: "start" | "center" | "end",
 * }} props
 */
export function ManagementIconAction({
  label,
  icon,
  onClick,
  onMouseDown,
  className,
  disabled = false,
  tip,
  tipSide = "top",
  tipAlign = "center",
}) {
  return (
    <IconAction
      aria-label={label}
      disabled={disabled}
      className={cn("py-1 disabled:pointer-events-none disabled:opacity-50", className)}
      onClick={onClick}
      onMouseDown={onMouseDown}
      tip={tip}
      tipSide={tipSide}
      tipAlign={tipAlign}
    >
      {icon}
    </IconAction>
  );
}
