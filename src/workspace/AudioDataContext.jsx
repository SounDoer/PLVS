import { createPanelFrames } from "../lib/panelFrames.js";
import { PanelFramesContext } from "../hooks/usePanelFrames.js";
import { createContext, use, useContext, useState, useSyncExternalStore } from "react";

/**
 * Provides panel data by update domain, eliminating prop-drilling through
 * Dock / Region / Slot layers while keeping each panel's dependencies explicit.
 */
// The four shapes below are what App builds. The providers take a partial one because the Dock, the
// sharesets preview and the tests each mount only the panels they need and supply only what those
// read; a consumer is typed as if it had the whole thing, which is how every panel is written.

/**
 * What changes every audio frame: the live readings and the facts needed to label them.
 *
 * @typedef {{
 *   displayAudio: any,
 *   snapshotPlaybackMax?: (mode: string) => any,
 *   peakRuntime?: ReturnType<typeof import("../lib/peakRuntime.js").createPeakRuntime>,
 *   livePanelPeaks?: ReturnType<typeof import("../lib/livePanelPeaks.js").createLivePanelPeaks> | null,
 *   liveSpectrumHolds?: ReturnType<typeof import("../lib/liveSpectrumHolds.js").createLiveSpectrumHolds> | null,
 *   peakFrozen?: boolean,
 *   measurementResetEpoch?: number,
 *   hasTpMaxValue: boolean,
 *   onResetTpMax: (...args: any[]) => any,
 *   onResetSamplePeakMax: (...args: any[]) => any,
 *   correlation: any,
 *   vectorscopePairX: number,
 *   vectorscopePairY: number,
 *   channelCount: any,
 *   peakLabelContext: any,
 *   resolvedThemeId: string,
 *   spectrumChannelOptions: any,
 * }} FrameData
 */

/**
 * The retained history and the shared time viewport over it, with the gesture handlers that
 * move that viewport.
 *
 * @typedef {{
 *   selectedOffset: any,
 *   selectedMediaTimestampMs?: number | null,
 *   fileCursor?: { index: number, delta: number },
 *   visualTimestampMs?: number | null,
 *   setSelectedOffset: any,
 *   selectSnapshot: any,
 *   sourceMode: any,
 *   fileDisplayIntake?: import("../lib/FrameIntake.js").FrameIntake | null,
 *   panelNotice?: string,
 *   readOnly?: boolean,
 *   historyOff?: boolean,
 *   rollingLive?: boolean,
 *   historyMaxWindowSec: any,
 *   historyWindowSec: number,
 *   historyOffsetSec: number,
 *   setHistoryWindowSec: (...args: any[]) => any,
 *   setHistoryOffsetSec: (...args: any[]) => any,
 *   running: any,
 *   referenceLufs: number,
 *   momentaryRules: any,
 *   shortTermRules: any,
 *   hasHistoryData: boolean,
 *   historyChartInteractive: any,
 *   captureCurrentSnapshot: (...args: any[]) => any,
 *   frequencyMarkerIndex: any,
 *   totalSamples: any,
 *   histSourceList: any,
 *   loudnessDisplayIndex: any,
 *   waveformHistoryIndex: any,
 *   getWaveformView?: (panelId: string) => any,
 *   waveformBlocks?: import("../lib/WaveformBlockHistory.js").WaveformBlockHistory | null,
 *   livePeakFrames?: import("../lib/RingBuffer.js").RingBuffer | null,
 *   visualWaveformHist: any,
 *   snapshotSpectrumByKey: any,
 *   resolveSpectrumSnapshotForKey: (...args: any[]) => any,
 *   resolveVectorscopeSnapshotForKey: (...args: any[]) => any,
 *   resolveStereoMapSnapshotForKey: (...args: any[]) => any,
 *   getVectorscopeHistoryForKey: (...args: any[]) => any,
 *   getStereoMapHistoryForKey: (...args: any[]) => any,
 *   vectorscopeResetEpoch: number,
 *   stereoMapResetEpoch: number,
 *   getSpectrogramSnapsForKey: any,
 * }} HistoryData
 */

/**
 * Derived readouts that change slower than a frame.
 *
 * @typedef {{
 *   statsMetrics: any,
 *   dialogueActiveNow: any,
 *   dialogueOffHint?: string,
 * }} MetricsData
 */

/**
 * What a panel's header and settings popover need that is not the panel's own.
 *
 * @typedef {{
 *   hidePanelHeaders?: boolean,
 *   hideAxesAndLabels?: boolean,
 *   docked?: boolean,
 *   compactPanels?: boolean,
 *   channelCount: any,
 *   vectorscopePairOptions: { x: number; y: number; label: string; key: string; }[],
 *   stereoMapPairOptions: { x: number; y: number; label: string; key: string; }[],
 *   stereoMapPairDisplayLabel: any,
 *   spectrumChannelOptions: any,
 *   spectrumViewLegend: { token: "primary" | "secondary"; label: string; }[],
 * }} PanelChromeData
 */

