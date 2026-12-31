import { displayLayout } from "../workspace/displayLayout.js";
import { fileCursor } from "../math/historySelection.js";
import { spatialScopeBandRow } from "../math/spatialScopeScene.js";
import { resolveEffectiveChannelControls } from "../analysis/effectiveChannels.js";
import {
  spectrumRequestKeyFromControls,
  stereoMapRequestKeyFromControls,
  vectorscopeRequestKeyFromControls,
} from "../analysis/analysisRequests.js";
import {
  displayPeakControls,
  spectrumSnapshotOptions,
  vectorscopeSnapshotOptions,
  stereoMapSnapshotOptions,
} from "../lib/displayPeakControls.js";
import { stereoMapRangeForMode } from "../math/stereoMapMath.js";
import { selectPolarWindow } from "../math/vectorscopePolarMath.js";
import { visibleHistory } from "./visibleHistory.js";
import {
  fields,
  spectrumSnapshotKey,
  vectorscopeSnapshotKey,
  stereoMapSnapshotKey,
} from "./wire.js";

const keyFor = {
  spectrum: spectrumRequestKeyFromControls,
  spectrogram: spectrumRequestKeyFromControls,
  vectorscope: vectorscopeRequestKeyFromControls,
  "stereo-map": stereoMapRequestKeyFromControls,
};

// The browser compiles the same colors. It needs a valid local theme name
// and ID, but no identifiers from the host's theme or palette library.
function viewerAppearance({ id, interfaceSize, custom }) {
  if (!custom) return { id, interfaceSize };
  const palettes = Object.fromEntries(
    Object.entries(custom.palettes).map(([key, value]) => [key, { ...value, presetId: null }])
  );
  const shared = { ...custom, id: "custom-shared", name: "Web Display", palettes };
  return { id: shared.id, interfaceSize, custom: shared };
}

// A publisher owns its accepted configuration. Keep the theme store and
// personal capabilities in the host that supplied them.
export function prepareDisplay(
  { workspace, data, interfaceSize, extent },
  prior,
  theme,
  customTheme,
  personal = null
) {
  const id = data.frameData.resolvedThemeId;
  const deps = [
    workspace,
    interfaceSize,
    id,
    theme,
    personal,
    extent,
    data.panelChromeData,
    data.profile,
    data.frameData.peakLabelContext,
  ];
  if (prior && deps.every((x, i) => prior.deps[i] === x)) return prior;
  const state = displayLayout(workspace, extent);
  const next = projectConfig(state, data, { interfaceSize, id, custom: customTheme?.(id) });
  if (personal) return { ...next, config: { ...next.config, remote: personal }, deps };
  return { ...next, deps };
}

export function projectConfig(state, data, appearance) {
  const { panelChromeData, profile, frameData } = data;
  const theme = viewerAppearance(appearance);
  const panels = Object.values(state.panelsById).map(({ id, moduleId }) => {
    const controls = state.panelControlsById[id];
    const key = keyFor[moduleId]?.(
      resolveEffectiveChannelControls(moduleId, controls, frameData).controls
    );
    return { id, moduleId, key, controls };
  });
  return {
    panels,
    config: {
      state,
      appearance: theme,
      profile: fields(profile, "referenceLufs rules"),
      panelChromeData: {
        // Dock can be visible on the host while the browser still shows the workspace.
        ...fields(
          data.workspacePresentation ?? panelChromeData,
          "hidePanelHeaders hideAxesAndLabels"
        ),
        docked: false,
      },
      topology: {
        ...fields(
          frameData,
          "vectorscopePairX vectorscopePairY channelCount spectrumChannelOptions"
        ),
        resolvedThemeId: theme.id,
        peakLabelContext: fields(
          frameData.peakLabelContext,
          "channelLayout resolvedLayout formatId overrideLabels spatialDirectionLabels"
        ),
      },
    },
  };
}

const readings =
  "peakDb rmsDb momentary shortTerm mMax stMax integrated lra precisionLimited truePeakL truePeakR tpMax truePeakMaxByChannel samplePeakMaxByChannel tpL tpR sampleL sampleR samplePeakMaxL samplePeakMaxR samplePeak correlation sideToMidDb dialogueIntegrated dialogueLra dialoguePercent dialogueActiveNow loudnessLayoutKnown frameElapsedMs frameSequence";

