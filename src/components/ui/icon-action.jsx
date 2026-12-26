import { ICON_ACTION_CLASS } from "./controlStyles.js";
import * as React from "react";

import { useHoverTip } from "@/components/HoverTip";
import { cn } from "@/lib/utils";

/** Square action with optional hover and keyboard disclosure. */
/** @type {React.ForwardRefExoticComponent<React.ComponentPropsWithoutRef<"button"> & { tip?: string, tipSide?: "top" | "bottom" | "left" | "right", tipAlign?: "start" | "center" | "end", showTipOnFocus?: boolean } & React.RefAttributes<HTMLButtonElement>>} */
const IconAction = React.forwardRef(function IconAction(
  {
    className,
    tip,
    tipSide = "top",
    tipAlign,
    showTipOnFocus = true,
    onPointerMove,
    onPointerLeave,
    onFocus,
    onBlur,
    ...props
  },
  ref
) {
  const { anchorRef, hoverProps, showTip, hideTip, tipNode } = useHoverTip({
    tip,
    side: tipSide,
    identity: props["aria-label"],
    align: tipAlign,
  });
  React.useImperativeHandle(ref, () => anchorRef.current, [anchorRef]);

  function withTip(handler, updateTip) {
    if (!tip || !updateTip) return handler;
    return (event) => {
      handler?.(event);
      updateTip(event);
    };
  }

  return (
    <>
      <button
        ref={anchorRef}
        data-icon-action=""
        type="button"
        className={cn(ICON_ACTION_CLASS, className)}
        onPointerMove={withTip(onPointerMove, hoverProps?.onPointerMove)}
        onPointerLeave={withTip(onPointerLeave, hoverProps?.onPointerLeave)}
        onFocus={showTipOnFocus ? withTip(onFocus, showTip) : onFocus}
        onBlur={withTip(onBlur, hideTip)}
        {...props}
      />
      {tipNode}
    </>
  );
});

export { IconAction };
