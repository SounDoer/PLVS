import { DELAY_MS } from "../lib/motion.js";
import { isNavigating } from "../lib/keyboardNavigation.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { LAYER_FLOATING } from "@/components/ui/layers.js";
import { COMPACT_HOVER_PADDING_CLASS } from "@/components/ui/surfaceStyles.js";

const VIEWPORT_MARGIN = 8;
const TIP_GAP = 6;

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 */
function clamp(value, min, max) {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * @param {string} side
 * @param {string} align
 */
function getTipPosition(anchor, tip, side, align) {
  const rect = anchor.getBoundingClientRect();
  const tipWidth = tip?.offsetWidth ?? 0;
  const tipHeight = tip?.offsetHeight ?? 0;
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
  const alignedLeft =
    align === "start"
      ? rect.left
      : align === "end"
        ? rect.right - tipWidth
        : rect.left + rect.width / 2 - tipWidth / 2;
  const alignedTop =
    align === "start"
      ? rect.top
      : align === "end"
        ? rect.bottom - tipHeight
        : rect.top + rect.height / 2 - tipHeight / 2;

  if (side === "right") {
    return {
      left: clamp(
        rect.right + TIP_GAP,
        VIEWPORT_MARGIN,
        viewportWidth - tipWidth - VIEWPORT_MARGIN
      ),
      top: clamp(alignedTop, VIEWPORT_MARGIN, viewportHeight - tipHeight - VIEWPORT_MARGIN),
    };
  }
  if (side === "left") {
    return {
      left: clamp(
        rect.left - tipWidth - TIP_GAP,
        VIEWPORT_MARGIN,
        viewportWidth - tipWidth - VIEWPORT_MARGIN
      ),
      top: clamp(alignedTop, VIEWPORT_MARGIN, viewportHeight - tipHeight - VIEWPORT_MARGIN),
    };
  }
  if (side === "top") {
    return {
      left: clamp(alignedLeft, VIEWPORT_MARGIN, viewportWidth - tipWidth - VIEWPORT_MARGIN),
      top: clamp(
        rect.top - tipHeight - TIP_GAP,
        VIEWPORT_MARGIN,
        viewportHeight - tipHeight - VIEWPORT_MARGIN
      ),
    };
  }
  return {
    left: clamp(alignedLeft, VIEWPORT_MARGIN, viewportWidth - tipWidth - VIEWPORT_MARGIN),
    top: clamp(
      rect.bottom + TIP_GAP,
      VIEWPORT_MARGIN,
      viewportHeight - tipHeight - VIEWPORT_MARGIN
    ),
  };
}

/**
 * Low-level hover-reveal tip: manages the anchor ref, show/hide handlers, and the
 * portal-rendered tip node, without imposing a wrapper element. Use this when the tip's
 * anchor must be an existing element with its own positioning/layout (e.g. an
 * absolutely-positioned marker); otherwise prefer the `HoverTip` wrapper component below.
 *
 * Spread hoverProps for passive hover. Immediate chart and slider feedback uses
 * showTip and hideTip directly so it can follow the gesture.
 *
 * @param {{ tip?: import("react").ReactNode, side?: "bottom" | "top" | "left" | "right", align?: "start" | "center" | "end", tipClassName?: string, immediate?: boolean, identity?: string, clipped?: (anchor: HTMLElement) => boolean }} [opts]
 */
export function useHoverTip({
  tip,
  side = "bottom",
  align = "center",
  tipClassName,
  immediate = false,
  identity,
  clipped,
} = {}) {
  const anchorRef = useRef(null);
  const tipRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState(null);

  const updatePosition = useCallback(() => {
    if (!anchorRef.current) return;
    setPosition(getTipPosition(anchorRef.current, tipRef.current, side, align));
  }, [align, side]);

  const unsubscribe = useRef(null);
  const cancel = useCallback(() => {
    unsubscribe.current?.();
    unsubscribe.current = null;
  }, []);
  const hideTip = useCallback(() => {
    cancel();
    setOpen(false);
  }, [cancel]);
  const showTip = useCallback(
    (event = undefined) => {
      if (event?.type === "focus" && !isNavigating()) return;
      const anchor = anchorRef.current;
      if (!anchor || unsubscribe.current) return;
      let timer;
      const onPress = (event) => {
        if (event.pointerType === "touch") hideTip();
      };
      window.addEventListener("blur", hideTip);
      if (!immediate) window.addEventListener("pointerdown", onPress, true);
      unsubscribe.current = () => {
        window.clearTimeout(timer);
        window.removeEventListener("blur", hideTip);
        if (!immediate) window.removeEventListener("pointerdown", onPress, true);
      };
      const reveal = () => {
        if (anchorRef.current !== anchor || !anchor.isConnected) return cancel();
        // Measure once after dwell, never on every pointer move.
        if (clipped && !clipped(anchor)) return cancel();
        updatePosition();
        setOpen(true);
      };
      if (immediate) reveal();
      else timer = window.setTimeout(reveal, DELAY_MS);
    },
    [updatePosition, immediate, hideTip, cancel, clipped]
  );

  // A tap can synthesize mouse entry and a layout change can place a new
  // control under a stationary pointer. Only actual hover starts dwell.
  const hoverProps =
    tip && !immediate
      ? {
          onPointerMove(event) {
            if (event.pointerType !== "touch" && !event.buttons) showTip();
          },
          onPointerLeave: hideTip,
        }
      : undefined;

  // A focused control can change actions without a leave or blur. Keep live
  // content updates independent of the action or identifier being described.
  useLayoutEffect(() => hideTip, [identity, hideTip]);

  useEffect(() => {
    if (!tip) hideTip();
  }, [tip, hideTip]);

  useEffect(() => {
    if (!open) return undefined;
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);

    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, updatePosition, hideTip]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, tip, updatePosition]);

  const singleRow =
    typeof document !== "undefined" && document.documentElement.dataset.surface === "dock-header";
  const tipNode =
    tip && open && position
      ? createPortal(
          <span
            ref={tipRef}
            role="tooltip"
            className={cn(
              LAYER_FLOATING,
              "fixed opacity-100 pointer-events-none",
              "text-[length:var(--ui-font-m)] text-foreground bg-popover",
              "border border-border rounded-md",
              COMPACT_HOVER_PADDING_CLASS,
              "shadow-raised",
              tipClassName,
              singleRow
                ? "whitespace-nowrap leading-none w-max max-w-[calc(100vw-16px)] overflow-hidden text-ellipsis"
                : "max-h-[calc(100vh-16px)] overflow-hidden w-max max-w-[min(var(--ui-width-s),calc(100vw-16px))] whitespace-pre-wrap [overflow-wrap:anywhere]"
            )}
            style={{
              left: position.left,
              top: singleRow ? "50%" : position.top,
              transform: singleRow ? "translateY(-50%)" : undefined,
            }}
          >
            {tip}
          </span>,
          document.body
        )
      : null;

  return { anchorRef, hoverProps, showTip, hideTip, tipNode };
}