// The host resolves every open tab against its own current channel topology.
// Never serialize a FrameIntake, snapshot source, tracker, or arbitrary result map.
export function projectView({ config, panels }, data) {
  const { frameData: f, historyData: h } = data;
  const audio = f.displayAudio ?? {};
  const snapshot = h.selectedOffset >= 0;
  const spatialBands = panels.some(
    (p) => p.moduleId === "spatial-scope" && p.controls.spatialScopeFrequencyBands
  )
    ? spatialScopeBandRow(
        h.visualWaveformHist,
        h.visualTimestampMs ?? h.selectedMediaTimestampMs,
        audio.rmsDb?.length
      )
    : null;
  const meters = {},
    playback = {},
    holds = {},
    peaks = {},
    correlations = {},
    vectors = {};
  const bandCentersByKey = {},
    spectra = {},
    scopes = {},
    maps = {},
    selected = {};
  for (const { id, key, moduleId, controls } of panels) {
    const c = displayPeakControls(controls, h.sourceMode, snapshot);
    if (moduleId === "levelMeter") {
      const mode = c.levelMeterMode;
      playback[mode] = (
        f.snapshotPlaybackMax ?? (!f.peakFrozen ? f.livePanelPeaks?.playbackMax : null)
      )?.(mode);
      if (mode === "peak" && !f.peakFrozen) meters[id] = f.peakRuntime?.sample(id);
    }
    if (!key || moduleId === "spectrogram") continue;
    if (snapshot) {
      if (moduleId === "spectrum") {
        const options = spectrumSnapshotOptions(c.spectrumMaxHold);
        selected[spectrumSnapshotKey(key, options)] = h.resolveSpectrumSnapshotForKey?.(
          key,
          options
        );
      } else if (moduleId === "vectorscope") {
        const options = vectorscopeSnapshotOptions(c);
        selected[vectorscopeSnapshotKey(key, options)] = h.resolveVectorscopeSnapshotForKey?.(
          key,
          options
        );
      } else {
        const mode = c.stereoMapMode;
        const range = stereoMapRangeForMode(mode, c);
        const options = stereoMapSnapshotOptions(c.stereoMapMaxHold);
        selected[stereoMapSnapshotKey(key, mode, range, options)] =
          h.resolveStereoMapSnapshotForKey?.(key, mode, range, options);
      }
      continue;
    }
    const peak = f.livePanelPeaks?.read(id, key);
    if (peak)
      peaks[id] = {
        config: fields(peak.config, "mode choice"),
        peaks: fields(peak.peaks, "values"),
        tracker: fields(peak.tracker, "peaks"),
        held: peak.held,
        envelope: peak.envelope,
        prepared: true,
      };
    if (moduleId === "spectrum") {
      const result = audio.spectrumResultsByKey?.[key];
      spectra[key] = fields(result, "smoothDb smoothDbB");
      bandCentersByKey[key] = result?.bandCentersHz;
      holds[id] = fields(
        f.liveSpectrumHolds?.read(id, key, c.spectrumMaxHold),
        "primary secondary"
      );
    } else if (moduleId === "vectorscope") {
      const result = audio.vectorscopeResultsByKey?.[key];
      // Tabs sharing a pair can use different plots. Only Lissajous draws the SVG path.
      scopes[key] ??= fields(result, "correlation pairX pairY initialMaxHold");
      if (result && c.vectorscopeMode === "lissajous") scopes[key].path = result.path;
      correlations[key] =
        h.fileDisplayIntake?.fileCorrelations?.get(key) ?? f.livePanelPeaks?.correlation?.(key);
      if (c.vectorscopeMode === "polarSample") {
        const rows = selectPolarWindow(
          h.getVectorscopeHistoryForKey?.(key),
          c.vectorscopePolarSamplePersistenceMs
        );
        if (rows.length > (vectors[key]?.length ?? 0)) vectors[key] = rows;
      }
    } else {
      const result = audio.stereoMapResultsByKey?.[key];
      maps[key] = fields(result, "pl pr c");
      bandCentersByKey[key] = result?.bandCentersHz;
    }
  }
  return {
    frame: {
      audio: {
        ...fields(audio, readings),
        spectrumResultsByKey: spectra,
        vectorscopeResultsByKey: scopes,
        stereoMapResultsByKey: maps,
      },
      ...fields(f, "peakFrozen hasTpMaxValue measurementResetEpoch correlation"),
      history: {
        fileHistoryStatus: data.fileHistoryStatus,
        fileCursor:
          h.sourceMode === "file" && snapshot
            ? fileCursor(h.histSourceList, h.selectedMediaTimestampMs)
            : undefined,
        ...fields(
          h,
          "selectedOffset selectedMediaTimestampMs visualTimestampMs sourceMode historyOff historyMaxWindowSec historyWindowSec historyOffsetSec running referenceLufs hasHistoryData totalSamples vectorscopeResetEpoch stereoMapResetEpoch"
        ),
      },
      dialogueOffHint: data.metricsData.dialogueOffHint,
      spatialBands,
      meters,
      playback,
      holds,
      peaks,
      bandCentersByKey,
      correlations,
      vectors,
      selected,
      now: performance.now(),
    },
    history: visibleHistory(config.state, h, panels),
  };
}
