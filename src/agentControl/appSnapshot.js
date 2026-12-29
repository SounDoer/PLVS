import { randomUuid } from "../lib/randomUuid.js";
import { SPECTRUM_READOUT_PEAK_COUNT, SPECTRUM_READOUT_RESOLUTIONS } from "./spectrumReadout.js";
import { getPanelControls } from "../workspace/panelControlInstances.js";
import { resolvePanelDisplayName } from "../workspace/panelInstances.js";
import { readPublicPanelAnalysis } from "./panelAnalysis.js";
import { readPublicPanelAxes } from "./panelAxes.js";
import { readPublicPanelControls } from "../workspace/panelControlDocument.js";
import { serializeWorkspaceLayout } from "../workspace/workspaceLayout.js";
import { runningAppCommandEntries } from "./commandManifest.js";
import { buildModuleList } from "./moduleControl.js";
import { TOOLBAR_MENUS, UI_SETTINGS_SECTIONS } from "../uiNavigation/uiNavigationModel.js";
import { WINDOW_OFFSET_MAX, WINDOW_SIZE_MAX, WINDOW_SIZE_MIN } from "./windowControl.js";

/**
 * @param {string} featureGate
 */
/**
 * What the app knows about the running analysis that a snapshot reports alongside the workspace.
 * @typedef {{
 *   channelCount: number,
 *   channelTopology?: import("../analysis/effectiveChannels.js").ChannelTopology,
 *   channelLabels: string[],
 *   dialogueDetectionActive: boolean,
 *   spectralWaveformActive: boolean,
 *   timeMaxWindowSec: number,
 *   timeMaxOffsetSec: number,
 *   historyAvailable: boolean,
 *   historyMaxOffsetSec: number,
 * }} AgentControlAnalysisContext
 */

export function remoteDisplaySupported(runtime, usb = false) {
  return (
    (runtime?.platform === "macos" || (!usb && runtime?.platform === "windows")) &&
    globalThis.window?.__PLVS_INITIAL_STATE__?.developmentEventFixtures === true
  );
}

function featureGateAvailable(featureGate, runtime) {
  const visual = runtime?.visual;
  if (featureGate === undefined) return true;
  if (featureGate === "remoteUsb") return remoteDisplaySupported(runtime, true);
  if (featureGate === "remoteDisplay") return remoteDisplaySupported(runtime);
  if (featureGate === "sourceMixes")
    return ["windows", "macos", "linux"].includes(runtime.platform);
  if (featureGate === "tray.inspect") return runtime?.tray?.owner === true;
  if (featureGate === "tray.panel") return runtime?.tray?.owner === true && runtime.tray.panel;
  if (featureGate === "visual") return visual !== undefined;
  if (featureGate === "visual.screenshot") return visual?.screenshot === true;
  if (featureGate === "visual.recording") return visual?.recording === true;
  // On native Wayland there are no global coordinates or observable minimized state.
  if (featureGate === "window.move" || featureGate === "window.minimize")
    return runtime?.windowPositionAvailable !== false;
  return false;
}

/**
 * @param {{
 *   workspace: any,
 *   panelId: string,
 *   hasLoudnessReference?: boolean,
 *   analysisContext?: Partial<AgentControlAnalysisContext>,
 * }} options
 */
export function buildAgentControlPanelSnapshot({
  workspace,
  panelId,
  hasLoudnessReference = false,
  analysisContext = {},
}) {
  const panel = workspace.panelsById[panelId];
  return {
    id: panelId,
    moduleId: panel.moduleId,
    title: resolvePanelDisplayName(workspace, panelId),
    pinned: Boolean(workspace.pinnedPanelsById?.[panelId]),
    controls: readPublicPanelControls(panel.moduleId, getPanelControls(workspace, panelId), {
      hasLoudnessReference,
    }),
    axes: readPublicPanelAxes(workspace, panelId),
    analysis: readPublicPanelAnalysis(workspace, panelId, analysisContext),
  };
}

/**
 * @param {number} revision
 */
