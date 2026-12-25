import { useCallback, useMemo } from "react";
import { normalizePanelControls } from "../lib/panelControls.js";
import { resolveAxisViewport, writeLocalRange } from "./axisViewports.js";
import { useWorkspaceStore } from "./WorkspaceContext.jsx";
import { usePanelView } from "./PanelBody.jsx";

// The shared view resolves the axes. Only desktop supplies their writers.
export function useDesktopPanel(panelId, hiddenBy = null) {
  const {
    state,
    setAxisViewport,
    joinAxisViewport,
    leaveAxisViewport,
    setPanelControlsForPanel,
    resetPanelControlsForPanel,
  } = useWorkspaceStore();
  const onPanelControlsChange = useCallback(
    (next) => {
      if (panelId) setPanelControlsForPanel(panelId, next);
    },
    [panelId, setPanelControlsForPanel]
  );
  const onReset = useCallback(() => {
    if (panelId) resetPanelControlsForPanel(panelId);
  }, [panelId, resetPanelControlsForPanel]);

  const setAxisViewportValue = useCallback(
    (kindId, nextViewport) => {
      if (!panelId) return;
      // While linked the gesture moves the group; while not, it moves this panel's own control.
      // Which one is not the panel's business, which is why it goes through here.
      if (resolveAxisViewport(state, panelId, kindId)?.linked) {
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
    [panelId, setAxisViewport, setPanelControlsForPanel, state]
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

  const editor = useMemo(
    () => ({
      onPanelControlsChange,
      setAxisViewportValue,
      setAxisViewportRange,
      setAxisViewportLinked,
    }),
    [onPanelControlsChange, setAxisViewportLinked, setAxisViewportRange, setAxisViewportValue]
  );
  const view = usePanelView(state, panelId, hiddenBy, editor);
  return { view, onReset };
}
