import * as React from "react";

import { useHoverTip } from "@/components/HoverTip";
import { cn } from "@/lib/utils";

/**
 * An icon-only action that sits inline in a row or header: muted at rest, Primary Text on hover,
 * with no fill of its own. Padding, visibility and disabled treatment belong to the caller, because
 * they depend on the row the action sits in.
 *
 * Shell-level icon buttons that paint a hover fill use `IconButton` instead.
 */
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
      updateTip();
    };
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={cn("rounded-xs text-muted-foreground hover:text-foreground", className)}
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
