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
    onMouseEnter,
    onMouseLeave,
    onFocus,
    onBlur,
    ...props
  },
  ref
) {
  const { anchorRef, showTip, hideTip, tipNode } = useHoverTip({
    tip,
    side: tipSide,
    align: tipAlign,
  });
  React.useImperativeHandle(ref, () => anchorRef.current, [anchorRef]);

  function withTip(handler, updateTip) {
    if (!tip) return handler;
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
        onMouseEnter={withTip(onMouseEnter, showTip)}
        onMouseLeave={withTip(onMouseLeave, hideTip)}
        onFocus={showTipOnFocus ? withTip(onFocus, showTip) : onFocus}
        onBlur={withTip(onBlur, hideTip)}
        {...props}
      />
      {tipNode}
    </>
  );
});

export { IconAction };
