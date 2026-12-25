import {
  LevelMeterIcon,
  LoudnessIcon,
  SpatialScopeIcon,
  SpectrogramIcon,
  SpectrumIcon,
  StatsIcon,
  StereoMapIcon,
  VectorscopeIcon,
  WaveformIcon,
} from "../components/icons/panelIcons.jsx";
import { LevelMeterPanel } from "../components/panels/LevelMeterPanel";
import { LoudnessPanel } from "../components/panels/LoudnessPanel";
import { StatsPanel } from "../components/panels/StatsPanel";
import { VectorscopePanel } from "../components/panels/VectorscopePanel";
import { SpectrumPanel } from "../components/panels/SpectrumPanel";
import { SpectrogramPanel } from "../components/panels/SpectrogramPanel";
import { WaveformPanel } from "../components/panels/WaveformPanel";
import { StereoMapPanel } from "../components/panels/StereoMapPanel";
import { SpatialScopePanel } from "../components/panels/SpatialScopePanel.jsx";
import { MODULE_CATALOG } from "./moduleCatalog.js";
import { resolvePanelModuleId } from "./panelInstances.js";

/** @type {Record<import('./types.js').ModuleId, { id: string, title: string, minWidth: number, minHeight: number, Component: React.FC<{compact?: boolean}>, Icon: React.FC }>} */
export const MODULE_REGISTRY = {
  levelMeter: { ...MODULE_CATALOG.levelMeter, Component: LevelMeterPanel, Icon: LevelMeterIcon },
  loudness: { ...MODULE_CATALOG.loudness, Component: LoudnessPanel, Icon: LoudnessIcon },
  stats: { ...MODULE_CATALOG.stats, Component: StatsPanel, Icon: StatsIcon },
  vectorscope: {
    ...MODULE_CATALOG.vectorscope,
    Component: VectorscopePanel,
    Icon: VectorscopeIcon,
  },
  spectrum: { ...MODULE_CATALOG.spectrum, Component: SpectrumPanel, Icon: SpectrumIcon },
  spectrogram: {
    ...MODULE_CATALOG.spectrogram,
    Component: SpectrogramPanel,
    Icon: SpectrogramIcon,
  },
  waveform: { ...MODULE_CATALOG.waveform, Component: WaveformPanel, Icon: WaveformIcon },
  "stereo-map": { ...MODULE_CATALOG["stereo-map"], Component: StereoMapPanel, Icon: StereoMapIcon },
  "spatial-scope": {
    ...MODULE_CATALOG["spatial-scope"],
    Component: SpatialScopePanel,
    Icon: SpatialScopeIcon,
  },
};

/**
 * The one panel lookup that needs the React half of a module. It lives here rather than beside its
 * siblings in `panelInstances.js` so that file stays free of the panel components — an import there
 * is paid by every logic-only module that touches panel state.
 */
/**
 * The one panel lookup that needs the React half of a module. It lives here rather than beside its
 * siblings in `panelInstances.js` so that file stays free of the panel components — an import there
 * is paid by every logic-only module that touches panel state.
 * @param {string} panelId
 */
export function resolvePanelDefinition(state, panelId) {
  const moduleId = resolvePanelModuleId(state, panelId);
  return moduleId ? MODULE_REGISTRY[moduleId] : null;
}
