import { useCallback, useMemo } from "react";
import { normalizePanelControls } from "../lib/panelControls.js";
import { resolvePanelAxes, writeLocalRange } from "./axisViewports.js";

import { useWorkspaceStore } from "./WorkspaceContext.jsx";

/**
 * Builds the axis-viewport half of a panel's instance data. Both places that mount a panel — the
 * normal leaf and the fullscreen overlay — call this, so the two cannot drift.
 *
 * The panel receives a range, whether it came from the group, and two setters that already know
 * where to write. It never learns that a shared viewport exists.
 */
export function usePanelAxisViewports(panelId) {
  const { state, setAxisViewport, joinAxisViewport, leaveAxisViewport, setPanelControlsForPanel } =
    useWorkspaceStore();

  const axisViewports = useMemo(() => {
    return resolvePanelAxes(state, panelId);
  }, [panelId, state]);

  const setAxisViewportValue = useCallback(
    (kindId, nextViewport) => {
      if (!panelId) return;
      // While linked the gesture moves the group; while not, it moves this panel's own control.
      // Which one is not the panel's business, which is why it goes through here.
      if (axisViewports?.[kindId]?.linked) {
        setAxisViewport(kindId, nextViewport);
        return;
      }
      const moduleId = state.panelsById?.[panelId]?.moduleId;
      setPanelControlsForPanel(
        panelId,
        normalizePanelControls({
          ...state.panelControlsById?.[panelId],
          ...writeLocalRange(kindId, moduleId, nextViewport),
        })
      );
    },
    [axisViewports, panelId, setAxisViewport, setPanelControlsForPanel, state]
  );

  const setAxisViewportRange = useCallback(
    (kindId, min, max) => setAxisViewportValue(kindId, { min, max }),
    [setAxisViewportValue]
  );

  const setAxisViewportLinked = useCallback(
    (kindId, linked) => {
      if (!panelId) return;
      if (linked) joinAxisViewport(kindId, panelId);
      else leaveAxisViewport(kindId, panelId);
    },
    [joinAxisViewport, leaveAxisViewport, panelId]
  );

  return useMemo(
    () => ({
      axisViewports,
      setAxisViewportValue,
      setAxisViewportRange,
      setAxisViewportLinked,
    }),
    [axisViewports, setAxisViewportLinked, setAxisViewportRange, setAxisViewportValue]
  );
}
