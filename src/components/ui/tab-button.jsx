import * as React from "react";

import { cn } from "@/lib/utils";

/** Panel tabs inherit their selection color from the header. Other strips use an underline. The strip itself carries `role="tablist"`. */
/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<"button"> & { selected?: boolean, variant?: "panel" | "underline" } & React.RefAttributes<HTMLButtonElement>>} */
const TabButton = React.forwardRef(function TabButton(
  { selected = false, variant = "underline", className, ...props },
  ref
) {
  return (
    <button
      ref={ref}
      type="button"
      role="tab"
      aria-selected={selected}
      className={
        variant === "panel"
          ? cn("flex min-w-0 items-center cursor-pointer", className)
          : cn(
              "border-b-2 px-3 py-1 text-[length:var(--ui-font-m)]",
              selected
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
              className
            )
      }
      {...props}
    />
  );
});

export { TabButton };
