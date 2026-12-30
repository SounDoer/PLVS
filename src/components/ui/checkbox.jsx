import { Check, Minus } from "lucide-react";
import { forwardRef } from "react";
import { cn } from "@/lib/utils";

/** @type {import("react").ForwardRefExoticComponent<import("react").ComponentPropsWithoutRef<"input"> & {indeterminate?:boolean} & import("react").RefAttributes<HTMLInputElement>>} */
export const Checkbox = forwardRef(function Checkbox(
  { className, indeterminate = false, ...props },
  ref
) {
  const Mark = indeterminate ? Minus : Check;
  return (
    <span className="relative inline-flex size-[var(--ui-toggle)] shrink-0 has-[:disabled]:opacity-50">
      <input
        {...props}
        ref={(node) => {
          if (node) node.indeterminate = indeterminate;
          if (typeof ref === "function") return ref(node);
          if (ref) ref.current = node;
        }}
        type="checkbox"
        className={cn(
          "peer size-full cursor-pointer appearance-none rounded-xs border border-input bg-transparent checked:border-primary checked:bg-primary indeterminate:border-primary indeterminate:bg-primary disabled:cursor-default",
          className
        )}
      />
      <Mark
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 m-auto size-[length:var(--ui-toggle-thumb)] stroke-[3] text-primary-foreground opacity-0 peer-checked:opacity-100 peer-indeterminate:opacity-100"
      />
    </span>
  );
});
