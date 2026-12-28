/** @import { TreeNode, ModuleId, WorkspaceState } from './types.js' */
import { createPanel } from "./panelInstances.js";
import { normalizePanelControlsById } from "./panelControlInstances.js";
import { normalizeAxisViewportsState } from "./axisViewports.js";
import { DEFAULT_PANEL_CONTROLS } from "../lib/panelControls.js";
import { STATS_CANONICAL_ORDER } from "../lib/statsCatalog.js";

/** @type {ModuleId[]} */
export const ALL_MODULE_IDS = [
  "levelMeter",
  "loudness",
  "stats",
  "vectorscope",
  "spectrum",
  "spectrogram",
  "waveform",
];

// First-run layout includes both spatial views alongside the original seven modules.
/** @type {ModuleId[]} */
const DEFAULT_MODULE_IDS = [...ALL_MODULE_IDS, "stereo-map", "spatial-scope"];

// ---------------------------------------------------------------------------
// Default tree, hand-tuned at 1280x800 logical
// (https://github.com/SounDoer/PLVS/blob/39a710db60eca7d478627d9e24806a45b10c0ba6/docs/history/specs/2026-09-14-first-run-defaults-design.md):
//   H[ V[ leaf(levelMeter) | leaf(spatial-scope) ]
//    | V[ H[ leaf(waveform) | leaf(loudness) ] | leaf(spectrogram) | leaf(spectrum) | leaf(stereo-map) ]
//    | V[ leaf(stats) | leaf(vectorscope) ] ]
// The three columns share the available width in a 19:63:18 ratio.
// ---------------------------------------------------------------------------

/** @type {TreeNode} */
export const DEFAULT_TREE = {
  type: "split",
  direction: "h",
  sizes: [0.19, null, 0.18],
  children: [
    {
      type: "split",
      direction: "v",
      sizes: [null, null],
      children: [
        { type: "leaf", tabs: ["levelMeter"], activeTab: "levelMeter" },
        { type: "leaf", tabs: ["spatial-scope"], activeTab: "spatial-scope" },
      ],
    },
    {
      type: "split",
      direction: "v",
      sizes: [null, null, null, null],
      children: [
        {
          type: "split",
          direction: "h",
          sizes: [null, null],
          children: [
            { type: "leaf", tabs: ["waveform"], activeTab: "waveform" },
            { type: "leaf", tabs: ["loudness"], activeTab: "loudness" },
          ],
        },
        { type: "leaf", tabs: ["spectrogram"], activeTab: "spectrogram" },
        { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
        { type: "leaf", tabs: ["stereo-map"], activeTab: "stereo-map" },
      ],
    },
    {
      type: "split",
      direction: "v",
      sizes: [0.653, null],
      children: [
        { type: "leaf", tabs: ["stats"], activeTab: "stats" },
        { type: "leaf", tabs: ["vectorscope"], activeTab: "vectorscope" },
      ],
    },
  ],
};

/** @type {WorkspaceState["panelsById"]} */
export const DEFAULT_PANELS_BY_ID = Object.fromEntries(
  DEFAULT_MODULE_IDS.map((moduleId) => {
    const panel = createPanel(moduleId, {}, { id: moduleId });
    return [panel.id, panel];
  })
);

export const DEFAULT_PANEL_ORDER = [...DEFAULT_MODULE_IDS];

/// Controls the first-run panels carry on top of the panel defaults. Only these instances get them:
/// DEFAULT_PANEL_CONTROLS is unchanged, so a panel the user adds later starts from the defaults.
const FIRST_RUN_PANEL_CONTROLS = {
  levelMeter: { levelMeterTpMaxMarker: true, levelMeterYMaxDb: 0 },
  loudness: { loudnessYMinDb: -48, loudnessYMaxDb: -6 },
  stats: { statsVisibleIds: [...STATS_CANONICAL_ORDER] },
  vectorscope: { vectorscopeMode: "polarLevel", vectorscopePolarLevelMaxHold: "decay" },
  spectrum: { spectrumView: "ms", spectrumMaxHold: "decay", spectrumYMinDb: -84 },
  "stereo-map": { stereoMapMaxHold: "decay" },
  waveform: { waveformFrequencyColor: true, waveformCentroid: true },
  "spatial-scope": { spatialScopeFrequencyBands: true, spatialScopeEnergyCenters: true },
};

export const DEFAULT_PANEL_CONTROLS_BY_ID = normalizePanelControlsById(
  DEFAULT_PANELS_BY_ID,
  Object.fromEntries(
    DEFAULT_MODULE_IDS.map((id) => [
      id,
      { ...DEFAULT_PANEL_CONTROLS, ...FIRST_RUN_PANEL_CONTROLS[id] },
    ])
  )
);

/** @type {WorkspaceState} */
export const DEFAULT_WORKSPACE_STATE = {
  tree: DEFAULT_TREE,
  panelsById: DEFAULT_PANELS_BY_ID,
  panelOrder: DEFAULT_PANEL_ORDER,
  fullscreenId: null,
  panelControlsById: DEFAULT_PANEL_CONTROLS_BY_ID,
  pinnedPanelsById: {},
  axisViewports: normalizeAxisViewportsState(),
};

const RESET_WORKSPACE_KEYS = [
  "tree",
  "panelsById",
  "panelOrder",
  "fullscreenId",
  "panelControlsById",
  "pinnedPanelsById",
  "axisViewports",
];

/** Whether Reset Layout would change nothing: every field it restores already has its default. */
export function workspaceUsesDefaults(state) {
  return RESET_WORKSPACE_KEYS.every(
    (key) => JSON.stringify(state[key]) === JSON.stringify(DEFAULT_WORKSPACE_STATE[key])
  );
}
