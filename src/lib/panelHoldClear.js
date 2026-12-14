// Mirror panel-local clears to consumers with their own display cadence.
const listeners = new Set();

export function notifyPanelHoldClear(panelId) {
  if (panelId) for (const listener of listeners) listener(panelId);
}

export function subscribePanelHoldClear(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
