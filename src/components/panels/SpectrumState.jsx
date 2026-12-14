import { createContext, useContext, useLayoutEffect, useMemo, useState } from "react";
import { accumulateSpectrumMaxHold } from "../../math/spectrumMaxHold.js";
import { createSpectrumPeakTracker } from "../../math/spectrumPeakMarkers.js";

function createSpectrumState() {
  let key;
  let intake;
  let epoch;
  let primary = null;
  let secondary = null;

  function clear() {
    primary = null;
    secondary = null;
  }

  function update(request, file, resetEpoch, enabled, data) {
    if (request !== key || file !== intake || epoch !== resetEpoch || !enabled) clear();
    epoch = resetEpoch;
    key = request;
    intake = file;
    if (enabled && data?.smoothDb?.length) {
      primary = accumulateSpectrumMaxHold(primary, data.smoothDb);
      secondary = data.smoothDbB?.length
        ? accumulateSpectrumMaxHold(secondary, data.smoothDbB)
        : null;
    }
    return { primary, secondary };
  }

  return { update, clear, decay: { current: null }, tracker: createSpectrumPeakTracker() };
}

const SpectrumContext = createContext(null);

export function SpectrumStateProvider({ children }) {
  const [panels] = useState(() => new Map());
  return <SpectrumContext.Provider value={panels}>{children}</SpectrumContext.Provider>;
}

// A split slot stays mounted under its fullscreen overlay. Both retain the
// same measurements, but only one runs the tracker and handles gestures.
export function useSpectrumState(panelId) {
  const panels = useContext(SpectrumContext);
  const local = useMemo(
    () => (!panels || !panelId ? createSpectrumState() : null),
    [panels, panelId]
  );
  const [binding, setBinding] = useState(null);
  useLayoutEffect(() => {
    if (!panels || !panelId) return;
    let entry = panels.get(panelId);
    if (!entry) {
      entry = { state: createSpectrumState(), views: 0, panels, panelId };
      panels.set(panelId, entry);
    }
    entry.views++;
    setBinding(entry);
    return () => {
      if (--entry.views === 0) panels.delete(panelId);
    };
  }, [panels, panelId]);

  return (
    local ?? (binding?.panelId === panelId && binding?.panels === panels ? binding.state : null)
  );
}
