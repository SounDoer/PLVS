import { normalizePanelControls } from "../../lib/panelControls.js";

// Readiness is deliberately separate: silence or empty history must not hide the reference.
// Both the help resolver and conditional chart handlers use these predicates.
export function spectrumGestureAvailability(controls, isSnapshot, isFile = false) {
  const normalized = normalizePanelControls(controls);
  return {
    holdSlow: !isSnapshot,
    clearMaxHold: !isSnapshot && !isFile && normalized.spectrumMaxHold === "hold",
  };
}

export function vectorscopeGestureAvailability(controls, isSnapshot, isFile = false) {
  const normalized = normalizePanelControls(controls);
  return {
    holdSlow: !isSnapshot && normalized.vectorscopeMode === "lissajous",
    resetMaxHold:
      !isSnapshot &&
      !isFile &&
      normalized.vectorscopeMode === "polarLevel" &&
      normalized.vectorscopePolarLevelMaxHold !== "off",
  };
}

export function canClearStereoMapHold(mode, isSnapshot, isFile) {
  return !isSnapshot && !isFile && mode !== "off";
}