const isClipped = (el) => el.scrollWidth > el.clientWidth + 1;

// Reuse an interactive row's tab stop. Give a standalone clipped label
// its own stop only while it needs a disclosure.
function useIdentifierFocus(anchorRef, clipped, show, hide, identifier) {
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const owner =
      anchor.closest('button, a[href], input, [tabindex="0"], [role=option], [role=menuitem]') ??
      anchor;
    const standalone =
      owner === anchor &&
      !anchor.hasAttribute("tabindex") &&
      !anchor.matches("button, a[href], input");
    const update = () => {
      if (!standalone) return;
      if (clipped(anchor)) anchor.tabIndex = 0;
      else anchor.removeAttribute("tabindex");
    };
    update();
    const observer =
      standalone && typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(anchor);
    owner.addEventListener("focus", show);
    owner.addEventListener("blur", hide);
    return () => {
      observer?.disconnect();
      if (standalone) anchor.removeAttribute("tabindex");
      owner.removeEventListener("focus", show);
      owner.removeEventListener("blur", hide);
    };
  }, [anchorRef, clipped, show, hide, identifier]);
}

/** @param {{tip?: string, side?: "bottom" | "top" | "left" | "right", align?: "start" | "center" | "end", tipClassName?: string, clipped?: (anchor: HTMLElement) => boolean}} opts */
export function useTruncationTip({
  tip,
  side = "top",
  align = "start",
  clipped = isClipped,
  tipClassName,
}) {
  const { anchorRef, hoverProps, showTip, hideTip, tipNode } = useHoverTip({
    tip,
    side,
    align,
    clipped,
    tipClassName,
    identity: tip,
  });
  useIdentifierFocus(anchorRef, clipped, showTip, hideTip, tip);
  return { anchorRef, hoverProps, tipNode };
}

/**
 * Wraps children with a hover-reveal text tip (custom CSS, themed via tokens).
 * The tip is portaled to the document body and fixed-positioned so it does not
 * affect scrollable ancestors or the children's accessible name.
 *
 * @param {{
 *   tip: import("react").ReactNode,
 *   side?: "bottom" | "top" | "left" | "right",
 *   align?: "start" | "center" | "end",
 *   children: import("react").ReactNode,
 *   showOnFocus?: boolean,
 *   className?: string,
 *   tipClassName?: string,
 * }} props
 */
export function HoverTip({
  tip,
  side = "bottom",
  align = "center",
  children,
  showOnFocus = true,
  className,
  tipClassName,
}) {
  const { anchorRef, hoverProps, showTip, hideTip, tipNode } = useHoverTip({
    tip,
    side,
    align,
    tipClassName,
  });

  return (
    <div
      ref={anchorRef}
      className={cn("relative", className)}
      {...hoverProps}
      onFocus={tip && showOnFocus ? showTip : undefined}
      onBlur={tip ? hideTip : undefined}
    >
      {children}
      {tipNode}
    </div>
  );
}
