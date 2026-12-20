import { SHORT_MS, INSTANT_MS } from "../../lib/motion.js";
import { useEffect } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { X } from "lucide-react";
import { Sheet, SheetClose, SheetContent, SheetTitle } from "../ui/sheet";
import { IconAction } from "../ui/icon-action";

const HEADER_CLASS = "flex shrink-0 items-center justify-between border-b border-border px-3 py-2";
const SCROLL_CLASS = "min-h-0 flex-1 overflow-y-auto px-3 py-2";

/** Keeps the existing normal-window Sheet framing and exit animation. */
export function SettingsSheetFrame({
  open,
  bodyVisible,
  onOpenChange,
  onExitComplete,
  confirmation,
  children,
}) {
  const reduceMotion = useReducedMotion();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        hideClose
        aria-describedby={undefined}
        className="settings-sheet gap-0 overflow-hidden border-border bg-card p-0"
      >
        <div data-settings-header className={HEADER_CLASS}>
          <SheetTitle className="text-[length:var(--ui-font-m)]">Settings</SheetTitle>
          <SheetClose asChild>
            <IconAction
              aria-label="Close settings"
              tip="Close Settings"
              showTipOnFocus={false}
              className="p-1"
            >
              <X className="size-[length:var(--ui-icon)]" />
            </IconAction>
          </SheetClose>
        </div>
        <AnimatePresence onExitComplete={onExitComplete}>
          {bodyVisible ? (
            <motion.div
              key="settings-inner"
              data-settings-scroll
              data-ui-target="scroll:settings"
              className={SCROLL_CLASS}
              initial={reduceMotion ? false : { x: 18 }}
              animate={{ x: 0 }}
              exit={{ x: reduceMotion ? 0 : 18 }}
              transition={{
                duration: (reduceMotion ? INSTANT_MS : SHORT_MS) / 1000,
                ease: "easeOut",
              }}
            >
              {children}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </SheetContent>
      {confirmation}
    </Sheet>
  );
}

/** A stable viewport for the same content in a native Settings window. Blur is not dismissal. */
export function SettingsWindowFrame({
  open,
  bodyVisible,
  onOpenChange,
  onExitComplete,
  confirmation,
  children,
}) {
  useEffect(() => {
    if (open && !bodyVisible) onExitComplete();
  }, [bodyVisible, onExitComplete, open]);
  if (!open) return null;
  return (
    <>
      <section
        role="dialog"
        aria-label="Settings"
        className="flex h-screen min-h-0 flex-col overflow-hidden bg-card text-foreground [container-type:inline-size]"
      >
        <header data-settings-header className={HEADER_CLASS}>
          <h1 className="text-[length:var(--ui-font-m)]">Settings</h1>
          <IconAction
            aria-label="Close settings"
            tip="Close Settings"
            showTipOnFocus={false}
            className="p-1"
            onClick={() => onOpenChange(false)}
          >
            <X className="size-[length:var(--ui-icon)]" />
          </IconAction>
        </header>
        {bodyVisible ? (
          <div data-settings-scroll data-ui-target="scroll:settings" className={SCROLL_CLASS}>
            {children}
          </div>
        ) : null}
      </section>
      {confirmation}
    </>
  );
}
