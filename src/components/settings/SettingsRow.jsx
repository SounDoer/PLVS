import { CircleHelp } from "lucide-react";
import { cn } from "@/lib/utils";
import { IconAction } from "@/components/ui/icon-action";
import { HoverTip } from "../HoverTip.jsx";

export const ROW_CLASS =
  "flex min-h-[var(--ui-height-m)] flex-wrap items-center gap-x-2 gap-y-1 rounded-xs";

const ROW_LABEL_CLASS = "min-w-0 text-[length:var(--ui-font-m)] text-muted-foreground";

const ROW_VALUE_CLASS = "ml-auto flex min-w-0 max-w-full items-center justify-end";

/**
 * @param {{
 *   children: import("react").ReactNode,
 *   label?: string,
 *   labelNode?: import("react").ReactNode,
 *   className?: string,
 *   [key: string]: any,
 * }} props
 */
export function SettingsRow({ children, label, labelNode, className, uiTarget, ...props }) {
  return (
    <div data-settings-row className={cn(ROW_CLASS, className)} {...props}>
      {labelNode ?? (label ? <span className={ROW_LABEL_CLASS}>{label}</span> : null)}
      <div data-settings-row-value data-ui-target={uiTarget} className={ROW_VALUE_CLASS}>
        {children}
      </div>
    </div>
  );
}

export function SettingsLabelWithTip({ label, tip }) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <span className={ROW_LABEL_CLASS}>{label}</span>
      <HoverTip
        tip={tip}
        side="bottom"
        align="start"
        className="inline-flex shrink-0"
        tipClassName="w-max max-w-[18rem] whitespace-normal"
      >
        <IconAction aria-label={`${label} help: ${tip}`} className="p-1">
          <CircleHelp className="size-[1em]" aria-hidden />
        </IconAction>
      </HoverTip>
    </div>
  );
}
