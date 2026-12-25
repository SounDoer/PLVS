// Keep the configured modes intact for settings, persistence and background Live subscriptions.
export function displayPeakControls(controls, sourceMode, isSnapshot) {
  if (!isSnapshot && sourceMode !== "file") return controls;
  const visible = (mode) => (mode === "decay" ? "off" : mode);
  return {
    ...controls,
    spectrumMaxHold: visible(controls.spectrumMaxHold),
    stereoMapMaxHold: visible(controls.stereoMapMaxHold),
    vectorscopePolarLevelMaxHold: visible(controls.vectorscopePolarLevelMaxHold),
  };
}

// Panels and remote projections must request the same retained snapshot.
export function spectrumSnapshotOptions(maxHold) {
  return { withMaxHold: maxHold === "hold" };
}

export function vectorscopeSnapshotOptions(controls) {
  const withPolarLevel = controls.vectorscopeMode === "polarLevel";
  return {
    withPolarLevel,
    withMaxHold: withPolarLevel && controls.vectorscopePolarLevelMaxHold === "hold",
  };
}

export function stereoMapSnapshotOptions(maxHold) {
  return { withHold: maxHold !== "off" };
}

// A registered reader can be between revisions. Only standalone panels
// without an owner may accumulate their own peaks during that interval.
const waitingPeaks = Object.freeze({ config: {}, tracker: null, envelope: null, held: null });
const waitingHold = Object.freeze({ primary: null, secondary: null, clear() {} });

export function readPanelPeaks(owner, panelId, key) {
  return owner && panelId ? (owner.read(panelId, key) ?? waitingPeaks) : null;
}

export function readSpectrumHold(owner, panelId, key, mode) {
  return owner && panelId && mode !== "off"
    ? (owner.read(panelId, key, mode) ?? waitingHold)
    : null;
}
