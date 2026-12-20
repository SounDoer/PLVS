import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { resolvePanelDisplayName } from "./panelInstances.js";
import { MODULE_REGISTRY } from "./registry.jsx";
import { useWorkspaceStore } from "./WorkspaceContext.jsx";
import { LAYER_FLOATING } from "../components/ui/layers.js";

export const DragContext = createContext(null);

/**
 * Compute drop target from mouse position using elementsFromPoint.
 * Returns { targetPath, zone, tabIndex? } or null.
 */
/**
 * Compute drop target from mouse position using elementsFromPoint.
 * Returns { targetPath, zone, tabIndex? } or null.
 * @param {number} x
 * @param {number} y
 */
function computeDropTarget(x, y) {
  const elements = document.elementsFromPoint?.(x, y) ?? [];

  const leafEl = elements.find((el) => el.hasAttribute("data-leaf"));
  if (leafEl) {
    const targetPath = JSON.parse(/** @type {HTMLElement} */ (leafEl).dataset.leafPath ?? "[]");

    const tabsEl = leafEl.querySelector("[data-leaf-tabs]");
    const bodyEl = leafEl.querySelector("[data-leaf-body]");

    if (tabsEl) {
      const tabsRect = tabsEl.getBoundingClientRect();
      if (y >= tabsRect.top && y <= tabsRect.bottom) {
        const pills = Array.from(tabsEl.querySelectorAll("[data-tab-pill]"));
        let tabIndex = pills.length;
        for (let i = 0; i < pills.length; i++) {
          const rect = pills[i].getBoundingClientRect();
          if (x < rect.left + rect.width / 2) {
            tabIndex = i;
            break;
          }
        }
        return { targetPath, zone: "tabs", tabIndex };
      }
    }

    if (bodyEl) {
      const r = bodyEl.getBoundingClientRect();
      const relX = x - r.left;
      const relY = y - r.top;
      const w = r.width;
      const h = r.height;

      // Edge thresholds: 20% from each side
      const edgeX = w * 0.2;
      const edgeY = h * 0.2;

      if (relX < edgeX) return { targetPath, zone: "left" };
      if (relX > w - edgeX) return { targetPath, zone: "right" };
      if (relY < edgeY) return { targetPath, zone: "above" };
      if (relY > h - edgeY) return { targetPath, zone: "below" };

      // Center region: find closest edge
      const distLeft = relX;
      const distRight = w - relX;
      const distTop = relY;
      const distBottom = h - relY;
      const minDist = Math.min(distLeft, distRight, distTop, distBottom);
      if (minDist === distLeft) return { targetPath, zone: "left" };
      if (minDist === distRight) return { targetPath, zone: "right" };
      if (minDist === distTop) return { targetPath, zone: "above" };
      return { targetPath, zone: "below" };
    }

    return { targetPath, zone: "below" };
  }

  return null;
}

function dragGhostLabel(state, payload) {
  if (!payload) return "";
  if (payload.kind === "create")
    return MODULE_REGISTRY[payload.moduleId]?.title ?? payload.moduleId;
  return resolvePanelDisplayName(state, payload.id);
}

export function DragProvider({ children, onDrop }) {
  const { state, setFullscreen } = useWorkspaceStore();
  const { fullscreenId } = state;
  const [dragState, setDragState] = useState(null); // { payload: { kind: 'move', id } | { kind: 'create', moduleId }, x, y }
  const [hoverDrop, setHoverDrop] = useState(null);

  const startRef = useRef(null);
  const activeRef = useRef(false);
  const hoverDropRef = useRef(null);
  const dragLabel = dragGhostLabel(state, dragState?.payload);

  const beginDrag = useCallback((e, payload) => {
    e.preventDefault();
    startRef.current = { x: e.clientX, y: e.clientY, payload };
    activeRef.current = false;
  }, []);

  const onTabMouseDown = useCallback(
    (e, tabId) => beginDrag(e, { kind: "move", id: tabId }),
    [beginDrag]
  );
  const onCreateMouseDown = useCallback(
    (e, moduleId) => beginDrag(e, { kind: "create", moduleId }),
    [beginDrag]
  );

  useEffect(() => {
    function onMove(e) {
      const start = startRef.current;
      if (!start) return;
      if (!activeRef.current) {
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        if (Math.hypot(dx, dy) < 4) return;
        activeRef.current = true;
        if (fullscreenId && start.payload.kind === "create") {
          // Reveal the split layout before hit-testing the first drag movement.
          flushSync(() => setFullscreen(null));
        }
      }
      const drop = computeDropTarget(e.clientX, e.clientY);
      hoverDropRef.current = drop;
      setHoverDrop(drop);
      setDragState({ payload: start.payload, x: e.clientX, y: e.clientY });
    }

    function clearDrag() {
      startRef.current = null;
      activeRef.current = false;
      hoverDropRef.current = null;
      setDragState(null);
      setHoverDrop(null);
    }

    function onUp() {
      if (activeRef.current && hoverDropRef.current && startRef.current) {
        onDrop(startRef.current.payload, hoverDropRef.current);
      }
      clearDrag();
    }

    function onKey(e) {
      if (!e.defaultPrevented && e.key === "Escape" && activeRef.current) {
        e.preventDefault();
        clearDrag();
      }
    }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", clearDrag);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", clearDrag);
      document.removeEventListener("keydown", onKey);
    };
  }, [fullscreenId, onDrop, setFullscreen]);

  // The shell renders on audio updates. Notify tabs only when drag inputs change.
  const value = useMemo(
    () => ({ dragState, dragLabel, hoverDrop, onTabMouseDown, onCreateMouseDown }),
    [dragState, dragLabel, hoverDrop, onTabMouseDown, onCreateMouseDown]
  );
  return (
    <DragContext.Provider value={value}>
      {children}
      {dragState && !hoverDrop && (
        <div
          data-drag-ghost
          data-drop-valid="false"
          className={`pointer-events-none fixed ${LAYER_FLOATING} whitespace-nowrap text-[length:var(--ui-font-m)] font-normal text-destructive`}
          style={{ left: dragState.x + 14, top: dragState.y - 8 }}
        >
          {dragLabel} · No Drop Target
        </div>
      )}
    </DragContext.Provider>
  );
}

export function useDrag() {
  return useContext(DragContext);
}
