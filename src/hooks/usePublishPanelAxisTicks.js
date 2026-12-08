import { useEffect } from "react";
import { publishPanelAxisTicks } from "../lib/panelAxisTicks.js";
import { usePanelInstanceData } from "../workspace/AudioDataContext.jsx";

/**
 * Publishes the axis ticks a workspace panel is showing (`src/lib/panelAxisTicks.js`), so the
 * hardware display can show the same ones. Panels outside the workspace (the Dock) have no panel
 * id and publish nothing.
 * @param {import("../lib/panelAxisTicks.js").PanelAxisTicks | null} ticks null when another rail owns publication
 */
export function usePublishPanelAxisTicks(ticks) {
  const instance = usePanelInstanceData();
  const panelId = instance?.panelId;
  // A panel behind a fullscreen one stays mounted; only the one on screen speaks for its id.
  const visible = instance?.panelVisible !== false;
  const { value, freq } = ticks ?? {};
  const publishes = ticks !== null;
  useEffect(() => {
    if (!panelId || !visible || !publishes) return;
    publishPanelAxisTicks(panelId, { value, freq });
  }, [panelId, visible, publishes, value, freq]);
  // Nothing is forgotten on unmount: leaving fullscreen unmounts one copy of the panel while the
  // other publishes, and an entry for a panel no longer in the layout is never read.
}
