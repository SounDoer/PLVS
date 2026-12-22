import { HISTORY_OFF_MESSAGE } from "../lib/panelEmptyMessages.js";
import { useHistoryData } from "../workspace/AudioDataContext.jsx";
import { useTransientStatus } from "./useTransientStatus.js";

// Keep the refusal local to the panel that received the gesture.
export function usePanelSnapshotHistory(enabled = true) {
  const history = useHistoryData(enabled);
  // Allow 100 ms for entry and 1.5 s to read before PanelNotice fades out.
  const [notice, showNotice] = useTransientStatus(1600);
  if (history?.readOnly || !history?.historyOff) return history;
  const refuse = () => showNotice(HISTORY_OFF_MESSAGE);
  return {
    ...history,
    panelNotice: notice,
    selectSnapshot: refuse,
    captureCurrentSnapshot: refuse,
  };
}