export function buildAgentControlCapabilities(runtime, revision) {
  const visual = runtime?.visual;
  const methods = runningAppCommandEntries
    .filter(({ featureGate }) => featureGateAvailable(featureGate, runtime))
    .map(({ wireMethod }) => wireMethod);
  const hasMethod = (method) => methods.includes(method);
  return {
    revision,
    appVersion: String(runtime.appVersion),
    protocolVersion: 1,
    features: {
      ...(hasMethod("panel.describe")
        ? {
            levelMeter: {
              readoutByMode: true,
              release: true,
              maxHold: true,
              axisMarkerByMode: true,
            },
          }
        : {}),
      // Device Control lists and selects running applications beside devices.
      ...(hasMethod("device.list") ? { device: { applications: true } } : {}),
      ...(hasMethod("tray.inspect")
        ? { tray: { inspect: true, panel: hasMethod("tray.open") } }
        : {}),
      ...(runtime.dockCapabilities ? { dock: runtime.dockCapabilities } : {}),
      ...(hasMethod("editorDraft.describe")
        ? {
            editorDraft: {
              kinds: [
                "theme",
                "loudness-profile",
                "feedback",
                "welcome",
                ...(hasMethod("mix.list") ? ["mix"] : []),
              ],
              describe: true,
              inspect: hasMethod("editorDraft.inspect"),
              patch: hasMethod("editorDraft.patch"),
              undo: hasMethod("editorDraft.undo"),
              redo: hasMethod("editorDraft.redo"),
              discard: hasMethod("editorDraft.discard"),
              save: hasMethod("editorDraft.save"),
            },
          }
        : {}),
      ...(hasMethod("ui.inspect")
        ? {
            uiNavigation: {
              inspect: true,
              close: hasMethod("ui.close"),
              decide: hasMethod("ui.decide"),
              ...(featureGateAvailable("sourceMixes", runtime) && hasMethod("ui.decide")
                ? {
                    sourceMixes: { menu: "sources", editorSurface: "sourceMixEditor" },
                  }
                : {}),
              targets: hasMethod("ui.targets"),
              locate: hasMethod("ui.locate"),
              scroll: hasMethod("ui.scroll"),
              reveal: hasMethod("ui.reveal"),
              quickTour: hasMethod("ui.quickTour.start")
                ? { actions: ["start", "next", "back"] }
                : false,
              cancel: hasMethod("ui.cancel"),
              show: {
                settings: hasMethod("ui.show.settings")
                  ? { sections: UI_SETTINGS_SECTIONS }
                  : false,
                panelSettings: hasMethod("ui.show.panelSettings"),
                themeEditor: hasMethod("ui.show.themeEditor")
                  ? {
                      modes: ["create", "edit", "customize", "duplicate"],
                      pages: ["core", "palettes", "advanced"],
                    }
                  : false,
                loudnessProfileEditor: hasMethod("ui.show.loudnessProfileEditor")
                  ? { modes: ["create", "edit"] }
                  : false,
                feedback: hasMethod("ui.show.feedback"),
                toolbarMenu: hasMethod("ui.show.toolbarMenu") ? { menus: TOOLBAR_MENUS } : false,
                dockToolbar: hasMethod("ui.show.dockToolbar"),
                panelHelp: hasMethod("ui.show.panelHelp"),
                panelFullscreen: hasMethod("ui.show.panelFullscreen"),
                addPanel: hasMethod("ui.show.addPanel"),
                sourceGroup: hasMethod("ui.show.sourceGroup")
                  ? {
                      groups: [
                        "channels",
                        "output",
                        "input",
                        "applications",
                        ...(hasMethod("mix.list") ? ["mixes"] : []),
                      ],
                    }
                  : false,
                dropdown: hasMethod("ui.show.dropdown"),
              },
            },
          }
        : {}),
      ...(hasMethod("window.inspect")
        ? {
            window: {
              inspect: true,
              resize: hasMethod("window.resize")
                ? { minimum: WINDOW_SIZE_MIN, maximum: WINDOW_SIZE_MAX, unit: "cssPx" }
                : false,
              move: hasMethod("window.move")
                ? { minimum: 0, maximum: WINDOW_OFFSET_MAX, unit: "cssPx" }
                : false,
              hide: hasMethod("window.hide"),
              show: hasMethod("window.show"),
              locate: hasMethod("window.locate"),
              maximize: hasMethod("window.maximize"),
              unmaximize: hasMethod("window.unmaximize"),
              minimize: hasMethod("window.minimize"),
            },
          }
        : {}),
      ...(hasMethod("workbench.open")
        ? {
            workbench: {
              open: true,
              quit: hasMethod("workbench.quit"),
              quitAll: hasMethod("workbench.quitAll"),
            },
          }
        : {}),
      ...(hasMethod("panel.pin")
        ? { panelHeader: { pin: true, unpin: hasMethod("panel.unpin") } }
        : {}),
      ...(hasMethod("measurement.resetHold")
        ? {
            chartGestures: {
              resetHold: true,
              resetTruePeakMax: hasMethod("measurement.resetTruePeakMax"),
              resetSamplePeakMax: hasMethod("measurement.resetSamplePeakMax"),
              holdSlow: hasMethod("panel.holdSlow") ? { maximumDurationMs: 10000 } : false,
            },
          }
        : {}),
      ...(hasMethod("measurement.inspect") ? { measurementPrecisionLimited: true } : {}),
      ...(hasMethod("measurement.spectrum")
        ? {
            measurementSpectrum: {
              modules: ["spectrum"],
              displaySources: ["live", "snapshot", "file"],
              resolutions: Object.keys(SPECTRUM_READOUT_RESOLUTIONS),
              maximumPeaksPerCurve: SPECTRUM_READOUT_PEAK_COUNT,
            },
          }
        : {}),
      ...(hasMethod("pointer.move")
        ? {
            pointer: {
              move: ["windows", "macos"].includes(runtime.platform)
                ? { maximumDurationMs: 3000, presses: false }
                : false,
            },
          }
        : {}),
      ...(hasMethod("update.inspect")
        ? {
            update: {
              inspect: true,
              check: hasMethod("update.check"),
              install: hasMethod("update.install"),
            },
          }
        : {}),
      ...(visual
        ? {
            visual: {
              screenshot: visual.screenshot === true,
              recording: visual.recording === true,
            },
          }
        : {}),
    },
    runtime: {
      available: runtime.available === true,
      appName: String(runtime.appName),
      appVersion: String(runtime.appVersion),
      identifier: String(runtime.identifier),
      platform: String(runtime.platform),
    },
    methods,
    modules: buildModuleList(),
  };
}

