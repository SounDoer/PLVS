import * as React from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";

import { cn } from "@/lib/utils";
import { POPOVER_SURFACE_CLASS } from "./surfaceStyles.js";
import { LAYER_FLOATING } from "./layers.js";
import { UiSurfaceScope } from "../../uiNavigation/uiSurfaceScope.jsx";
import { navigationSurfacesHeld } from "../../uiNavigation/navigationHold.js";

/** @param {{ open?: boolean, defaultOpen?: boolean, onOpenChange?: (...args: any[]) => any, [key: string]: any }} props */
function Popover({ open: controlledOpen, defaultOpen = false, onOpenChange, ...props }) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;

  const setOpen = React.useCallback(
    (nextOpen) => {
      if (controlledOpen === undefined) setUncontrolledOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [controlledOpen, onOpenChange]
  );

  React.useEffect(() => {
    if (!open) return undefined;

    // A popover Agent Control opened stays while the agent's own app takes focus back.
    const closeOnWindowBlur = () => {
      if (!navigationSurfacesHeld()) setOpen(false);
    };
    window.addEventListener("blur", closeOnWindowBlur);
    return () => window.removeEventListener("blur", closeOnWindowBlur);
  }, [open, setOpen]);

  return (
    <UiSurfaceScope active={open}>
      <PopoverPrimitive.Root data-slot="popover" open={open} onOpenChange={setOpen} {...props} />
    </UiSurfaceScope>
  );
}

function PopoverTrigger(props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverAnchor(props) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content> & React.RefAttributes<React.ElementRef<typeof PopoverPrimitive.Content>>>} */
const PopoverContent = React.forwardRef(
  (
    {
      className,
      align = "center",
      sideOffset = 4,
      collisionPadding = 8,
      // Keep focus on the trigger when the panel opens, so the first option
      // isn't highlighted as if it were pre-selected. Panels that genuinely
      // want to focus something can still pass their own onOpenAutoFocus.
      onOpenAutoFocus = (event) => event.preventDefault(),
      onEscapeKeyDown = (event) => {
        // Let fields cancel their draft before Escape dismisses the surrounding editor.
        if (event.target.closest?.(".plvs-input")) event.preventDefault();
      },
      ...props
    },
    ref
  ) => (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        ref={ref}
        data-slot="popover-content"
        data-visual-capture-transition=""
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        onOpenAutoFocus={onOpenAutoFocus}
        onEscapeKeyDown={onEscapeKeyDown}
        className={cn(
          // `pointer-events-auto` keeps the panel clickable inside a modal
          // Sheet: the Dialog sets `pointer-events: none` on <body>, and its
          // dismissable-layer copy is a different module instance than the one
          // Popover uses, so Radix never re-enables events on this layer.
          LAYER_FLOATING,
          "pointer-events-auto max-h-[var(--radix-popover-content-available-height)] overflow-y-auto w-[var(--ui-width-s)] max-w-[calc(100vw-1rem)] origin-[var(--radix-popover-content-transform-origin)] p-2",
          POPOVER_SURFACE_CLASS,
          "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2",
          className
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
);
PopoverContent.displayName = PopoverPrimitive.Content.displayName;

export { Popover, PopoverTrigger, PopoverAnchor, PopoverContent };
