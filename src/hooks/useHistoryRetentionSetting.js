import { useRef, useState } from "react";
import { settingsStore } from "../persistence/index.js";
import { normalizeHistoryRetentionSec } from "../settings/defaults.js";

export function useHistoryRetentionSetting() {
  const [historyRetentionSec, setHistoryRetentionSecState] = useState(() =>
    normalizeHistoryRetentionSec(settingsStore.read().historyRetentionSec)
  );
  const retentionRef = useRef(historyRetentionSec);

  function setHistoryRetentionSec(value) {
    const next = normalizeHistoryRetentionSec(Number(value));
    if (next === retentionRef.current) return false;
    // Missing means the legacy one-hour default on the next desktop boot.
    settingsStore.patch({ historyRetentionSec: next });
    retentionRef.current = next;
    setHistoryRetentionSecState(next);
    return true;
  }

  return {
    historyRetentionSec,
    getHistoryRetentionSec: () => retentionRef.current,
    setHistoryRetentionSec,
  };
}
