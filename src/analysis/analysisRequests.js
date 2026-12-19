import {
  normalizePanelControlValue,
  normalizePanelControls,
  SPECTRUM_OCTAVE_SMOOTHING_OPTIONS,
} from "../lib/panelControls.js";
import { readLevelMeterChoices } from "../lib/levelMeterReadouts.js";
import { resolveAxisViewport } from "../workspace/axisViewports.js";
import { getPanelControls } from "../workspace/panelControlInstances.js";
import { resolvePanelModuleId } from "../workspace/panelInstances.js";

const DEFAULT_STEREO_MAP_PAIR = { x: 0, y: 1 };
const DEFAULT_STEREO_MAP_SMOOTHING = "1/12";
const MAX_ANALYSIS_CHANNEL_INDEX = 63;

function spectrumDisplayControlsFromControls(panelControls) {
  const controls = normalizePanelControls(panelControls);
  const speedPercent = Math.round(controls.spectrumSpeedPercent);
  const octaveSmoothing = controls.spectrumOctaveSmoothing;
  // Looked up rather than derived from the id: ids carry a '/', which would break the
  // colon-delimited key grammar. Rust mirrors this via `OctaveSmoothing::key_token`.
  const smoothingToken =
    SPECTRUM_OCTAVE_SMOOTHING_OPTIONS.find((option) => option.id === octaveSmoothing)?.keyToken ??
    "off";
  return { speedPercent, octaveSmoothing, smoothingToken };
}

function collectPanelIdsFromTree(node, panelsById, out = []) {
  if (!node) return out;
  if (node.type === "leaf") {
    for (const id of node.tabs) {
      if (panelsById?.[id]) out.push(id);
    }
    return out;
  }
  for (const child of node.children ?? []) collectPanelIdsFromTree(child, panelsById, out);
  return out;
}

export function spectrumRequestKeyFromControls(panelControls) {
  const controls = normalizePanelControls(panelControls);
  const view = controls.spectrumView ?? "combined";
  const sel = controls.spectrumChannel;
  const display = spectrumDisplayControlsFromControls(controls);
  const suffix = `sp${display.speedPercent}:sm${display.smoothingToken}`;
  if (sel?.type === "single") return `spectrum:single:${sel.ch}:combined:${suffix}`;
  return `spectrum:pair:${sel?.x ?? 0}:${sel?.y ?? 1}:${view}:${suffix}`;
}

export function vectorscopeRequestKeyFromControls(panelControls) {
  const controls = normalizePanelControls(panelControls);
  const pair = controls.vectorscopePair ?? { x: 0, y: 1 };
  return `vectorscope:pair:${pair.x}:${pair.y}`;
}

function stereoMapMeasurementControlsFromControls(panelControls) {
  // Through the row, so a pair stored in the older { first, second } shape is read the same way
  // a stored panel record would read it.
  const rawPair = normalizePanelControlValue("stereoMapPair", panelControls?.stereoMapPair);
  const pairIsValid =
    Number.isInteger(rawPair?.x) &&
    Number.isInteger(rawPair?.y) &&
    rawPair.x >= 0 &&
    rawPair.x <= MAX_ANALYSIS_CHANNEL_INDEX &&
    rawPair.y >= 0 &&
    rawPair.y <= MAX_ANALYSIS_CHANNEL_INDEX &&
    rawPair.x !== rawPair.y;
  const pair = pairIsValid ? rawPair : DEFAULT_STEREO_MAP_PAIR;
  const speedPercent = Math.round(
    normalizePanelControls({
      spectrumSpeedPercent: panelControls?.stereoMapSpeedPercent,
    }).spectrumSpeedPercent
  );
  const octaveSmoothing = SPECTRUM_OCTAVE_SMOOTHING_OPTIONS.some(
    (option) => option.id === panelControls?.stereoMapOctaveSmoothing
  )
    ? panelControls.stereoMapOctaveSmoothing
    : DEFAULT_STEREO_MAP_SMOOTHING;
  const smoothingToken =
    SPECTRUM_OCTAVE_SMOOTHING_OPTIONS.find((option) => option.id === octaveSmoothing)?.keyToken ??
    "12";
  return { pair, speedPercent, octaveSmoothing, smoothingToken };
}

export function stereoMapRequestKeyFromControls(panelControls) {
  const { pair, speedPercent, smoothingToken } =
    stereoMapMeasurementControlsFromControls(panelControls);
  return `stereoMap:pair:${pair.x}:${pair.y}:sp${speedPercent}:sm${smoothingToken}`;
}

/**
 * @param {string} key
 * @param {string} panelId
 */
function pushRequest(map, key, panelId, payload) {
  const existing = map.get(key);
  if (existing) {
    existing.panelIds.push(panelId);
    return;
  }
  map.set(key, { key, panelIds: [panelId], ...payload });
}

/**
 * @param {string} panelId
 */
function dockPanelIdentity(panelId) {
  return `dock:${panelId}`;
}

