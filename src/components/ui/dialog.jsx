import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Info, TriangleAlert } from "lucide-react";

import { useModalBackdropElement } from "../../hooks/FloatingPanelHostContext.jsx";
import { cn } from "@/lib/utils";
import { LAYER_FLOATING } from "./layers.js";
import { MODAL_SURFACE_CLASS, SCRIM_CLASS } from "./surfaceStyles.js";
import { UiSurfaceScope } from "../../uiNavigation/uiSurfaceScope.jsx";

/** Content of a closing dialog stays mounted while it animates out; see `UiSurfaceScope`. */
function Dialog(props) {
  return (
    <UiSurfaceScope active={props.open !== false}>
      <DialogPrimitive.Root {...props} />
    </UiSurfaceScope>
  );
}

const DIALOG_WIDTH_CLASS = {
  sm: "w-[min(var(--ui-width-s),calc(100vw-16px))]",
  md: "w-[min(var(--ui-width-m),calc(100vw-16px))]",
  lg: "w-[min(var(--ui-width-l),calc(100vw-16px))]",
  custom: "",
};

function useBackdropContainer(getElement) {
  const [container, setContainer] = React.useState(null);
  React.useLayoutEffect(() => {
    setContainer(getElement?.() ?? null);
  }, [getElement]);
  return container;
}

/**
 * The one modal shell: scrim, stacking layer, placement, surface, radius and padding.
 *
 * `size` picks one of three widths; `custom` leaves the width to `className`. `layer` is a constant
 * from `layers.js` and applies to the scrim and the dialog together. `centered={false}` drops the
 * centring so a dragged dialog can place itself through `style`. `overlayProps` reach the scrim,
 * for dialogs that dismiss on a scrim click. `dimmed={false}` keeps modal input/scroll handling
 * without painting a backdrop or consulting a floating host backdrop container.
 */
/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & { size?: "sm" | "md" | "lg" | "custom", layer?: string, centered?: boolean, dimmed?: boolean, overlayProps?: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay> & { [key: `data-${string}`]: string } } & React.RefAttributes<React.ElementRef<typeof DialogPrimitive.Content>>>} */
const DialogContent = React.forwardRef(function DialogContent(
  {
    size = "md",
    layer = LAYER_FLOATING,
    centered = true,
    dimmed = true,
    overlayProps,
    className,
    children,
    ...props
  },
  ref
) {
  const backdropElement = useModalBackdropElement();
  const scopedBackdrop = dimmed ? backdropElement : null;
  const backdropContainer = useBackdropContainer(scopedBackdrop);
  const overlay = (
    <DialogPrimitive.Overlay
      {...overlayProps}
      data-modal-backdrop-scope={!dimmed ? "none" : scopedBackdrop ? "panel" : "viewport"}
      className={cn(
        dimmed ? SCRIM_CLASS : "fixed inset-0",
        layer,
        overlayProps?.className,
        scopedBackdrop && "absolute"
      )}
    />
  );
  return (
    <>
      {(!scopedBackdrop || backdropContainer) && (
        <DialogPrimitive.Portal container={backdropContainer ?? undefined}>
          {overlay}
        </DialogPrimitive.Portal>
      )}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          ref={ref}
          className={cn(
            "fixed flex max-h-[min(var(--ui-height-cap),calc(100dvh-16px))] flex-col overflow-y-auto rounded-md px-3 py-2 text-[length:var(--ui-font-m)]",
            centered && "left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2",
            DIALOG_WIDTH_CLASS[size],
            MODAL_SURFACE_CLASS,
            layer,
            className
          )}
          {...props}
        >
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </>
  );
});

/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title> & React.RefAttributes<React.ElementRef<typeof DialogPrimitive.Title>>>} */
const DialogTitle = React.forwardRef(function DialogTitle({ className, ...props }, ref) {
  return (
    <DialogPrimitive.Title
      ref={ref}
      className={cn(
        "flex min-h-[var(--ui-height-s)] shrink-0 items-center text-[length:var(--ui-font-m)] font-semibold text-foreground",
        className
      )}
      {...props}
    />
  );
});

/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description> & React.RefAttributes<React.ElementRef<typeof DialogPrimitive.Description>>>} */
const DialogDescription = React.forwardRef(function DialogDescription(
  { className, ...props },
  ref
) {
  return (
    <DialogPrimitive.Description
      ref={ref}
      className={cn(
        "mt-1 text-pretty text-[length:var(--ui-font-m)] text-[color:var(--ui-text-annotation)] [overflow-wrap:anywhere]",
        className
      )}
      {...props}
    />
  );
});

/** @param {React.ComponentPropsWithoutRef<"div">} props */
function DialogHeader({ className, ...props }) {
  return <div className={cn("shrink-0", className)} {...props} />;
}

/** Leave a readable row in tiny windows, where the shell can scroll as a fallback. */
/** @param {React.ComponentPropsWithoutRef<"div">} props */
function DialogBody({ className, ...props }) {
  return (
    <div
      className={cn(
        "mt-3 min-h-[var(--ui-height-m)] overflow-y-auto [overflow-wrap:anywhere]",
        className
      )}
      {...props}
    />
  );
}

/** @param {React.ComponentPropsWithoutRef<"p"> & {warning?:boolean}} props */
function DialogNotice({ warning = false, className, children, ...props }) {
  const Icon = warning ? TriangleAlert : Info;
  return (
    <p
      className={cn(
        "mt-2 flex shrink-0 items-start gap-2 text-pretty [overflow-wrap:anywhere]",
        !warning && "text-[color:var(--ui-text-annotation)]",
        className
      )}
      {...props}
    >
      <Icon
        aria-hidden
        className={cn("mt-[0.25em] size-[1em] shrink-0", warning && "text-destructive")}
      />
      <span>{children}</span>
    </p>
  );
}

/** The action row. `divided` adds the rule that separates it from a scrolling body. */
/** @param {React.ComponentPropsWithoutRef<"div"> & { divided?: boolean }} props */
function DialogFooter({ divided = false, className, ...props }) {
  return (
    <div
      className={cn(
        "mt-3 flex shrink-0 flex-wrap items-center justify-end gap-2",
        divided && "border-t border-border pt-2",
        className
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogBody,
  DialogNotice,
  DialogDescription,
  DialogFooter,
  DialogTitle,
};
