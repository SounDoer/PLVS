import { POPOVER_SURFACE_CLASS } from "./surfaceStyles.js";
import * as React from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown, ChevronUp } from "lucide-react";

import { cn } from "@/lib/utils";
import { LAYER_FLOATING } from "./layers.js";

const Select = SelectPrimitive.Root;

const SelectGroup = SelectPrimitive.Group;

const SelectValue = SelectPrimitive.Value;

/**
 * The three shapes a select takes in PLVS. Trigger and menu share the name so a call site picks
 * one and passes it to both.
 *
 * Every variant takes the control height; they differ in edge treatment and, for `field`, text size.
 *
 * - `inline`: Control size. A value inside a popover, dialog or editor row.
 * - `flush`: Control size, no right padding. A Settings row, where the chevron sits on the row's
 *   right edge.
 * - `field`: Metric Annotation size, with a visible border while focused or open. The Theme Editor's denser rows.
 */
const SELECT_TRIGGER_VARIANT_CLASS = {
  inline:
    "h-[var(--ui-height-s)] w-auto shrink-0 rounded-xs border border-transparent bg-transparent px-2 py-0 text-[length:var(--ui-font-m)] shadow-none hover:bg-ui-hover",
  flush:
    "h-[var(--ui-height-s)] w-auto shrink-0 rounded-xs border border-transparent bg-transparent py-0 px-2 text-[length:var(--ui-font-m)] shadow-none hover:bg-ui-hover",
  field:
    "h-[var(--ui-height-s)] w-auto shrink-0 gap-1 rounded-xs border border-input bg-transparent px-2 py-0 text-[length:var(--ui-font-m)] shadow-none hover:bg-ui-hover",
};

const SELECT_CONTENT_VARIANT_CLASS = {
  inline:
    "min-w-[var(--radix-select-trigger-width)] [&_[data-slot=select-item]]:py-1 [&_[data-slot=select-item]]:pr-6 [&_[data-slot=select-item]]:pl-2 [&_[data-slot=select-item]]:text-[length:var(--ui-font-m)]",
  flush:
    "min-w-[var(--radix-select-trigger-width)] [&_[data-slot=select-item]]:py-1 [&_[data-slot=select-item]]:pr-6 [&_[data-slot=select-item]]:pl-2 [&_[data-slot=select-item]]:text-[length:var(--ui-font-m)]",
  field:
    "min-w-[var(--radix-select-trigger-width)] [&_[data-slot=select-item]]:py-1 [&_[data-slot=select-item]]:pr-6 [&_[data-slot=select-item]]:pl-2 [&_[data-slot=select-item]]:text-[length:var(--ui-font-m)]",
};

/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger> & { variant?: "inline" | "flush" | "field" } & React.RefAttributes<React.ElementRef<typeof SelectPrimitive.Trigger>>>} */
const SelectTrigger = React.forwardRef(({ variant, className, children, ...props }, ref) => (
  <SelectPrimitive.Trigger
    ref={ref}
    data-slot="select-trigger"
    data-control-field="true"
    className={cn(
      "border-input bg-background ring-offset-background data-[placeholder]:text-muted-foreground flex h-[var(--ui-height-s)] w-full items-center justify-between gap-1 rounded-xs border px-2 py-0 text-[length:var(--ui-font-m)] leading-normal whitespace-nowrap outline-none disabled:cursor-default disabled:opacity-50 [&>span]:line-clamp-1",
      SELECT_TRIGGER_VARIANT_CLASS[variant],
      className
    )}
    {...props}
  >
    {children}
    <SelectPrimitive.Icon asChild>
      <ChevronDown className="size-[1em] shrink-0 text-muted-foreground" />
    </SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>
));
SelectTrigger.displayName = SelectPrimitive.Trigger.displayName;

/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollUpButton> & React.RefAttributes<React.ElementRef<typeof SelectPrimitive.ScrollUpButton>>>} */
const SelectScrollUpButton = React.forwardRef(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollUpButton
    ref={ref}
    className={cn(
      "flex cursor-default items-center justify-center rounded-xs py-1 text-muted-foreground hover:bg-ui-hover hover:text-foreground",
      className
    )}
    {...props}
  >
    <ChevronUp className="size-[1em]" />
  </SelectPrimitive.ScrollUpButton>
));
SelectScrollUpButton.displayName = SelectPrimitive.ScrollUpButton.displayName;

