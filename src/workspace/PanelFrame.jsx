import { useEffect, useRef, useState } from "react";
import { PANEL_SURFACE_CLASS } from "@/components/ui/surfaceStyles.js";
import { cn } from "@/lib/utils";
import { DELAY_MS } from "../lib/motion.js";
import { usePanelChromeData } from "./AudioDataContext.jsx";

const REVEAL_EDGE_PX = 12;
const TOUCH_PREVIEW_MS = 3000;

// Observe the original panel event so the chart still receives taps and hover probes.
function useHeaderReveal(enabled) {
  const [visible, setVisible] = useState(false);
  const timer = useRef(null);
  function cancelHide() {
    window.clearTimeout(timer.current);
    timer.current = null;
  }
  useEffect(() => {
    if (!enabled) setVisible(false);
    return cancelHide;
  }, [enabled]);

  function hideAfter(delay) {
    cancelHide();
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setVisible(false);
    }, delay);
  }

  function trackPointer(event) {
    const touch = event.pointerType === "touch";
    if (touch && event.type === "pointermove") return;

    // A fast move can jump from the reveal edge to the plot before the
    // floating header receives pointerenter, so it never gets pointerleave.
    if (visible && !touch) {
      if (event.target.closest("[data-panel-header-overlay]")) cancelHide();
      else if (timer.current === null) hideAfter(DELAY_MS);
      return;
    }
    const offset = event.clientY - event.currentTarget.getBoundingClientRect().top;
    if (!visible && (offset < 0 || offset >= REVEAL_EDGE_PX)) return;
    cancelHide();
    setVisible(true);
    if (touch) hideAfter(TOUCH_PREVIEW_MS);
  }

  return {
    visible,
    frame: enabled
      ? {
          onPointerMove: trackPointer,
          onPointerDownCapture: trackPointer,
          onPointerLeave: (event) => {
            if (visible && event.pointerType !== "touch") hideAfter(DELAY_MS);
          },
        }
      : null,
  };
}

export function PanelFrame({
  header,
  children,
  className = "",
  fullscreen = false,
  revealOnDemand = false,
  decoration = null,
  ...props
}) {
  const chrome = usePanelChromeData();
  const hidden = chrome?.hidePanelHeaders ?? chrome?.compactPanels;
  const reveal = useHeaderReveal(hidden && revealOnDemand);
  return (
    <div
      {...props}
      {...reveal.frame}
      className={cn(
        "flex min-h-0 min-w-0 flex-col overflow-hidden",
        fullscreen ? "absolute inset-0 outline-none" : "relative rounded-md",
        PANEL_SURFACE_CLASS,
        className
      )}
    >
      {decoration}
      {!hidden
        ? header
        : revealOnDemand && (
            <div
              data-panel-header-overlay
              data-revealed={reveal.visible}
              className="absolute inset-x-0 top-0 z-30 bg-popover shadow-raised"
            >
              {header}
            </div>
          )}
      {children}
    </div>
  );
}

export function EmptyWorkspace() {
  return (
    <div className="flex flex-1 items-center justify-center text-[length:var(--ui-font-m)] text-muted-foreground">
      No panels
    </div>
  );
}