/**
 * What `usePanelHistoryData` adds for a panel with a time axis: the viewport resolved to
 * samples, the selection line, the HUD and the gesture handlers.
 *
 * @typedef {{
 *   selectedHistSteps: number,
 *   showSelLine: boolean,
 *   selectionEdge: string,
 *   selLineX: number,
 *   isHistoryHudVisible: boolean,
 *   historyTimeTicks: string[],
 *   historyClock?: (fraction: number) => number,
 *   fileTimeRange: { startSec: number, endSec: number } | null,
 *   holdHistoryHud: (...args: any[]) => any,
 *   showHistoryHud: (...args: any[]) => any,
 *   onHistoryPointerDown: (...args: any[]) => any,
 *   onHistoryPointerMove: (...args: any[]) => any,
 *   onHistoryPointerUp: (...args: any[]) => any,
 *   onHistoryWheel: (...args: any[]) => any,
 *   historyTimeAxisHandlers: any,
 *   historyTimeAxisActive: boolean,
 *   clampedWindowSec: number,
 *   windowSamples: number,
 *   visibleSamples: number,
 *   maxOffsetSamples: number,
 *   effectiveOffsetSamples: number,
 *   effectiveOffsetSec: number,
 * }} PanelHistoryExtras
 */

/**
 * History as a panel reads it: the shared history, plus the panel-level part when the panel has a
 * time axis (or when a provider such as the Dock supplies the same fields itself).
 * @typedef {HistoryData & Partial<PanelHistoryExtras>} PanelHistoryData
 */

const FrameDataContext = createContext(/** @type {FrameData | null} */ (null));
const FileModeContext = createContext(false);
export function useFileMode() {
  return useContext(FileModeContext);
}
const SnapshotModeContext = createContext(false);
const HistoryDataContext = createContext(/** @type {PanelHistoryData | null} */ (null));
export const TimelineHistoryContext = createContext(/** @type {PanelHistoryData | null} */ (null));
const MetricsDataContext = createContext(/** @type {MetricsData | null} */ (null));
// A panel instance may carry a history of its own (a file session); the rest of what it holds is
// typed where the instance value is built.
const PanelInstanceContext = createContext(
  /** @type {{ historyData?: PanelHistoryData, [key: string]: any } | null} */ (null)
);
const PanelChromeContext = createContext(/** @type {PanelChromeData | null} */ (null));

const WindowVisibleContext = createContext(true);

function subscribeVisibility(notify) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

const windowVisible = () => document.visibilityState !== "hidden";

/** @param {{ value: Partial<FrameData>, children?: import("react").ReactNode }} props */
export function FrameDataProvider({ value, children }) {
  const [frames] = useState(createPanelFrames);
  const visible = useSyncExternalStore(subscribeVisibility, windowVisible, () => true);
  return (
    <WindowVisibleContext.Provider value={visible}>
      <PanelFramesContext.Provider value={frames}>
        <FrameDataContext.Provider value={/** @type {FrameData} */ (value)}>
          {children}
        </FrameDataContext.Provider>
      </PanelFramesContext.Provider>
    </WindowVisibleContext.Provider>
  );
}

export function useFrameData() {
  return useContext(FrameDataContext);
}

/** @param {{ value: Partial<PanelHistoryData>, children?: import("react").ReactNode }} props */
export function HistoryDataProvider({ value, children }) {
  return (
    <FileModeContext.Provider value={value?.sourceMode === "file"}>
      <SnapshotModeContext.Provider value={value?.selectedOffset >= 0}>
        <HistoryDataContext.Provider value={/** @type {PanelHistoryData} */ (value)}>
          {children}
        </HistoryDataContext.Provider>
      </SnapshotModeContext.Provider>
    </FileModeContext.Provider>
  );
}

export function useSnapshotMode() {
  return useContext(SnapshotModeContext);
}

// React's use() subscribes only to the selected source. A non-timeline
// scope can stay mounted without subscribing on behalf of its children.
export function useHistoryData(enabled = true) {
  if (!enabled) return null;
  return (
    use(PanelInstanceContext)?.historyData ?? use(TimelineHistoryContext) ?? use(HistoryDataContext)
  );
}

/** @param {{ value: Partial<MetricsData>, children?: import("react").ReactNode }} props */
export function MetricsDataProvider({ value, children }) {
  return (
    <MetricsDataContext.Provider value={/** @type {MetricsData} */ (value)}>
      {children}
    </MetricsDataContext.Provider>
  );
}

export function useMetricsData() {
  return useContext(MetricsDataContext);
}

/** @param {{ value: Partial<PanelChromeData>, children?: import("react").ReactNode }} props */
export function PanelChromeProvider({ value, children }) {
  return (
    <PanelChromeContext.Provider value={/** @type {PanelChromeData} */ (value)}>
      {children}
    </PanelChromeContext.Provider>
  );
}

export function usePanelChromeData() {
  return useContext(PanelChromeContext);
}

export function PanelInstanceProvider({ value, children }) {
  const visible = useContext(WindowVisibleContext);
  return (
    <PanelInstanceContext.Provider value={visible ? value : { ...value, panelVisible: false }}>
      {children}
    </PanelInstanceContext.Provider>
  );
}

export function usePanelInstanceData() {
  return useContext(PanelInstanceContext);
}

/** Shared rendering policy; explicit props remain useful for isolated previews. */
export function usePanelPresentation(showAxes) {
  const chrome = usePanelChromeData();
  const panel = usePanelInstanceData();
  return {
    showAxes: showAxes ?? (!chrome?.hideAxesAndLabels && !panel?.axesCollapsed),
    fitContainer: chrome?.docked === true,
  };
}
