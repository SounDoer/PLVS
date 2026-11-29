import { ChartHoverHud } from "./ChartHoverHud.jsx";
import { usePublishPanelAxisTicks } from "../../hooks/usePublishPanelAxisTicks.js";
import { usePanelPresentation } from "../../workspace/AudioDataContext.jsx";
import { SPECTRUM_FILL_TOP, SPECTRUM_FILL_BOTTOM } from "@/lib/chartFill.js";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  useFrameData,
  useHistoryData,
  usePanelInstanceData,
} from "../../workspace/AudioDataContext.jsx";
import { spectrumRequestKeyFromControls } from "../../analysis/analysisRequests.js";
import { buildSpectrumDataSnapshot } from "../../lib/FrameIntake.js";
import { normalizePanelControls } from "../../lib/panelControls.js";
import { accumulateSpectrumMaxHold } from "../../math/spectrumMaxHold.js";
import {
  applySpectrumTilt,
  buildSpectrumContour,
  buildSpectrumSvgFromBandsAndDb,
  findSpectrumPeakCandidates,
  spectrumTiltOffsets,
  trackSpectrumPeaks,
} from "../../math/spectrumMath.js";
import { SnapshotEmptyState, SNAPSHOT_NO_DATA_MESSAGE } from "./SnapshotEmptyState.jsx";
import { AxisRail } from "./AxisRail.jsx";
import { ChartGrid } from "./ChartGrid.jsx";
import { ChartCrosshair } from "./ChartCrosshair.jsx";
import { useAxisViewport } from "../../workspace/axisViewportHooks.js";
import { useChartHover } from "../../hooks/useChartHover";
import { useAxisActivePulse } from "../../hooks/useAxisActivePulse";
import { useAxisInteraction } from "../../hooks/useAxisInteraction";
import { computeSpectrumHoverIndex, formatSpectrumFreq, freqToNote } from "../../math/hoverMath";
import { getPeakMeterChannelLabels } from "../../math/peakMeterChannelLabels.js";
import { spectrumViewLegend } from "../../math/spectrumChannelViewOptions.js";
import { cn } from "@/lib/utils";
import { spectrumGestureAvailability } from "./panelGestureAvailability.js";
import { PANEL_MIN_SPECTRUM, W_SPECTRUM_Y_AXIS } from "@/lib/shellLayout";
import {
  buildAdaptiveDbTicks,
  buildAdaptiveFreqTicks,
  rangedFreqToXFrac,
  spectrumDbToTopFrac,
  spectrumFloorDb,
} from "../../config/scales";
import {
  anchorFromPointer,
  panRange,
  zoomRange,
  FREQUENCY_VIEWPORT,
  WHEEL_PAN_SCALE,
  ZOOM_IN_FACTOR,
  ZOOM_OUT_FACTOR,
} from "../../math/axisInteractionMath.js";
import { beginPanelCpuSample, finishPanelCpuSample } from "../../dev/panelCpuProfiler.js";
import { useEffectiveChannelControls } from "./useEffectiveChannelControls.js";
import { usePanelGestures } from "../../uiNavigation/usePanelGestures.js";
import { usePanelReadout } from "../../uiNavigation/usePanelReadout.js";

// Shared by the axis rails and the plot area, which edit the same two ranges. The y rail resets to
// -96 rather than to absMin -- a default, not a bound, so it stays out of this.
const SPECTRUM_Y_VIEWPORT = { absMin: -120, absMax: 0, minSpan: 12, scale: "linear" };
// Identity is what matters here: useAxisActivePulse rebuilds its callbacks when this changes.
const NO_AXIS_ACTIVE = { x: false, y: false };

const HOLD_SMOOTHING_DELAY_MS = 300;
const HOLD_SMOOTHING_CANCEL_PX = 4;
const HOLD_DISPLAY_SMOOTHING_ALPHA = 0.06;
// A label costs more to win than to keep: without the gap, a peak sitting near the bar blinks.
const PEAK_LABEL_COUNT = 5;
const PEAK_LABEL_ENTER_PROMINENCE_DB = 9;
const PEAK_LABEL_EXIT_PROMINENCE_DB = 5;
// Peaks are found on their own slow average of the curve, not on the curve as drawn. Speed is a
// choice about how the curve should move; a label is something to read, and at a fast Speed the
// peaks genuinely change faster than anyone can follow. Tying the two means buying a readable
// label with a sluggish curve. Same value as the press-and-hold smoothing above, which settles
// the curve about as far as Speed 100 does — the setting where these were already steady.
const PEAK_LABEL_DETECT_SMOOTHING_ALPHA = 0.06;

/**
 * @param {string} path
 */
function buildSpectrumAreaPath(path) {
  if (!path) return "";
  return `${path} L 1000 260 L 0 260 Z`;
}

function spectrumPeakFill(contour, ink) {
  if (!contour?.fillEdge) return null;
  if (contour.hasArea) return { d: buildSpectrumAreaPath(contour.fillEdge) };
  return {
    d: contour.fillEdge,
    fill: "none",
    stroke: ink,
    strokeOpacity: SPECTRUM_FILL_TOP,
    strokeWidth: 1,
    vectorEffect: "non-scaling-stroke",
  };
}

function buildSpectrumPathFromData(centers, dbList, range) {
  return buildSpectrumSvgFromBandsAndDb(centers, dbList ?? [], range);
}

function canSmoothSpectrumResult(result) {
  return Boolean(result?.bandCentersHz?.length && result?.smoothDb?.length);
}

function bandsMatch(a, b) {
  return (
    a?.length === b?.length &&
    (!a?.length || (Object.is(a[0], b[0]) && Object.is(a[a.length - 1], b[b.length - 1])))
  );
}

/**
 * @param {number} alpha
 */
function smoothDbList(previous, next, alpha) {
  if (!previous || previous.length !== next?.length) return next;
  return next.map((value, idx) => previous[idx] + (value - previous[idx]) * alpha);
}

function smoothSpectrumResult(previous, next) {
  if (!previous || !bandsMatch(previous.bandCentersHz, next.bandCentersHz)) return next;
  return {
    ...next,
    smoothDb: smoothDbList(previous.smoothDb, next.smoothDb, HOLD_DISPLAY_SMOOTHING_ALPHA),
    smoothDbB: smoothDbList(previous.smoothDbB, next.smoothDbB, HOLD_DISPLAY_SMOOTHING_ALPHA),
    peakDb: smoothDbList(previous.peakDb, next.peakDb, HOLD_DISPLAY_SMOOTHING_ALPHA),
    peakDbB: smoothDbList(previous.peakDbB, next.peakDbB, HOLD_DISPLAY_SMOOTHING_ALPHA),
  };
}