/**
 * @param {{
 *   runtime: import("./useAgentControlBridge.js").AgentControlRuntime,
 *   revision: number,
 *   workspace: import("../workspace/types.js").WorkspaceState,
 *   presets: import("../hooks/usePresets.js").PresetsSummary,
 *   appearance: Record<string, unknown>,
 *   loudnessProfile: Record<string, unknown>,
 *   settings: Record<string, unknown>,
 *   transport: Record<string, unknown>,
 *   device: Record<string, unknown>,
 *   dock: Partial<ReturnType<typeof import("./dockControl.js").buildDockSnapshot>>,
 *   view: Record<string, unknown>,
 *   hasLoudnessReference?: boolean,
 *   analysisContext?: Partial<AgentControlAnalysisContext>,
 * }} options
 */
export function buildAgentControlSnapshot({
  runtime,
  revision,
  workspace,
  presets,
  appearance,
  loudnessProfile,
  settings,
  transport,
  device,
  dock,
  view,
  hasLoudnessReference = false,
  analysisContext = {},
}) {
  const detectedChannelCount =
    Number.isInteger(analysisContext.channelCount) && analysisContext.channelCount > 0
      ? analysisContext.channelCount
      : null;
  return {
    revision,
    app: {
      name: String(runtime.appName),
      version: String(runtime.appVersion),
      identifier: String(runtime.identifier),
      platform: String(runtime.platform),
    },
    protocolVersion: 1,
    runtime: {
      channelTopology: {
        status: detectedChannelCount === null ? "assumed" : "detected",
        channelCount: detectedChannelCount ?? 2,
      },
      dialogueDetection:
        analysisContext.dialogueDetectionActive === true ? "active" : "notRequested",
      spectralWaveform: analysisContext.spectralWaveformActive === true ? "active" : "notRequested",
    },
    workspace: {
      ...(workspace.placementNotice?.moduleId && {
        placement: placementRequest(workspace.placementNotice),
      }),
      layout: serializeWorkspaceLayout(workspace),
      panels: workspace.panelOrder.map((panelId) =>
        buildAgentControlPanelSnapshot({
          workspace,
          panelId,
          hasLoudnessReference,
          analysisContext,
        })
      ),
    },
    preset: {
      activeId: typeof presets?.activeId === "string" ? presets.activeId : null,
      dirty: presets?.dirty === true,
    },
    ...(appearance ? { appearance } : {}),
    ...(loudnessProfile ? { loudnessProfile } : {}),
    ...(settings ? { settings } : {}),
    ...(transport ? { transport } : {}),
    ...(device ? { device } : {}),
    ...(dock ? { dock } : {}),
    ...(view ? { view } : {}),
  };
}

export function readAgentControlRuntime() {
  const injected = globalThis.window?.__PLVS_INITIAL_STATE__?.agentControl;
  if (!injected || injected.available !== true) return { available: false, enabled: false };
  return {
    available: true,
    enabled: injected.enabled === true,
    appName: injected.appName,
    appVersion: injected.appVersion,
    identifier: injected.identifier,
    platform: injected.platform,
    dockCapabilities: injected.dockCapabilities,
    windowPositionAvailable: injected.windowPositionAvailable,
  };
}

const placements = new WeakMap();
export function placementRequest(notice) {
  if (!notice?.moduleId) return null;
  if (!placements.has(notice)) placements.set(notice, randomUuid());
  return { placement: placements.get(notice), moduleId: notice.moduleId, panels: [...notice.ids] };
}
