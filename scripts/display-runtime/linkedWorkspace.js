export const ids = ["a", "b"];
const controls = {
  spectrumView: "lr",
  spectrumMaxHold: "hold",
  spectrumTiltDbPerOctave: 0,
  spectrumYMinDb: -84,
  spectrumYMaxDb: 0,
};
export const workspace = {
  tree: { type: "leaf", tabs: ids, activeTab: "a" },
  panelOrder: ids,
  panelsById: Object.fromEntries(ids.map((id) => [id, { id, moduleId: "spectrum" }])),
  panelControlsById: Object.fromEntries(ids.map((id) => [id, controls])),
};
