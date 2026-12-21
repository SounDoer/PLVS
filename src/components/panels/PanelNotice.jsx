import { memo, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { HISTORY_OFF_MESSAGE } from "../../lib/panelEmptyMessages.js";

// Use the entire panel as the containing block, including any header. Standalone
// charts without a workspace or Dock wrapper keep their own bounds.
export const PanelNotice = memo(function PanelNotice(
  /** @type {{ children?: string, unavailable?:string }} */ { children, unavailable }
) {
  const [panel, setPanel] = useState(/** @type {Element | null} */ (null));
  const findPanel = useCallback((node) => {
    if (node) setPanel(node.closest("[data-ui-panel], [data-panel-id]"));
  }, []);
  const message = children || unavailable;
  const notice = message ? (
    <div className="pointer-events-none absolute inset-0 z-[45] grid place-items-center px-1 text-center">
      <span
        role="status"
        className={`${message === HISTORY_OFF_MESSAGE ? "bg-[var(--ui-surface-panel)]/90 rounded-sm" : ""} text-[color:var(--ui-text-annotation)] min-w-0 max-w-full text-balance [overflow-wrap:anywhere] px-2 py-1 text-[length:var(--ui-font-m)] font-normal leading-normal`}
      >
        {message}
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
