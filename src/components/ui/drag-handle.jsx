import * as React from "react";
import { GripVertical } from "lucide-react";

import { cn } from "@/lib/utils";
import { IconAction } from "./icon-action";

/** The grip that starts a reorder or placement drag. `dragging` holds its hover colour. */
/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<typeof IconAction> & { dragging?: boolean } & React.RefAttributes<HTMLButtonElement>>} */
const DragHandle = React.forwardRef(function DragHandle(
  { dragging = false, className, tip = "Drag to Reorder", ...props },
  ref
) {
  return (
    <IconAction
      ref={ref}
      tip={dragging ? undefined : tip}
      className={cn(
        "flex size-5 shrink-0 cursor-grab touch-none items-center justify-center active:cursor-grabbing",
        dragging && "text-foreground",
        className
      )}
      {...props}
    >
      <GripVertical className="size-3.5" />
    </IconAction>
  );
});

export { DragHandle };
