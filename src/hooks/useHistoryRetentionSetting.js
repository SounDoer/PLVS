import { useState } from "react";
import { settingsStore } from "../persistence/index.js";
import { normalizeHistoryRetentionSec } from "../settings/defaults.js";

export function useHistoryRetentionSetting() {
  const [historyRetentionSec, setHistoryRetentionSecState] = useState(() =>
    normalizeHistoryRetentionSec(settingsStore.read().historyRetentionSec)
  );

  function setHistoryRetentionSec(value) {
    const next = normalizeHistoryRetentionSec(Number(value));
    if (next === historyRetentionSec) return false;
    // Missing means the legacy one-hour default on the next desktop boot.
    settingsStore.patch({ historyRetentionSec: next });
    setHistoryRetentionSecState(next);
    return true;
  }

  return {
    historyRetentionSec,
    setHistoryRetentionSec,
  };
}
