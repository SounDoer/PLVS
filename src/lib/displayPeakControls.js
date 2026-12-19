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