/**
 * @typedef {object} AdditionalAnalysisPanelInstance
 * @property {string} panelId Dock-local panel id; request/status identity is namespaced as `dock:${panelId}`.
 * @property {string} moduleId Panel module id; only `"stereo-map"` contributes in this task.
 * @property {object} controls Raw module controls; read as Stereo Map controls when applicable.
 */

/**
 * @param {import("../workspace/types.js").WorkspaceState} state
 * @param {{
 *   channelCount?: number,
 *   additionalPanelInstances?: AdditionalAnalysisPanelInstance[],
 * }} [options]
 * `channelCount` is the runtime's effective channel count. Stereo Map requests are omitted only when
 * it is a known positive integer that leaves a selected channel out of range; an absent or
 * unusable value means the runtime has not reported a frame shape yet and the request still goes
 * out, because the file analysis worker snapshots this list once at start and a suppressed request
 * would cost the whole run. Additional instances are the future Dock merge seam; their local panel
 * ids are automatically namespaced and follow input order after Workspace panel order.
 */
export function deriveAnalysisRequests(
  state,
  { channelCount, additionalPanelInstances = [] } = {}
) {
  const panelIdsInTree = collectPanelIdsFromTree(state.tree, state.panelsById);
  const orderedPanelIds = (state.panelOrder ?? []).filter((id) => panelIdsInTree.includes(id));
  const spectrumByKey = new Map();
  const vectorscopeByKey = new Map();
  const stereoMapByKey = new Map();
  let spectralWaveform = false;
  let spatialFrequency = false;

  const addStereoMapRequest = (/** @type {string} */ panelId, controls) => {
    const measurement = stereoMapMeasurementControlsFromControls(controls);
    // Only a channel count we actually know can rule the pair out. An unusable one means "not
    // reported yet" -- see the parameter docs above for why that must not suppress the request.
    const channelCountKnown = Number.isInteger(channelCount) && channelCount > 0;
    const pairUnavailable =
      channelCountKnown &&
      (channelCount < 2 ||
        measurement.pair.x >= channelCount ||
        measurement.pair.y >= channelCount);
    if (pairUnavailable) return;
    const key = stereoMapRequestKeyFromControls(controls);
    pushRequest(stereoMapByKey, key, panelId, {
      // The Rust request type names the pair { first, second }; the stored control is { x, y }.
      pair: { first: measurement.pair.x, second: measurement.pair.y },
      speedPercent: measurement.speedPercent,
      octaveSmoothing: measurement.octaveSmoothing,
    });
  };

  for (const panelId of orderedPanelIds) {
    const moduleId = resolvePanelModuleId(state, panelId);
    // Display toggles must not leave gaps in the shared spectral history.
    if (moduleId === "waveform") {
      spectralWaveform = true;
      continue;
    }
    if (moduleId === "spatial-scope") {
      spatialFrequency = true;
      continue;
    }
    const controls = getPanelControls(state, panelId);
    if (moduleId === "spectrum" || moduleId === "spectrogram") {
      const key = spectrumRequestKeyFromControls(controls);
      const display = spectrumDisplayControlsFromControls(controls);
      pushRequest(spectrumByKey, key, panelId, {
        channel: controls.spectrumChannel,
        view: controls.spectrumChannel?.type === "single" ? "combined" : controls.spectrumView,
        speedPercent: display.speedPercent,
        octaveSmoothing: display.octaveSmoothing,
      });
    } else if (moduleId === "vectorscope") {
      const key = vectorscopeRequestKeyFromControls(controls);
      pushRequest(vectorscopeByKey, key, panelId, {
        pair: controls.vectorscopePair,
      });
    } else if (moduleId === "stereo-map") {
      addStereoMapRequest(
        panelId,
        state.panelControlsById?.[panelId] ?? state.panelControls ?? undefined
      );
    }
  }

  for (const instance of additionalPanelInstances) {
    if (instance?.moduleId !== "stereo-map" || typeof instance.panelId !== "string") continue;
    addStereoMapRequest(dockPanelIdentity(instance.panelId), instance.controls);
  }

  return {
    spectrumRequests: [...spectrumByKey.values()],
    vectorscopeRequests: [...vectorscopeByKey.values()],
    stereoMapRequests: [...stereoMapByKey.values()],
    ...(spatialFrequency ? { spatialFrequency: true } : {}),
    spectralWaveform,
  };
}

export function reconcileFilePanels(intake, state, requests) {
  if (!intake) return;
  // Level Meter playback maxima use the file's cumulative history.
  const { peaks } = livePanelSubscriptions(state, requests);
  intake.livePanelPeaks?.reconcile(peaks.filter((p) => p.kind !== "playback"));
  intake.liveSpectrumHolds?.reconcile(spectrumHoldSubscriptions(state, requests.spectrumRequests));
}

