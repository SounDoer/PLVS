import { usePanelHistoryData } from "../hooks/usePanelHistoryData.js";
import { TimelineHistoryContext } from "./AudioDataContext.jsx";

// The chart and its Time Range settings share one viewport and gesture lifecycle.
// Keep the same provider across tab switches so the header retains focus.
// A null override leaves readers on the shared history.
export function PanelHistoryScope({ moduleId, axisViewportData, controls, children }) {
  const history = usePanelHistoryData(moduleId, axisViewportData, controls);
  return <TimelineHistoryContext value={history}>{children}</TimelineHistoryContext>;
}
