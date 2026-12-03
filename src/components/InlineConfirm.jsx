import { useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { IconAction } from "@/components/ui/icon-action";

/**
 * Two-step inline confirmation for a single destructive control.
 *
 * Idle: renders `trigger(arm)` — the call site's own button, which calls `arm`
 * on activation. Armed: renders an x (cancel) / check (confirm) pair in place,
 * reusing the rename x/check idiom. Confirm runs `onConfirm` and returns to idle;
 * Escape, the x, or unmount cancels with no effect.
 *
 * @param {object} props
 * @param {(arm: () => void) => React.ReactNode} props.trigger
 * @param {() => void} props.onConfirm
 * @param {string} props.confirmLabel  aria-label for the confirm button
 * @param {string} props.cancelLabel   aria-label for the cancel button
 * @param {string} [props.className]
 * @param {(armed: boolean) => void} [props.onArmedChange]
 * @param {{ armed: boolean, setArmed: (armed: boolean) => void, dismissOnConfirm?: boolean }} [props.confirmation]
 * @param {boolean} [props.preserveTriggerSize]
 */
export function InlineConfirm({
  trigger,
  onConfirm,
  confirmLabel,
  cancelLabel,
  className,
  onArmedChange,
  confirmation: controlledConfirmation,
  preserveTriggerSize = false,
}) {
  const [internalArmed, setInternalArmed] = useState(false);
  const armed = controlledConfirmation?.armed ?? internalArmed;
  const setArmed = controlledConfirmation?.setArmed ?? setInternalArmed;
  const focusTargetRef = useRef(null);
  const focusPathRef = useRef(null);
  const restoreFocusRef = useRef(false);

  useEffect(() => onArmedChange?.(armed), [armed, onArmedChange]);

  useEffect(() => {
    if (!armed) {
      if (restoreFocusRef.current) {
        restoreFocusRef.current = false;
        let focusTarget = focusTargetRef.current;
        if (focusTarget && !focusTarget.isConnected && focusPathRef.current) {
          focusTarget = focusPathRef.current.reduce(
            (parent, index) => parent?.children[index],
            document.documentElement
          );
        }
        focusTarget?.focus();
      }
      return;
    }
    const onKey = (e) => {
      if (e.key === "Escape") {
        restoreFocusRef.current = true;
        setArmed(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [armed, setArmed]);

  if (!armed) {
    return trigger(() => {
      const activeElement = document.activeElement;
      focusTargetRef.current =
        activeElement instanceof HTMLElement &&
        activeElement !== document.body &&
        activeElement.isConnected
          ? activeElement
          : null;
      focusPathRef.current = focusTargetRef.current
        ? (() => {
            const path = [];
            let element = focusTargetRef.current;
            while (element !== document.documentElement) {
              const parent = element.parentElement;
              if (!parent) return null;
              path.unshift(Array.from(parent.children).indexOf(element));
              element = parent;
            }
            return path;
          })()
        : null;
      restoreFocusRef.current = false;
      setArmed(true);
    });
  }

  const confirmation = (
    <span
      className={cn(
        "flex items-center gap-1",
        preserveTriggerSize && "absolute inset-0 justify-end",
        !preserveTriggerSize && className
      )}
    >
      <IconAction
        aria-label={cancelLabel}
        tip="Cancel"
        showTipOnFocus={false}
        autoFocus
        onClick={(e) => {
          e.stopPropagation();
          restoreFocusRef.current = true;
          setArmed(false);
        }}
        className="py-1"
      >
        <X className="size-[length:var(--ui-icon-management-action)]" />
      </IconAction>
      <IconAction
        aria-label={confirmLabel}
        tip="Confirm"
        onClick={(e) => {
          e.stopPropagation();
          restoreFocusRef.current = false;
          focusTargetRef.current = null;
          focusPathRef.current = null;
          if (controlledConfirmation?.dismissOnConfirm !== false) setArmed(false);
          onConfirm();
        }}
        className="py-1 text-foreground"
      >
        <Check className="size-[length:var(--ui-icon-management-action)]" />
      </IconAction>
    </span>
  );

  if (preserveTriggerSize) {
    return (
      <div className={cn("relative flex", className)}>
        <div aria-hidden="true" data-inline-confirm-sizer className="invisible flex">
          {trigger(() => {})}
        </div>
        {confirmation}
      </div>
    );
  }

  return confirmation;
}