export function livePanelSubscriptions(state, requests) {
  const peaks = [];
  const levels = [];
  for (const panelId of collectPanelIdsFromTree(state.tree, state.panelsById)) {
    if (resolvePanelModuleId(state, panelId) !== "levelMeter") continue;
    const c = getPanelControls(state, panelId);
    if (readLevelMeterChoices(c).readout === "playbackMax")
      peaks.push({ kind: "playback", panelId, key: c.levelMeterMode, mode: c.levelMeterMode });
    if (c.levelMeterMode === "peak")
      levels.push({ panelId, release: c.levelMeterRelease, hold: c.levelMeterMaxHold });
  }
  for (const { key, panelIds } of [
    ...requests.spectrumRequests,
    ...requests.stereoMapRequests,
    ...requests.vectorscopeRequests,
  ]) {
    for (const panelId of panelIds) {
      const moduleId = resolvePanelModuleId(state, panelId);
      if (!moduleId) continue;
      const c = getPanelControls(state, panelId);
      if (moduleId === "spectrum" && c.spectrumPeakMarkers) {
        const range = resolveAxisViewport(state, panelId, "frequency");
        if (!range || !("min" in range) || !("max" in range)) continue;
        const { min, max } = range;
        peaks.push({
          kind: "markers",
          panelId,
          key,
          min,
          max,
          octaveSmoothing: c.spectrumOctaveSmoothing,
          tilt: c.spectrumTiltDbPerOctave,
        });
      } else if (moduleId === "stereo-map" && c.stereoMapMaxHold !== "off") {
        peaks.push({
          kind: "stereo",
          panelId,
          key,
          mode: c.stereoMapMode,
          choice: c.stereoMapMaxHold,
        });
      } else if (moduleId === "vectorscope" && c.vectorscopeMode === "polarLevel") {
        peaks.push({ kind: "polar", panelId, key, choice: c.vectorscopePolarLevelMaxHold });
      }
    }
  }
  return { peaks, levels };
}

// Reuse the effective request keys, including channel fallback. Spectrograms
// and Dock requests can share the computation without owning a Workbench hold.
export function spectrumHoldSubscriptions(state, spectrumRequests) {
  const subscriptions = [];
  for (const { key, panelIds } of spectrumRequests) {
    for (const panelId of panelIds) {
      if (resolvePanelModuleId(state, panelId) !== "spectrum") continue;
      const mode = getPanelControls(state, panelId).spectrumMaxHold;
      if (mode !== "off") subscriptions.push({ panelId, key, mode });
    }
  }
  return subscriptions;
}

/**
 * The analysis keys whose history is worth keeping: one per open panel, with no dock merge and no
 * availability gate.
 *
 * This deliberately does not reuse `deriveAnalysisRequests`. That answers "what should Rust
 * compute right now", which is a different question -- a panel whose channel pair is momentarily
 * unavailable is still open and still wants its history. Deriving retention from the request list
 * would delete it.
 */
export function deriveRetainedAnalysisKeys(state) {
  const panelIdsInTree = collectPanelIdsFromTree(state?.tree, state?.panelsById);
  const orderedPanelIds = (state?.panelOrder ?? []).filter((id) => panelIdsInTree.includes(id));
  const spectrum = new Set();
  const vectorscope = new Set();
  const stereoMap = new Set();
  const stereoMapModesByKey = new Map();

  for (const panelId of orderedPanelIds) {
    const moduleId = resolvePanelModuleId(state, panelId);
    if (moduleId === "spectrum" || moduleId === "spectrogram") {
      spectrum.add(spectrumRequestKeyFromControls(getPanelControls(state, panelId)));
    } else if (moduleId === "vectorscope") {
      vectorscope.add(vectorscopeRequestKeyFromControls(getPanelControls(state, panelId)));
    } else if (moduleId === "stereo-map") {
      const controls = state.panelControlsById?.[panelId] ?? state.panelControls ?? undefined;
      const key = stereoMapRequestKeyFromControls(controls);
      const mode = normalizePanelControls(controls).stereoMapMode;
      stereoMap.add(key);
      const modes = stereoMapModesByKey.get(key) ?? new Set();
      modes.add(mode);
      stereoMapModesByKey.set(key, modes);
    }
  }

  return { spectrum, vectorscope, stereoMap, stereoMapModesByKey };
}

/// Both sets of keys, for a panel whose effective channels differ from its request: the request's
/// history comes back with a source that has those channels, and the fallback's is being recorded.
export function unionRetainedAnalysisKeys(a, b) {
  if (!b) return a;
  const stereoMapModesByKey = new Map(
    [...(a.stereoMapModesByKey ?? [])].map(([key, modes]) => [key, new Set(modes)])
  );
  for (const [key, modes] of b.stereoMapModesByKey ?? []) {
    const merged = stereoMapModesByKey.get(key) ?? new Set();
    for (const mode of modes) merged.add(mode);
    stereoMapModesByKey.set(key, merged);
  }
  return {
    spectrum: new Set([...a.spectrum, ...b.spectrum]),
    vectorscope: new Set([...a.vectorscope, ...b.vectorscope]),
    stereoMap: new Set([...a.stereoMap, ...b.stereoMap]),
    stereoMapModesByKey,
  };
}
