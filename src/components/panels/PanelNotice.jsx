import { memo, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { POPOVER_SURFACE_CLASS } from "../ui/surfaceStyles.js";

// Use the entire panel as the containing block, including any header. Standalone
// charts without a workspace or Dock wrapper keep their own bounds.
export const PanelNotice = memo(function PanelNotice(
  /** @type {{ children?: string }} */ { children }
) {
  const reduced = useReducedMotion();
  const [panel, setPanel] = useState(/** @type {Element | null} */ (null));
  const findPanel = useCallback((node) => {
    if (node) setPanel(node.closest("[data-ui-panel], [data-panel-id]"));
  }, []);
  const notice = (
    <AnimatePresence>
      {children && (
        <motion.div
          key="notice"
          className="pointer-events-none absolute inset-0 z-[45] grid place-items-center px-1 text-center"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { duration: reduced ? 0 : 0.1 } }}
          exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.15 } }}
        >
          <span
            role="status"
            className={`${POPOVER_SURFACE_CLASS} min-w-0 max-w-full text-balance [overflow-wrap:anywhere] px-2.5 py-1.5 text-[length:var(--ui-fs-control)] font-medium`}
          >
            {children}
          </span>
        </motion.div>
      )}
    </AnimatePresence>
  );
  return (
    <>
      <span hidden ref={findPanel} />
      {panel ? createPortal(notice, panel) : notice}
    </>
  );
});
