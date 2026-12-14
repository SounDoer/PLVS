import { usePanelHistoryData } from "../hooks/usePanelHistoryData.js";
import { HistoryDataProvider } from "./AudioDataContext.jsx";

// The chart and its Time Range settings share one viewport and gesture lifecycle.
// Pass the existing children through so history ticks reach readers directly
// without rebuilding the surrounding tabs, menus and layout.
export function PanelHistoryScope({ moduleId, axisViewportData, controls, children }) {
  const history = usePanelHistoryData(moduleId, axisViewportData, controls);
  return <HistoryDataProvider value={history}>{children}</HistoryDataProvider>;
}
