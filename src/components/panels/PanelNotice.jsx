import { memo, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { POPOVER_SURFACE_CLASS } from "../ui/surfaceStyles.js";

// Use the entire panel as the containing block, including any header. Standalone
// charts without a workspace or Dock wrapper keep their own bounds.
export const PanelNotice = memo(function PanelNotice(
  /** @type {{ children?: string }} */ { children }
) {
  const [panel, setPanel] = useState(/** @type {Element | null} */ (null));
  const findPanel = useCallback((node) => {
    if (node) setPanel(node.closest("[data-ui-panel], [data-panel-id]"));
  }, []);
  const notice = children ? (
    <div className="pointer-events-none absolute inset-0 z-[45] grid place-items-center px-1 text-center">
      <span
        role="status"
        className={`${POPOVER_SURFACE_CLASS} min-w-0 max-w-full text-balance [overflow-wrap:anywhere] px-2 py-1 text-[length:var(--ui-font-m)] font-normal leading-normal`}
      >
        {children}
      </span>
    </div>
  ) : null;
  return (
    <>
      <span hidden ref={findPanel} />
      {panel ? createPortal(notice, panel) : notice}
    </>
  );
});
