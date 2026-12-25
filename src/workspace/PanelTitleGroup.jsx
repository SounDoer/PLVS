import { PANEL_HEADER_TITLE_GROUP, SHOW_PANEL_TITLE_ICON } from "@/lib/shellLayout";
import { cn } from "@/lib/utils";

/** @param {{ icon: import("react").ElementType, title: string, showIcon?: boolean, className?: string, [key: string]: any }} props */
export function PanelTitleGroup({
  icon: Icon,
  title,
  showIcon = SHOW_PANEL_TITLE_ICON,
  className,
  ...props
}) {
  return (
    <span data-panel-title-group className={cn(PANEL_HEADER_TITLE_GROUP, className)} {...props}>
      {showIcon && Icon ? (
        <span
          data-panel-title-icon
          className="flex w-[var(--ui-chart-y-axis-rail-w)] shrink-0 items-center justify-center"
        >
          <Icon className="size-[1em]" />
        </span>
      ) : null}
      <span className="truncate max-w-[8rem]">{title}</span>
    </span>
  );
}
