import { Check } from "lucide-react";
import { forwardRef } from "react";
import { cn } from "@/lib/utils";

/** @type {import("react").ForwardRefExoticComponent<import("react").ComponentPropsWithoutRef<"input"> & import("react").RefAttributes<HTMLInputElement>>} */
export const Checkbox = forwardRef(function Checkbox({ className, ...props }, ref) {
  return (
    <span className="relative inline-flex size-[var(--ui-toggle)] shrink-0 has-[:disabled]:opacity-50">
      <input
        {...props}
        ref={ref}
        type="checkbox"
        className={cn(
          "peer size-full cursor-pointer appearance-none rounded-xs border border-input bg-transparent checked:border-primary checked:bg-primary disabled:cursor-default",
          className
        )}
      />
      <Check
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 m-auto size-[length:var(--ui-toggle-thumb)] stroke-[3] text-primary-foreground opacity-0 peer-checked:opacity-100"
      />
    </span>
  );
});