/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollDownButton> & React.RefAttributes<React.ElementRef<typeof SelectPrimitive.ScrollDownButton>>>} */
const SelectScrollDownButton = React.forwardRef(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollDownButton
    ref={ref}
    className={cn(
      "flex cursor-default items-center justify-center rounded-xs py-1 text-muted-foreground hover:bg-ui-hover hover:text-foreground",
      className
    )}
    {...props}
  >
    <ChevronDown className="size-[1em]" />
  </SelectPrimitive.ScrollDownButton>
));
SelectScrollDownButton.displayName = SelectPrimitive.ScrollDownButton.displayName;

/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<typeof SelectPrimitive.Content> & { variant?: "inline" | "flush" | "field" } & React.RefAttributes<React.ElementRef<typeof SelectPrimitive.Content>>>} */
const SelectContent = React.forwardRef(
  ({ variant, className, children, position = "popper", ...props }, ref) => (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        ref={ref}
        data-slot="select-content"
        collisionPadding={8}
        className={cn(
          POPOVER_SURFACE_CLASS,
          "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 relative max-h-[var(--radix-select-content-available-height)] max-w-[calc(100vw-16px)] min-w-[8rem] overflow-hidden",
          LAYER_FLOATING,
          position === "popper" &&
            "data-[side=bottom]:translate-y-1 data-[side=left]:-translate-x-1 data-[side=right]:translate-x-1 data-[side=top]:-translate-y-1",
          SELECT_CONTENT_VARIANT_CLASS[variant],
          className
        )}
        position={position}
        {...props}
      >
        <SelectScrollUpButton />
        <SelectPrimitive.Viewport
          data-ui-target="scroll:select"
          className={cn(
            "p-1",
            position === "popper" &&
              "h-[var(--radix-select-trigger-height)] w-full min-w-[var(--radix-select-trigger-width)] scroll-my-1"
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
        <SelectScrollDownButton />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
);
SelectContent.displayName = SelectPrimitive.Content.displayName;

/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<typeof SelectPrimitive.Label> & React.RefAttributes<React.ElementRef<typeof SelectPrimitive.Label>>>} */
const SelectLabel = React.forwardRef(({ className, ...props }, ref) => (
  <SelectPrimitive.Label
    ref={ref}
    className={cn(
      "px-2 py-1 text-[length:var(--ui-font-m)] font-semibold text-muted-foreground",
      className
    )}
    {...props}
  />
));
SelectLabel.displayName = SelectPrimitive.Label.displayName;

/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<typeof SelectPrimitive.Item> & React.RefAttributes<React.ElementRef<typeof SelectPrimitive.Item>>>} */
const SelectItem = React.forwardRef(({ className, children, ...props }, ref) => (
  <SelectPrimitive.Item
    ref={ref}
    data-slot="select-item"
    data-select-value={props.value}
    className={cn(
      "hover:bg-ui-hover data-[highlighted]:bg-ui-hover focus:bg-ui-hover relative flex w-full cursor-default select-none items-center rounded-xs min-h-[var(--ui-height-m)] py-1 pr-8 pl-2 text-[length:var(--ui-font-m)] outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
      className
    )}
    {...props}
  >
    <span className="absolute right-2 flex size-3.5 items-center justify-center">
      <SelectPrimitive.ItemIndicator>
        <Check className="size-[1em] text-primary" />
      </SelectPrimitive.ItemIndicator>
    </span>
    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
  </SelectPrimitive.Item>
));
SelectItem.displayName = SelectPrimitive.Item.displayName;

/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<typeof SelectPrimitive.Separator> & React.RefAttributes<React.ElementRef<typeof SelectPrimitive.Separator>>>} */
const SelectSeparator = React.forwardRef(({ className, ...props }, ref) => (
  <SelectPrimitive.Separator
    ref={ref}
    className={cn("bg-muted pointer-events-none -mx-1 my-1 h-px", className)}
    {...props}
  />
));
SelectSeparator.displayName = SelectPrimitive.Separator.displayName;

export {
  Select,
  SelectGroup,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectLabel,
  SelectItem,
  SelectSeparator,
  SelectScrollUpButton,
  SelectScrollDownButton,
};