/** @param {{ showAxes?: boolean, className?: string, compact?: boolean }} [props] */
export function SpectrumPanel({ showAxes: axesOverride, className } = {}) {
  const { showAxes, fitContainer } = usePanelPresentation(axesOverride);
  const { displayAudio, channelCount = 0, peakLabelContext } = useFrameData();
  const {
    selectedOffset,
    resolveSpectrumSnapshotForKey,
    historyChartInteractive,
    totalSamples,
    setSelectedOffset,
    captureCurrentSnapshot,
    fileDisplayIntake = null,
    sourceMode,
  } = useHistoryData();
  const { panelControls, onPanelControlsChange } = usePanelInstanceData();
  const normalizedPanelControls = useMemo(
    () => normalizePanelControls(panelControls),
    [panelControls]
  );
  // What this panel analyses: the requested channels, or the fallback while the source lacks them.
  const effectivePanelControls = useEffectiveChannelControls("spectrum", panelControls);
  const [holdSmoothingActive, setHoldSmoothingActive] = useState(false);
  const spectrumMaxMode = normalizedPanelControls.spectrumMaxMode;
  const maxHoldEnabled = spectrumMaxMode === "hold";
  const spectrumPeakLabels = normalizedPanelControls.spectrumPeakLabels;
  // Two overlaid curves name their channel in the hover readout; colour alone is not a label.
  const effectiveSpectrumChannel = normalizePanelControls(effectivePanelControls).spectrumChannel;
  const spectrumChannelLabels = getPeakMeterChannelLabels(
    channelCount >= 2 ? channelCount : 2,
    peakLabelContext || {}
  );
  const hoverLegend = spectrumViewLegend(
    normalizedPanelControls.spectrumView,
    effectiveSpectrumChannel,
    spectrumChannelLabels
  );
  const gradientId = useId().replaceAll(":", "");
  const fillIds = {
    live: `spectrum-live-${gradientId}`,
    snap: `spectrum-snap-${gradientId}`,
    liveB: `spectrum-live-b-${gradientId}`,
    snapB: `spectrum-snap-b-${gradientId}`,
  };
  const frequencyViewport = useAxisViewport("frequency", {
    minKey: "spectrumXMinFreq",
    maxKey: "spectrumXMaxFreq",
  });
  const xMinFreq = frequencyViewport.min;
  const xMaxFreq = frequencyViewport.max;
  const setFrequencyRange = frequencyViewport.setRange;
  const spectrumRange = useMemo(
    () => ({
      minHz: xMinFreq,
      maxHz: xMaxFreq,
      yMaxDb: normalizedPanelControls.spectrumYMaxDb,
      yMinDb: normalizedPanelControls.spectrumYMinDb,
    }),
    [
      normalizedPanelControls.spectrumYMaxDb,
      normalizedPanelControls.spectrumYMinDb,
      xMaxFreq,
      xMinFreq,
    ]
  );
  const updatePanelControlsRange = useCallback(
    (next) => {
      onPanelControlsChange?.(normalizePanelControls({ ...normalizedPanelControls, ...next }));
    },
    [normalizedPanelControls, onPanelControlsChange]
  );
  const spectrumYAxis = useAxisInteraction({
    axis: "y",
    min: normalizedPanelControls.spectrumYMinDb,
    max: normalizedPanelControls.spectrumYMaxDb,
    ...SPECTRUM_Y_VIEWPORT,
    defaultMin: -96,
    defaultMax: 0,
    onRangeChange: useCallback(
      (newMin, newMax) =>
        updatePanelControlsRange({ spectrumYMinDb: newMin, spectrumYMaxDb: newMax }),
      [updatePanelControlsRange]
    ),
  });
  const spectrumXAxis = useAxisInteraction({
    axis: "x",
    min: xMinFreq,
    max: xMaxFreq,
    ...FREQUENCY_VIEWPORT,
    defaultMin: FREQUENCY_VIEWPORT.absMin,
    defaultMax: FREQUENCY_VIEWPORT.absMax,
    onRangeChange: useCallback(
      (newMin, newMax) => setFrequencyRange(newMin, newMax),
      [setFrequencyRange]
    ),
  });
  // Without rails the chart itself is measured for both axes. A stable ref keeps React from
  // detaching and re-measuring it on every frame.
  const xAxisRef = spectrumXAxis.axisRef;
  const yAxisRef = spectrumYAxis.axisRef;
  const chartAxesRef = useCallback(
    (element) => {
      xAxisRef(element);
      yAxisRef(element);
    },
    [xAxisRef, yAxisRef]
  );
  const spectrumYTicks = buildAdaptiveDbTicks(
    normalizedPanelControls.spectrumYMinDb,
    normalizedPanelControls.spectrumYMaxDb,
    spectrumYAxis.axisPx
  );
  const spectrumFreqTicks = buildAdaptiveFreqTicks(xMinFreq, xMaxFreq, spectrumXAxis.axisPx);
  usePublishPanelAxisTicks({ value: spectrumYTicks, freq: spectrumFreqTicks });
  const spectrumYAxisTicks = useMemo(
    () =>
      spectrumYTicks.map(({ v, lb }) => ({
        key: v,
        label: lb,
        frac: spectrumDbToTopFrac(v, spectrumRange),
      })),
    [spectrumRange, spectrumYTicks]
  );
  const spectrumXAxisTicks = useMemo(
    () =>
      spectrumFreqTicks.map(({ v, lb }) => ({
        key: v,
        label: lb,
        frac: rangedFreqToXFrac(v, spectrumRange.minHz, spectrumRange.maxHz),
      })),
    [spectrumFreqTicks, spectrumRange.maxHz, spectrumRange.minHz]
  );
  const holdDisplaySpectrumResultRef = useRef(null);
  // A new analysis key means a new band grid, and a hold from one grid means nothing on
  // another; the clear key and the switch itself start a new hold the same way.
  const maxHoldIdentityRef = useRef(null);
  const maxHoldFileIntakeRef = useRef(null);
  const maxHoldRef = useRef(null);
  const maxHoldRefB = useRef(null);
  const [maxHoldClearKey, setMaxHoldClearKey] = useState(0);
  const spectrumPeakTrackRef = useRef([]);
  const spectrumPeakDetectDbRef = useRef(null);
  const spectrumKey = spectrumRequestKeyFromControls(effectivePanelControls);
  const isSnapshot = selectedOffset >= 0;
  // In snapshot mode each panel reads history for its own request key; in live mode it reads the
  // request-keyed live result.
  const snapResolved = isSnapshot
    ? resolveSpectrumSnapshotForKey?.(spectrumKey, { withMaxHold: maxHoldEnabled })
    : null;
  const snapshotMissing = snapResolved?.missing === true;
  const rawLiveSpectrumResult = isSnapshot
    ? null
    : displayAudio?.spectrumResultsByKey?.[spectrumKey];
  const liveSpectrumResult = useMemo(() => {
    if (isSnapshot || !canSmoothSpectrumResult(rawLiveSpectrumResult)) {
      holdDisplaySpectrumResultRef.current = null;
      return rawLiveSpectrumResult;
    }
    if (!holdSmoothingActive) {
      holdDisplaySpectrumResultRef.current = rawLiveSpectrumResult;
      return rawLiveSpectrumResult;
    }
    const smoothed = smoothSpectrumResult(
      holdDisplaySpectrumResultRef.current,
      rawLiveSpectrumResult
    );
    holdDisplaySpectrumResultRef.current = smoothed;
    return smoothed;
  }, [holdSmoothingActive, isSnapshot, rawLiveSpectrumResult]);
  // The engine sends untilted rows: the slope tilt is display shaping, so it is applied here and
  // to the snapshot rows below, which is what lets a tilt change reshape stored history instead of
  // starting a new request key and a new slab. See `spectrumTiltOffsets`.
  const tiltDbPerOctave = normalizedPanelControls.spectrumTiltDbPerOctave;
  const livePanelSpectrumData = useMemo(() => {
    if (!liveSpectrumResult) return null;
    const startedAt = beginPanelCpuSample();
    const tilt = spectrumTiltOffsets(liveSpectrumResult.bandCentersHz, tiltDbPerOctave);
    const data = buildSpectrumDataSnapshot({
      spectrumBandCentersHz: liveSpectrumResult.bandCentersHz,
      spectrumSmoothDb: applySpectrumTilt(liveSpectrumResult.smoothDb, tilt),
      spectrumSmoothDbB: applySpectrumTilt(liveSpectrumResult.smoothDbB, tilt),
    });
    finishPanelCpuSample("spectrum", "buildDisplayData", startedAt);
    return data;
  }, [liveSpectrumResult, tiltDbPerOctave]);
  const livePanelSpectrumPeaks = useMemo(() => {
    if (!liveSpectrumResult) return null;
    const tilt = spectrumTiltOffsets(liveSpectrumResult.bandCentersHz, tiltDbPerOctave);
    return {
      peakDb: applySpectrumTilt(liveSpectrumResult.peakDb, tilt),
      peakDbB: applySpectrumTilt(liveSpectrumResult.peakDbB, tilt),
    };
  }, [liveSpectrumResult, tiltDbPerOctave]);
  // History rows are stored untilted, so a snapshot is tilted on the way out the same way a live
  // frame is -- which is exactly what makes the tilt reshape history rather than restart it.
  const snapshotPanelSpectrumData = useMemo(() => {
    const data = snapResolved?.data;
    if (!data) return null;
    const tilt = spectrumTiltOffsets(
      data.bands?.map((band) => band.fCenter),
      tiltDbPerOctave
    );
    if (!tilt) return data;
    return {
      ...data,
      dbList: applySpectrumTilt(data.dbList, tilt),
      dbListB: applySpectrumTilt(data.dbListB, tilt),
    };
  }, [snapResolved, tiltDbPerOctave]);
  let panelSpectrumData;
  let panelSpectrumPeakDb;
  let panelSpectrumPeakDbB;
  if (isSnapshot) {
    panelSpectrumData = snapshotPanelSpectrumData;
    panelSpectrumPeakDb = [];
    panelSpectrumPeakDbB = [];
  } else if (liveSpectrumResult) {
    panelSpectrumPeakDb = livePanelSpectrumPeaks.peakDb;
    panelSpectrumPeakDbB = livePanelSpectrumPeaks.peakDbB;
    panelSpectrumData = livePanelSpectrumData;
  } else {
    // Live but no per-key result yet: pending treatment (empty chart) until this request's first
    // frame arrives. Showing another request's curve here would be wrong for this panel's key.
    panelSpectrumData = null;
    panelSpectrumPeakDb = [];
    panelSpectrumPeakDbB = [];
  }
  // The hold folds the smoothed curve this panel is about to draw, which is also what the visual
  // history stores, so the live hold and the snapshot reconstruction fold the same numbers.
  // Folding during render is safe under a double render: a maximum absorbs the same row twice.
  // Reset during render, not in an effect: an effect runs after this render has already folded a
  // frame in, so on mount it would throw away the first frame and leave the hold trailing by one.
  const maxHoldIdentity = `${spectrumKey}|${maxHoldClearKey}|${maxHoldEnabled}`;
  if (
    maxHoldIdentityRef.current !== maxHoldIdentity ||
    maxHoldFileIntakeRef.current !== fileDisplayIntake
  ) {
    maxHoldIdentityRef.current = maxHoldIdentity;
    maxHoldFileIntakeRef.current = fileDisplayIntake;
    maxHoldRef.current = null;
    maxHoldRefB.current = null;
  }
  if (!maxHoldEnabled || isSnapshot) {
    maxHoldRef.current = null;
    maxHoldRefB.current = null;
  } else if (panelSpectrumData?.dbList?.length) {
    maxHoldRef.current = accumulateSpectrumMaxHold(maxHoldRef.current, panelSpectrumData.dbList);
    maxHoldRefB.current = panelSpectrumData.dbListB?.length
      ? accumulateSpectrumMaxHold(maxHoldRefB.current, panelSpectrumData.dbListB)
      : null;
  }

  // Live only: in a snapshot the fill is reconstructed from history, so there is nothing here to
  // clear.
  const { clearMaxHold: clearMaxHoldOnClick, holdSlow: canHoldSlow } = spectrumGestureAvailability(
    normalizedPanelControls,
    isSnapshot
  );
  const onMaxHoldClearClick = useCallback((event) => {
    // The chart's own click captures a snapshot; this click is not that one.
    event.stopPropagation();
    setMaxHoldClearKey((key) => key + 1);
  }, []);

  // Peaks are read off the curve as displayed and only within the visible range, so what gets
  // labelled follows what is on screen — including when the user zooms in on one band. That is
  // also why this lives here rather than in the bank: the backend has no idea what is visible.
  //
  // Labels are carried frame to frame rather than re-ranked from scratch. Ranking afresh churns
  // badly on live material, and a slow curve alone does not save it: two peaks a tenth of a dB
  // apart still swap on noise, just more slowly. It takes both — a settled curve to look at and
  // an identity to carry — which is why the smoothing above is not enough on its own either.
  const spectrumPeakLabelList = useMemo(() => {
    if (!spectrumPeakLabels || !panelSpectrumData?.bands?.length) {
      spectrumPeakTrackRef.current = [];
      spectrumPeakDetectDbRef.current = null;
      return [];
    }
    const liveDb = panelSpectrumData.dbList;
    const detectDb = smoothDbList(
      spectrumPeakDetectDbRef.current,
      liveDb,
      PEAK_LABEL_DETECT_SMOOTHING_ALPHA
    );
    spectrumPeakDetectDbRef.current = detectDb;

    const candidates = findSpectrumPeakCandidates(panelSpectrumData.bands, detectDb, {
      // Nothing under the exit bar can be kept or entered, so there is no point costing out
      // its prominence.
      minProminenceDb: PEAK_LABEL_EXIT_PROMINENCE_DB,
      minHz: spectrumRange.minHz,
      maxHz: spectrumRange.maxHz,
    });
    const tracked = trackSpectrumPeaks(spectrumPeakTrackRef.current, candidates, {
      count: PEAK_LABEL_COUNT,
      enterProminenceDb: PEAK_LABEL_ENTER_PROMINENCE_DB,
      exitProminenceDb: PEAK_LABEL_EXIT_PROMINENCE_DB,
    });
    spectrumPeakTrackRef.current = tracked;
    return tracked.map((peak) => ({
      key: peak.index,
      leftPct: rangedFreqToXFrac(peak.freq, spectrumRange.minHz, spectrumRange.maxHz) * 100,
      // Height off the live curve, not the slow one the peak was found on, so the dot rides the
      // line the user can actually see. It bobs with the music while its frequency holds still,
      // which is the split being drawn here: where a peak is, versus how loud it is right now.
      topPct: spectrumDbToTopFrac(liveDb[peak.index] ?? peak.db, spectrumRange) * 100,
      freqLabel: formatSpectrumFreq(peak.freq),
    }));
  }, [spectrumPeakLabels, panelSpectrumData, spectrumRange]);
  // Keep labels readable using the measured plot budget, independent of Dock height tiers.
  // The dots retain their exact data positions even when a label must move inward.
  const visiblePeakLabels = spectrumPeakLabelList.filter(
    (peak, index, all) =>
      !all
        .slice(0, index)
        .some(
          (previous) =>
            (Math.abs(previous.leftPct - peak.leftPct) * spectrumXAxis.axisPx) / 100 < 72 &&
            (Math.abs(previous.topPct - peak.topPct) * spectrumYAxis.axisPx) / 100 < 24
        )
  );
  const spectrumSvgRef = useRef(null);
  const chartDragRef = useRef(null);
  const holdSmoothingTimerRef = useRef(null);
  const holdSmoothingPointerRef = useRef(null);
  const holdSmoothingActiveRef = useRef(false);
  const chartHoverRef = useRef(false);
  const suppressChartClickRef = useRef(false);
  const [chartCtrlHover, setChartCtrlHover] = useState(false);
  const [chartDragging, setChartDragging] = useState(false);
  useEffect(() => {
    const updateCtrlHover = (e) => {
      if (!chartHoverRef.current) return;
      setChartCtrlHover(e.ctrlKey);
    };
    const clearCtrlHover = () => setChartCtrlHover(false);
    window.addEventListener("keydown", updateCtrlHover);
    window.addEventListener("keyup", updateCtrlHover);
    window.addEventListener("blur", clearCtrlHover);
    return () => {
      window.removeEventListener("keydown", updateCtrlHover);
      window.removeEventListener("keyup", updateCtrlHover);
      window.removeEventListener("blur", clearCtrlHover);
    };
  }, []);
  const clearPendingHoldSmoothing = useCallback(() => {
    if (holdSmoothingTimerRef.current != null) {
      window.clearTimeout(holdSmoothingTimerRef.current);
      holdSmoothingTimerRef.current = null;
    }
    holdSmoothingPointerRef.current = null;
  }, []);
  const releaseHoldSmoothing = useCallback(() => {
    clearPendingHoldSmoothing();
    if (holdSmoothingActiveRef.current) {
      holdSmoothingActiveRef.current = false;
      setHoldSmoothingActive(false);
    }
  }, [clearPendingHoldSmoothing]);
  useEffect(() => releaseHoldSmoothing, [releaseHoldSmoothing]);
  usePanelGestures({
    holdSlow: canHoldSlow
      ? {
          start: () => {
            clearPendingHoldSmoothing();
            holdSmoothingActiveRef.current = true;
            setHoldSmoothingActive(true);
          },
          stop: () => releaseHoldSmoothing(),
        }
      : null,
    clearMaxHold: clearMaxHoldOnClick ? () => setMaxHoldClearKey((key) => key + 1) : null,
  });
  const scheduleHoldSmoothing = useCallback(
    (e) => {
      if (
        !canHoldSlow ||
        !historyChartInteractive ||
        (e.button != null && e.button !== 0) ||
        e.ctrlKey
      ) {
        return;
      }
      clearPendingHoldSmoothing();
      holdSmoothingPointerRef.current = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
      };
      holdSmoothingTimerRef.current = window.setTimeout(() => {
        holdSmoothingTimerRef.current = null;
        if (!holdSmoothingPointerRef.current) return;
        holdSmoothingActiveRef.current = true;
        setHoldSmoothingActive(true);
        suppressChartClickRef.current = true;
      }, HOLD_SMOOTHING_DELAY_MS);
    },
    [canHoldSlow, clearPendingHoldSmoothing, historyChartInteractive]
  );
  const { active: chartAxisActive, pulse: pulseAxes } = useAxisActivePulse(NO_AXIS_ACTIVE);
  const pulseChartAxis = useCallback(
    (axes) => pulseAxes({ x: Boolean(axes?.x), y: Boolean(axes?.y) }),
    [pulseAxes]
  );
  const zoomSpectrumXFromChart = useCallback(
    (e, factor) => {
      const next = zoomRange({
        min: xMinFreq,
        max: xMaxFreq,
        ...FREQUENCY_VIEWPORT,
        anchor: anchorFromPointer({
          rect: e.currentTarget.getBoundingClientRect(),
          clientX: e.clientX,
          axis: "x",
          scale: FREQUENCY_VIEWPORT.scale,
          min: xMinFreq,
          max: xMaxFreq,
        }),
        factor,
      });
      setFrequencyRange(next.min, next.max);
      pulseChartAxis({ x: true });
    },
    [pulseChartAxis, setFrequencyRange, xMaxFreq, xMinFreq]
  );
  const zoomSpectrumYFromChart = useCallback(
    (e, factor) => {
      const next = zoomRange({
        min: normalizedPanelControls.spectrumYMinDb,
        max: normalizedPanelControls.spectrumYMaxDb,
        ...SPECTRUM_Y_VIEWPORT,
        anchor: anchorFromPointer({
          rect: e.currentTarget.getBoundingClientRect(),
          clientY: e.clientY,
          axis: "y",
          scale: SPECTRUM_Y_VIEWPORT.scale,
          min: normalizedPanelControls.spectrumYMinDb,
          max: normalizedPanelControls.spectrumYMaxDb,
        }),
        factor,
      });
      updatePanelControlsRange({ spectrumYMinDb: next.min, spectrumYMaxDb: next.max });
      pulseChartAxis({ y: true });
    },
    [
      normalizedPanelControls.spectrumYMaxDb,
      normalizedPanelControls.spectrumYMinDb,
      pulseChartAxis,
      updatePanelControlsRange,
    ]
  );
  const panSpectrumXFromChart = useCallback(
    (rect, deltaPx, startRange = { min: xMinFreq, max: xMaxFreq }) =>
      panRange({
        ...startRange,
        ...FREQUENCY_VIEWPORT,
        deltaPx,
        axisPx: Math.max(1, rect.width),
      }),
    [xMaxFreq, xMinFreq]
  );
  const panSpectrumYFromChart = useCallback(
    (rect, deltaPx, startRange = normalizedPanelControls) => {
      const next = panRange({
        min: startRange.spectrumYMinDb,
        max: startRange.spectrumYMaxDb,
        ...SPECTRUM_Y_VIEWPORT,
        deltaPx,
        axisPx: Math.max(1, rect.height),
      });
      return { spectrumYMinDb: next.min, spectrumYMaxDb: next.max };
    },
    [normalizedPanelControls]
  );
  const onSpectrumChartWheel = useCallback(
    (e) => {
      if (!historyChartInteractive) return;
      e.preventDefault();
      if (e.ctrlKey) {
        zoomSpectrumYFromChart(e, e.deltaY > 0 ? ZOOM_OUT_FACTOR : ZOOM_IN_FACTOR);
        return;
      }
      if (Number.isFinite(e.deltaX) && Math.abs(e.deltaX) > Math.abs(e.deltaY ?? 0)) {
        const rect = e.currentTarget.getBoundingClientRect();
        const panned = panSpectrumXFromChart(rect, e.deltaX * WHEEL_PAN_SCALE);
        setFrequencyRange(panned.min, panned.max);
        pulseChartAxis({ x: true });
        return;
      }
      zoomSpectrumXFromChart(e, e.deltaY > 0 ? ZOOM_OUT_FACTOR : ZOOM_IN_FACTOR);
    },
    [
      historyChartInteractive,
      panSpectrumXFromChart,
      pulseChartAxis,
      setFrequencyRange,
      zoomSpectrumXFromChart,
      zoomSpectrumYFromChart,
    ]
  );
  const onSpectrumChartPointerDown = useCallback(
    (e) => {
      chartHoverRef.current = true;
      setChartCtrlHover(e.ctrlKey);
      scheduleHoldSmoothing(e);
      if (!historyChartInteractive || !e.ctrlKey || (e.button != null && e.button !== 0)) return;
      e.preventDefault();
      suppressChartClickRef.current = true;
      chartDragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        startFrequency: { min: xMinFreq, max: xMaxFreq },
        startRange: {
          spectrumYMinDb: normalizedPanelControls.spectrumYMinDb,
          spectrumYMaxDb: normalizedPanelControls.spectrumYMaxDb,
        },
      };
      setChartDragging(true);
      pulseChartAxis({ x: true, y: true });
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch (_) {}
    },
    [
      historyChartInteractive,
      xMaxFreq,
      xMinFreq,
      normalizedPanelControls.spectrumYMaxDb,
      normalizedPanelControls.spectrumYMinDb,
      pulseChartAxis,
      scheduleHoldSmoothing,
    ]
  );
  const onSpectrumChartPointerMove = useCallback(
    (e) => {
      chartHoverRef.current = true;
      setChartCtrlHover(e.ctrlKey);
      const holdPointer = holdSmoothingPointerRef.current;
      if (
        holdPointer &&
        !holdSmoothingActiveRef.current &&
        Math.hypot(e.clientX - holdPointer.startX, e.clientY - holdPointer.startY) >
          HOLD_SMOOTHING_CANCEL_PX
      ) {
        clearPendingHoldSmoothing();
      }
      const drag = chartDragRef.current;
      if (!drag) return false;
      const rect = e.currentTarget.getBoundingClientRect();
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      const pannedX = panSpectrumXFromChart(rect, -dx, drag.startFrequency);
      setFrequencyRange(pannedX.min, pannedX.max);
      updatePanelControlsRange(panSpectrumYFromChart(rect, dy, drag.startRange));
      pulseChartAxis({ x: Math.abs(dx) >= 2, y: Math.abs(dy) >= 2 });
      return true;
    },
    [
      clearPendingHoldSmoothing,
      panSpectrumXFromChart,
      panSpectrumYFromChart,
      pulseChartAxis,
      setFrequencyRange,
      updatePanelControlsRange,
    ]
  );
  const onSpectrumChartPointerUp = useCallback(
    (e) => {
      const wasDragging = !!chartDragRef.current;
      const wasHoldSmoothingActive = holdSmoothingActiveRef.current;
      chartDragRef.current = null;
      setChartDragging(false);
      releaseHoldSmoothing();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch (_) {}
      if (wasDragging || wasHoldSmoothingActive) {
        window.setTimeout(() => {
          suppressChartClickRef.current = false;
        }, 0);
      }
    },
    [releaseHoldSmoothing]
  );
  const {
    hover: spectrumHover,
    onMove,
    onLeave: onSpectrumHoverLeave,
  } = useChartHover(
    (xFrac) => {
      const data = panelSpectrumData;
      if (!data?.bands?.length || !data?.dbList?.length) return null;
      const nearestIdx = computeSpectrumHoverIndex(
        xFrac,
        data.bands,
        spectrumRange.minHz,
        spectrumRange.maxHz
      );
      const band = data.bands[nearestIdx];
      const db = data.dbList[nearestIdx];
      if (!band || !Number.isFinite(db)) return null;
      const dbB = data.dbListB?.[nearestIdx];
      // Below the display range is off the chart -- in silence, the bank's numerical floor --
      // so it reads "-" and has no point to mark, like a curve that is not drawn there.
      const floorDb = spectrumFloorDb(spectrumRange);
      const onChart = db >= floorDb;
      return {
        leftPct: rangedFreqToXFrac(band.fCenter, spectrumRange.minHz, spectrumRange.maxHz) * 100,
        topPct: onChart ? spectrumDbToTopFrac(db, spectrumRange) * 100 : null,
        freqLabel: formatSpectrumFreq(band.fCenter),
        dbLabel: onChart ? `${db.toFixed(1)} dB` : "-",
        dbLabelB: Number.isFinite(dbB) ? (dbB >= floorDb ? `${dbB.toFixed(1)} dB` : "-") : null,
        noteLabel: freqToNote(band.fCenter),
      };
    },
    selectedOffset < 0 ? liveSpectrumResult : null
  );
  // A snapshot hold is folded from untilted history, so it is tilted here; the live hold folds
  // rows that were already tilted on the way in. Both are correct because a maximum and a
  // per-band offset commute.
  const snapshotMaxHold = useMemo(() => {
    const hold = isSnapshot ? snapResolved?.maxHold : null;
    if (!hold) return null;
    const tilt = spectrumTiltOffsets(
      snapshotPanelSpectrumData?.bands?.map((band) => band.fCenter),
      tiltDbPerOctave
    );
    if (!tilt) return hold;
    return {
      ...hold,
      dbList: applySpectrumTilt(hold.dbList, tilt),
      dbListB: applySpectrumTilt(hold.dbListB, tilt),
    };
  }, [isSnapshot, snapResolved, snapshotPanelSpectrumData, tiltDbPerOctave]);
  const maxHoldDb = isSnapshot ? snapshotMaxHold?.dbList : maxHoldRef.current;
  const maxHoldDbB = isSnapshot ? snapshotMaxHold?.dbListB : maxHoldRefB.current;
  // Agent Control reads the curve this render draws: the same channels, view, tilt, Speed, Slow
  // Trace and Max mode, and never a second analysis request.
  const readoutMaxDb = maxHoldEnabled ? maxHoldDb : panelSpectrumPeakDb;
  const readoutMaxDbB = maxHoldEnabled ? maxHoldDbB : panelSpectrumPeakDbB;
  usePanelReadout({
    moduleId: "spectrum",
    read: () => ({
      displaySource: sourceMode === "file" ? "file" : isSnapshot ? "snapshot" : "live",
      offsetSec: isSnapshot ? selectedOffset : null,
      frame: {
        sequence: displayAudio?.frameSequence ?? null,
        elapsedMs: displayAudio?.frameElapsedMs ?? null,
        receivedAtMs: displayAudio?.frameReceivedAtMs ?? null,
      },
      centers: panelSpectrumData?.bands?.map((band) => band.fCenter) ?? null,
      curveDb: panelSpectrumData?.dbList ?? null,
      curveDbB: panelSpectrumData?.dbListB?.length ? panelSpectrumData.dbListB : null,
      maxDb: spectrumMaxMode === "off" ? null : (readoutMaxDb ?? null),
      maxDbB: spectrumMaxMode === "off" ? null : (readoutMaxDbB ?? null),
      display: {
        channel: { ...effectiveSpectrumChannel },
        view:
          effectiveSpectrumChannel.type === "pair" ? normalizedPanelControls.spectrumView : null,
        curves: (
          hoverLegend ?? [
            {
              token: "primary",
              label:
                effectiveSpectrumChannel.type === "single"
                  ? (spectrumChannelLabels[effectiveSpectrumChannel.ch] ??
                    `Ch ${effectiveSpectrumChannel.ch + 1}`)
                  : "Combined",
            },
          ]
        ).map(({ token, label }) => ({ id: token, label })),
        tiltDbPerOctave,
        speedPercent: normalizedPanelControls.spectrumSpeedPercent,
        octaveSmoothing: normalizedPanelControls.spectrumOctaveSmoothing,
        maxMode: spectrumMaxMode,
        slowTrace: holdSmoothingActive && !isSnapshot,
        frequencyRangeHz: [spectrumRange.minHz, spectrumRange.maxHz],
        levelRangeDb: [spectrumRange.yMinDb, spectrumRange.yMaxDb],
      },
    }),
  });
  // Unwrapped once per frame rather than inside each of the six path builds below: the band
  // objects exist for the hover readout and the peak labels, the path builder wants the bare
  // frequencies, and the conversion is the same one every time.
  const panelSpectrumCenters = useMemo(
    () => panelSpectrumData?.bands?.map((band) => band.fCenter) ?? [],
    [panelSpectrumData]
  );
  const displayPaths = useMemo(() => {
    const startedAt = beginPanelCpuSample();
    const paths = {
      curve: buildSpectrumPathFromData(
        panelSpectrumCenters,
        panelSpectrumData?.dbList,
        spectrumRange
      ),
      curveB: buildSpectrumPathFromData(
        panelSpectrumCenters,
        panelSpectrumData?.dbListB,
        spectrumRange
      ),
      peak: buildSpectrumContour(panelSpectrumCenters, panelSpectrumPeakDb, spectrumRange),
      peakB: buildSpectrumContour(panelSpectrumCenters, panelSpectrumPeakDbB, spectrumRange),
      maxHold: maxHoldEnabled
        ? buildSpectrumContour(panelSpectrumCenters, maxHoldDb ?? [], spectrumRange, {
            includeHitEdge: clearMaxHoldOnClick,
          })
        : null,
      maxHoldB: maxHoldEnabled
        ? buildSpectrumContour(panelSpectrumCenters, maxHoldDbB ?? [], spectrumRange, {
            includeHitEdge: clearMaxHoldOnClick,
          })
        : null,
    };
    finishPanelCpuSample("spectrum", "buildPaths", startedAt);
    return paths;
  }, [
    panelSpectrumCenters,
    panelSpectrumData,
    panelSpectrumPeakDb,
    panelSpectrumPeakDbB,
    clearMaxHoldOnClick,
    maxHoldEnabled,
    maxHoldDb,
    maxHoldDbB,
    spectrumRange,
  ]);
  const displayPanelSpectrumPath = displayPaths.curve;
  const displayPanelSpectrumPathB = displayPaths.curveB;
  const maxHoldHitEdge = displayPaths.maxHold?.hitEdge;
  const maxHoldHitEdgeB = displayPaths.maxHoldB?.hitEdge;
  // One fill, and the Max mode decides what its upper edge is: the engine's decaying peak, the
  // cumulative hold, or the live curve itself when Max is off. Drawing a hold as its own line
  // beside the fill put three shapes per curve on the chart -- six in L/R and M/S -- and the
  // reading got lost among them.
  const primaryInk =
    selectedOffset >= 0 ? "var(--ui-spectrum-primary-snap)" : "var(--ui-spectrum-primary)";
  const secondaryInk =
    selectedOffset >= 0 ? "var(--ui-spectrum-secondary-snap)" : "var(--ui-spectrum-secondary)";
  const primaryPeakFill =
    spectrumMaxMode !== "off"
      ? spectrumPeakFill(maxHoldEnabled ? displayPaths.maxHold : displayPaths.peak, primaryInk)
      : null;
  const primaryFill =
    primaryPeakFill ??
    (displayPanelSpectrumPath ? { d: buildSpectrumAreaPath(displayPanelSpectrumPath) } : null);
  const secondaryFill =
    spectrumMaxMode !== "off"
      ? spectrumPeakFill(maxHoldEnabled ? displayPaths.maxHoldB : displayPaths.peakB, secondaryInk)
      : null;
  const canCaptureCurrentSnapshot = historyChartInteractive && totalSamples > 0;

  if (snapshotMissing) {
    return (
      <div
        onDoubleClick={() => {
          if (historyChartInteractive) setSelectedOffset?.(-1);
        }}
        className={cn(
          !fitContainer && PANEL_MIN_SPECTRUM,
          "flex min-h-0 flex-1 flex-col overflow-hidden py-[var(--ui-panel-pad-y)] pl-[var(--ui-panel-pad-x)] pr-[var(--ui-panel-pad-x)]"
        )}
      >
        <SnapshotEmptyState message={SNAPSHOT_NO_DATA_MESSAGE} />
      </div>
    );
  }

  return (
    <div
      data-chart-hud-boundary
      className={cn(
        !fitContainer && PANEL_MIN_SPECTRUM,
        "relative flex min-h-0 flex-1 flex-col overflow-hidden py-[var(--ui-panel-pad-y)] pl-[var(--ui-panel-pad-x)] pr-[var(--ui-panel-pad-x)]",
        className
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-0">
        <div
          className={cn(
            "grid min-h-0 flex-1 items-stretch",
            showAxes
              ? "grid-cols-[var(--ui-chart-y-axis-rail-w)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_var(--ui-chart-x-axis-row-h)] gap-x-[var(--ui-chart-axis-gap)] gap-y-[var(--ui-chart-axis-gap)]"
              : "grid-cols-1 grid-rows-[minmax(0,1fr)]"
          )}
        >
          {showAxes && (
            <AxisRail
              axis="y"
              inset
              className={cn(W_SPECTRUM_Y_AXIS, "min-h-0 shrink-0")}
              interaction={spectrumYAxis}
              active={chartAxisActive.y}
              ticks={spectrumYAxisTicks}
            />
          )}
          <div className="relative min-h-0 min-w-0">
            <div
              ref={showAxes ? undefined : chartAxesRef}
              data-testid="spectrum-chart"
              className="relative min-h-0 h-full"
              style={{
                cursor: chartDragging ? "grabbing" : chartCtrlHover ? "grab" : "crosshair",
              }}
              onPointerLeave={() => {
                chartHoverRef.current = false;
                setChartCtrlHover(false);
                releaseHoldSmoothing();
                onSpectrumHoverLeave();
              }}
              onClick={() => {
                if (suppressChartClickRef.current) {
                  suppressChartClickRef.current = false;
                  return;
                }
                if (!canCaptureCurrentSnapshot) return;
                captureCurrentSnapshot?.();
              }}
              onDoubleClick={() => {
                if (!historyChartInteractive) return;
                setSelectedOffset?.(-1);
              }}
              onWheel={onSpectrumChartWheel}
              onPointerDown={onSpectrumChartPointerDown}
              onPointerMove={(e) => {
                if (onSpectrumChartPointerMove(e)) return;
                const r = spectrumSvgRef.current?.getBoundingClientRect();
                if (r) onMove(e.clientX, e.clientY, r);
              }}
              onPointerUp={onSpectrumChartPointerUp}
              onPointerCancel={onSpectrumChartPointerUp}
            >
              <div className="absolute inset-0 min-h-0 min-w-0 pt-[var(--ui-chart-inset-top)] pb-[var(--ui-chart-inset-bottom)]">
                {/* Allow the centered trace strokes at the top and bottom edges. */}
                <svg
                  ref={spectrumSvgRef}
                  viewBox="0 0 1000 260"
                  preserveAspectRatio="none"
                  className="block h-full w-full min-h-0 min-w-0 overflow-visible [clip-path:inset(-1px_0)]"
                >
                  <defs>
                    <linearGradient id={fillIds.live} x1="0" x2="0" y1="0" y2="1">
                      <stop
                        offset="0%"
                        stopColor="var(--ui-spectrum-primary)"
                        stopOpacity={SPECTRUM_FILL_TOP}
                      />
                      <stop
                        offset="100%"
                        stopColor="var(--ui-spectrum-primary)"
                        stopOpacity={SPECTRUM_FILL_BOTTOM}
                      />
                    </linearGradient>
                    <linearGradient id={fillIds.snap} x1="0" x2="0" y1="0" y2="1">
                      <stop
                        offset="0%"
                        stopColor="var(--ui-spectrum-primary-snap)"
                        stopOpacity={SPECTRUM_FILL_TOP}
                      />
                      <stop
                        offset="100%"
                        stopColor="var(--ui-spectrum-primary-snap)"
                        stopOpacity={SPECTRUM_FILL_BOTTOM}
                      />
                    </linearGradient>
                    <linearGradient id={fillIds.liveB} x1="0" x2="0" y1="0" y2="1">
                      <stop
                        offset="0%"
                        stopColor="var(--ui-spectrum-secondary)"
                        stopOpacity={SPECTRUM_FILL_TOP}
                      />
                      <stop
                        offset="100%"
                        stopColor="var(--ui-spectrum-secondary)"
                        stopOpacity={SPECTRUM_FILL_BOTTOM}
                      />
                    </linearGradient>
                    <linearGradient id={fillIds.snapB} x1="0" x2="0" y1="0" y2="1">
                      <stop
                        offset="0%"
                        stopColor="var(--ui-spectrum-secondary-snap)"
                        stopOpacity={SPECTRUM_FILL_TOP}
                      />
                      <stop
                        offset="100%"
                        stopColor="var(--ui-spectrum-secondary-snap)"
                        stopOpacity={SPECTRUM_FILL_BOTTOM}
                      />
                    </linearGradient>
                  </defs>
                  <ChartGrid
                    visible={normalizedPanelControls.spectrumGrid}
                    xTicks={spectrumXAxisTicks}
                    yTicks={spectrumYAxisTicks}
                    width={1000}
                    height={260}
                    stroke="var(--ui-spectrum-grid)"
                    name="spectrum"
                  />
                  {primaryFill || secondaryFill || displayPanelSpectrumPathB ? (
                    <g>
                      {/* Secondary is painted first so primary stays on top where the two
                            coincide (mono in L/R, a one-sided pair in M/S). */}
                      {secondaryFill ? (
                        <path
                          data-spectrum-max-fill="secondary"
                          fill={
                            selectedOffset >= 0
                              ? `url(#${fillIds.snapB})`
                              : `url(#${fillIds.liveB})`
                          }
                          {...secondaryFill}
                        />
                      ) : null}
                      {primaryFill ? (
                        <path
                          data-spectrum-max-fill="primary"
                          fill={
                            selectedOffset >= 0 ? `url(#${fillIds.snap})` : `url(#${fillIds.live})`
                          }
                          {...primaryFill}
                        />
                      ) : null}
                      {displayPanelSpectrumPathB ? (
                        <path
                          data-spectrum-live="secondary"
                          d={displayPanelSpectrumPathB}
                          fill="none"
                          stroke={secondaryInk}
                          strokeWidth="var(--ui-spectrum-stroke-width)"
                          vectorEffect="non-scaling-stroke"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      ) : null}
                      {displayPanelSpectrumPath ? (
                        <path
                          data-spectrum-live="primary"
                          d={displayPanelSpectrumPath}
                          fill="none"
                          stroke={primaryInk}
                          strokeWidth="var(--ui-spectrum-stroke-width)"
                          vectorEffect="non-scaling-stroke"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      ) : null}
                      {/* The clear gesture rides the fill's upper edge. Stroke only: a
                            clickable fill would turn most of the chart into a reset button and
                            swallow the click that captures a snapshot. */}
                      {maxHoldHitEdge ? (
                        <path
                          data-spectrum-max-hold-hit="primary"
                          d={maxHoldHitEdge}
                          fill="none"
                          stroke="transparent"
                          strokeWidth="10"
                          vectorEffect="non-scaling-stroke"
                          style={{ pointerEvents: "stroke", cursor: "pointer" }}
                          onClick={onMaxHoldClearClick}
                        />
                      ) : null}
                      {maxHoldHitEdgeB ? (
                        <path
                          data-spectrum-max-hold-hit="secondary"
                          d={maxHoldHitEdgeB}
                          fill="none"
                          stroke="transparent"
                          strokeWidth="10"
                          vectorEffect="non-scaling-stroke"
                          style={{ pointerEvents: "stroke", cursor: "pointer" }}
                          onClick={onMaxHoldClearClick}
                        />
                      ) : null}
                    </g>
                  ) : null}
                </svg>
              </div>
              {spectrumPeakLabelList.length ? (
                <div className="pointer-events-none absolute inset-x-0 top-[var(--ui-chart-inset-top)] bottom-[var(--ui-chart-inset-bottom)] z-[9]">
                  {visiblePeakLabels.map((peak) => (
                    <Fragment key={peak.key}>
                      <div
                        className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
                        style={{
                          left: `${peak.leftPct}%`,
                          top: `${peak.topPct}%`,
                          backgroundColor:
                            selectedOffset >= 0
                              ? "var(--ui-spectrum-primary-snap)"
                              : "var(--ui-spectrum-primary)",
                        }}
                      />
                      <div
                        data-spectrum-peak-label
                        className="absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-xs border border-border bg-secondary px-1 py-0 font-[family-name:var(--ui-font-mono)] text-[length:var(--ui-fs-axis)] tabular-nums text-[color:var(--ui-text-annotation)]"
                        style={{
                          left: `clamp(4ch, ${peak.leftPct}%, calc(100% - 4ch))`,
                          top: `max(1.6em, calc(${peak.topPct}% - 7px))`,
                        }}
                      >
                        {peak.freqLabel}
                      </div>
                    </Fragment>
                  ))}
                </div>
              ) : null}
              {spectrumHover && !chartDragging ? (
                <div className="pointer-events-none absolute inset-x-0 top-[var(--ui-chart-inset-top)] bottom-[var(--ui-chart-inset-bottom)] z-10">
                  <ChartCrosshair leftPct={spectrumHover.leftPct} topPct={spectrumHover.topPct} />
                  <ChartHoverHud>
                    <div className="font-[family-name:var(--ui-font-mono)] tabular-nums">
                      {spectrumHover.freqLabel}
                    </div>
                    <div
                      className="font-[family-name:var(--ui-font-mono)] tabular-nums"
                      style={
                        spectrumHover.dbLabelB
                          ? {
                              color:
                                selectedOffset >= 0
                                  ? "var(--ui-spectrum-primary-snap)"
                                  : "var(--ui-spectrum-primary)",
                            }
                          : undefined
                      }
                    >
                      {spectrumHover.dbLabelB && hoverLegend
                        ? `${hoverLegend[0].label} ${spectrumHover.dbLabel}`
                        : spectrumHover.dbLabel}
                    </div>
                    {spectrumHover.dbLabelB ? (
                      <div
                        className="font-[family-name:var(--ui-font-mono)] tabular-nums"
                        style={{
                          color:
                            selectedOffset >= 0
                              ? "var(--ui-spectrum-secondary-snap)"
                              : "var(--ui-spectrum-secondary)",
                        }}
                      >
                        {hoverLegend
                          ? `${hoverLegend[1].label} ${spectrumHover.dbLabelB}`
                          : spectrumHover.dbLabelB}
                      </div>
                    ) : null}
                    <div className="font-[family-name:var(--ui-font-mono)] tabular-nums">
                      {spectrumHover.noteLabel}
                    </div>
                  </ChartHoverHud>
                </div>
              ) : null}
            </div>
          </div>

          {showAxes && (
            <>
              <div />
              <AxisRail
                axis="x"
                className="h-[var(--ui-chart-x-axis-row-h)] w-full"
                interaction={spectrumXAxis}
                active={chartAxisActive.x}
                ticks={spectrumXAxisTicks}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
