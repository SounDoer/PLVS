import { createContext, useContext, useMemo } from "react";
import { createPanelFrames } from "../lib/panelFrames.js";

export const PanelFramesContext = createContext(
  /** @type {ReturnType<typeof createPanelFrames> | null} */ (null)
);

export function usePanelFrames() {
  const shared = useContext(PanelFramesContext);
  return useMemo(() => shared ?? createPanelFrames(), [shared]);
}
