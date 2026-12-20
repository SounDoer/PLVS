import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { HoverTip } from "@/components/HoverTip.jsx";
import { InlineConfirm } from "@/components/InlineConfirm.jsx";
import { ManagementIconAction } from "@/components/ManagementRow.jsx";
import { cn } from "@/lib/utils";

/**
 * Standard two-step action for restoring a group of settings.
 *
 * The action keeps a constant footprint, remains visible while disabled, and
 * replaces itself with inline cancel/confirm controls when armed.
 */
/**
 * @param {{
 *   label: string,
 *   onReset: (...args: any[]) => any,
 *   isDefault?: boolean,
 *   tip?: string,
 *   defaultTip?: string,
 *   confirmLabel?: string,
 *   cancelLabel?: string,
 *   side?: "top" | "bottom" | "left" | "right",
 *   align?: "start" | "center" | "end",
 *   compact?: boolean,
 *   className?: string,
 *   onArmedChange?: (...args: any[]) => any,
 *   confirmation?: { armed: boolean, setArmed: (armed: boolean) => void, dismissOnConfirm?: boolean },
 *   [key: string]: any,
 * }} props
 */
export function ResetAction({
  label,
  onReset,
  isDefault = false,
  tip = label,
  defaultTip = "Using Defaults",
  confirmLabel = `Confirm ${label.toLowerCase()}`,
  cancelLabel = `Cancel ${label.toLowerCase()}`,
  side = "top",
  align = "end",
  compact = false,
  className,
  onArmedChange,
  confirmation,
  ...props
}) {
  const [observedArmed, setObservedArmed] = useState(false);
  const armed = confirmation?.armed ?? observedArmed;

  return (
    <div
      data-reset-action
      data-compact={compact || undefined}
      data-armed={armed || undefined}
      className={cn(
        "flex shrink-0 justify-end",
        compact && !armed ? "w-[var(--ui-height-s)]" : "w-[calc(2*var(--ui-height-s))]",
        className
      )}
      {...props}
    >
      <InlineConfirm
        confirmation={confirmation}
        className="w-[calc(2*var(--ui-height-s))] shrink-0 justify-end"
        onConfirm={onReset}
        confirmLabel={confirmLabel}
        cancelLabel={cancelLabel}
        onArmedChange={(nextArmed) => {
          setObservedArmed(nextArmed);
          onArmedChange?.(nextArmed);
        }}
        preserveTriggerSize
        trigger={(arm) => (
          <HoverTip tip={isDefault ? defaultTip : tip} side={side} align={align}>
            <ManagementIconAction
              icon={<RotateCcw className="size-[length:var(--ui-icon)]" />}
              label={label}
              disabled={isDefault}
              onClick={arm}
            />
          </HoverTip>
        )}
      />
    </div>
  );
}
