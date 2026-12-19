import { HISTORY_OFF_MESSAGE } from "../lib/panelEmptyMessages.js";
import { useHistoryData } from "../workspace/AudioDataContext.jsx";
import { useTransientStatus } from "./useTransientStatus.js";

// Keep the refusal local to the panel that received the gesture. An existing
// Snapshot can still scrub its original range after Live recording stops.
export function usePanelSnapshotHistory(enabled = true) {
  const history = useHistoryData(enabled);
  const [notice, showNotice] = useTransientStatus(2000);
  if (!history?.historyOff) return history;
  const refuse = () => showNotice(HISTORY_OFF_MESSAGE);
  return {
    ...history,
    panelNotice: notice,
    selectSnapshot: refuse,
    captureCurrentSnapshot: refuse,
  };
}
