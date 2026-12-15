import { panelOrientation } from "../math/panelOrientation.js";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  computeSelectionOffset,
  computePanOffset,
  computeWheelZoom,
  historyPointerFraction,
} from "../math/historyInteractionMath";
import { ACTIVE_PULSE_MS, ZOOM_IN_FACTOR, ZOOM_OUT_FACTOR } from "../math/axisInteractionMath";

export function useHistoryInteraction({
  /** When false, history pointer/wheel handlers and HUD helpers from this hook are no-ops (App: `historyChartInteractive`). */
  enabled,
  orientation = "right-to-left",
  sampleSec,
  minWindowSec,
  maxWindowSec,
  defaultWindowSec,
  totalSamples,
  visibleSamples,
  maxOffsetSamples,
  effectiveOffsetSamples,
  effectiveOffsetSec,
  setSelectedOffset,
  selectSnapshot = setSelectedOffset,
  selectSnapshotAtFraction = null,
  setHistoryOffsetSec,
  setHistoryWindowSec,
  setHistoryHudUntilTs,
  setHistoryHudHold,
}) {
  const geometry = panelOrientation(orientation);
  const timeCoordinate = useCallback(
    (event) => {
      const pixel = geometry.vertical ? event.clientY : event.clientX;
      return geometry.reversed ? -pixel : pixel;
    },
    [geometry.vertical, geometry.reversed]
  );
  const timeRect = useCallback(
    (rect) => ({
      ...rect,
      left: geometry.vertical
        ? geometry.reversed
          ? -rect.top - rect.height
          : rect.top
        : geometry.reversed
          ? -rect.left - rect.width
          : rect.left,
      width: geometry.vertical ? rect.height : rect.width,
    }),
    [geometry.vertical, geometry.reversed]
  );
  const dragModeRef = useRef(null);
  const panStartRef = useRef({ x: 0, offset: 0 });
  const timeAxisPanStartRef = useRef(null);
  const lastRightDownTsRef = useRef(0);
  const activeTimerRef = useRef(null);
  const wheelRafRef = useRef(0);
  const pendingWheelZoomRef = useRef(null);
  const [isTimeAxisActive, setIsTimeAxisActive] = useState(false);

  const pulseTimeAxis = useCallback(() => {
    setIsTimeAxisActive(true);
    if (activeTimerRef.current != null) window.clearTimeout(activeTimerRef.current);
    activeTimerRef.current = window.setTimeout(() => {
      activeTimerRef.current = null;
      setIsTimeAxisActive(false);
    }, ACTIVE_PULSE_MS);
  }, []);

  useEffect(
    () => () => {
      if (activeTimerRef.current != null) window.clearTimeout(activeTimerRef.current);
      if (wheelRafRef.current) cancelAnimationFrame(wheelRafRef.current);
      // Refs survive a StrictMode or Fast Refresh remount. A cancelled id left here makes
      // `onHistoryWheel` treat a frame as pending forever, and wheel zoom stops working.
      wheelRafRef.current = 0;
    },
    []
  );

  const showHistoryHud = useCallback(
    (ms = 1600) => {
      if (!enabled) return;
      setHistoryHudUntilTs(Date.now() + Math.max(200, ms));
    },
    [enabled, setHistoryHudUntilTs]
  );

  const holdHistoryHud = useCallback(
    (on) => {
      if (!enabled && on) return;
      setHistoryHudHold(Boolean(on));
      if (on) showHistoryHud(2200);
    },
    [enabled, setHistoryHudHold, showHistoryHud]
  );

  const previousOrientationRef = useRef(orientation);
  useEffect(() => {
    if (previousOrientationRef.current === orientation) return;
    previousOrientationRef.current = orientation;
    dragModeRef.current = null;
    timeAxisPanStartRef.current = null;
    pendingWheelZoomRef.current = null;
    if (wheelRafRef.current) cancelAnimationFrame(wheelRafRef.current);
    wheelRafRef.current = 0;
    const frame = requestAnimationFrame(() => {
      holdHistoryHud(false);
      setIsTimeAxisActive(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [orientation, holdHistoryHud]);

  const updateSelectionFromClientX = useCallback(
    (/** @type {number} */ clientX, rect) => {
      if (selectSnapshotAtFraction) {
        selectSnapshotAtFraction(historyPointerFraction(clientX, rect));
        return;
      }
      selectSnapshot(
        computeSelectionOffset(
          clientX,
          rect,
          effectiveOffsetSamples,
          visibleSamples,
          sampleSec,
          totalSamples
        )
      );
    },
    [
      effectiveOffsetSamples,
      visibleSamples,
      selectSnapshot,
      selectSnapshotAtFraction,
      sampleSec,
      totalSamples,
    ]
  );

  const onHistoryPointerDown = useCallback(
    (ev) => {
      if (!enabled) return;
      if (totalSamples <= 0) return;
      const rect = timeRect(ev.currentTarget.getBoundingClientRect());
      if (ev.button === 0) {
        if (ev.ctrlKey) {
          if (totalSamples <= visibleSamples) return;
          dragModeRef.current = "pan";
          panStartRef.current = { x: timeCoordinate(ev), offset: effectiveOffsetSec };
          if (activeTimerRef.current != null) window.clearTimeout(activeTimerRef.current);
          setIsTimeAxisActive(true);
          holdHistoryHud(true);
          showHistoryHud(1600);
          try {
            ev.currentTarget.setPointerCapture(ev.pointerId);
          } catch (_) {}
          return;
        }
        dragModeRef.current = "select";
        holdHistoryHud(true);
        showHistoryHud(1600);
        updateSelectionFromClientX(timeCoordinate(ev), rect);
      } else if (ev.button === 2) {
        const nowTs =
          typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
        if (nowTs - lastRightDownTsRef.current <= 320) {
          setHistoryWindowSec(defaultWindowSec);
          setHistoryOffsetSec(0);
          holdHistoryHud(false);
          showHistoryHud(1200);
          lastRightDownTsRef.current = 0;
          return;
        }
        lastRightDownTsRef.current = nowTs;
        if (totalSamples <= visibleSamples) return;
        dragModeRef.current = "pan";
        panStartRef.current = { x: timeCoordinate(ev), offset: effectiveOffsetSec };
        if (activeTimerRef.current != null) window.clearTimeout(activeTimerRef.current);
        setIsTimeAxisActive(true);
        holdHistoryHud(true);
        showHistoryHud(1600);
      } else return;
      try {
        ev.currentTarget.setPointerCapture(ev.pointerId);
      } catch (_) {}
    },
    [
      holdHistoryHud,
      showHistoryHud,
      updateSelectionFromClientX,
      setHistoryWindowSec,
      defaultWindowSec,
      setHistoryOffsetSec,
      totalSamples,
      visibleSamples,
      effectiveOffsetSec,
      enabled,
      timeCoordinate,
      timeRect,
    ]
  );

  const onHistoryPointerMove = useCallback(
    (ev) => {
      if (!enabled) return;
      const mode = dragModeRef.current;
      if (!mode) return;
      const rect = timeRect(ev.currentTarget.getBoundingClientRect());
      if (mode === "select") {
        showHistoryHud(1600);
        updateSelectionFromClientX(timeCoordinate(ev), rect);
        return;
      }
      const dx = timeCoordinate(ev) - panStartRef.current.x;
      const next = computePanOffset(
        panStartRef.current.offset,
        dx,
        visibleSamples,
        sampleSec,
        rect.width,
        maxOffsetSamples * sampleSec
      );
      setHistoryOffsetSec(next);
      showHistoryHud(1600);
    },
    [
      enabled,
      timeCoordinate,
      timeRect,
      showHistoryHud,
      updateSelectionFromClientX,
      visibleSamples,
      sampleSec,
      maxOffsetSamples,
      setHistoryOffsetSec,
    ]
  );

  const onHistoryPointerUp = useCallback(
    (ev) => {
      const mode = dragModeRef.current;
      dragModeRef.current = null;
      try {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      } catch (_) {}
      if (!mode) return;
      if (mode === "select" && enabled && ev.type === "pointerup") {
        updateSelectionFromClientX(
          timeCoordinate(ev),
          timeRect(ev.currentTarget.getBoundingClientRect())
        );
      }
      if (mode === "pan") setIsTimeAxisActive(false);
      holdHistoryHud(false);
      showHistoryHud(900);
    },
    [enabled, holdHistoryHud, showHistoryHud, timeCoordinate, timeRect, updateSelectionFromClientX]
  );

  const onHistoryWheel = useCallback(
    (ev) => {
      if (!enabled) return;
      if (totalSamples <= 0) return;
      ev.preventDefault();
      showHistoryHud(1600);
      const factor = ev.deltaY < 0 ? ZOOM_IN_FACTOR : ZOOM_OUT_FACTOR;
      const rect = timeRect(ev.currentTarget.getBoundingClientRect());
      const norm = 1 - historyPointerFraction(timeCoordinate(ev), rect);
      const pending = pendingWheelZoomRef.current;
      pendingWheelZoomRef.current = {
        factor: (pending?.factor ?? 1) * factor,
        norm,
      };
      if (wheelRafRef.current) return;
      wheelRafRef.current = requestAnimationFrame(() => {
        wheelRafRef.current = 0;
        const pending = pendingWheelZoomRef.current;
        pendingWheelZoomRef.current = null;
        if (!pending) return;
        const { nextWindowSec, nextOffsetSec } = computeWheelZoom({
          factor: pending.factor,
          norm: pending.norm,
          effectiveOffsetSamples,
          visibleSamples,
          sampleSec,
          minWindowSec,
          maxWindowSec,
          totalSamples,
        });
        setHistoryWindowSec(nextWindowSec);
        setHistoryOffsetSec(nextOffsetSec);
      });
      pulseTimeAxis();
    },
    [
      enabled,
      timeCoordinate,
      timeRect,
      showHistoryHud,
      effectiveOffsetSamples,
      visibleSamples,
      sampleSec,
      minWindowSec,
      maxWindowSec,
      totalSamples,
      setHistoryWindowSec,
      setHistoryOffsetSec,
      pulseTimeAxis,
    ]
  );

  const zoomTimeFromWheel = useCallback(
    (ev) => {
      showHistoryHud(1600);
      const factor = ev.deltaY < 0 ? ZOOM_IN_FACTOR : ZOOM_OUT_FACTOR;
      const rect = timeRect(ev.currentTarget.getBoundingClientRect());
      const norm = 1 - historyPointerFraction(timeCoordinate(ev), rect);
      const { nextWindowSec, nextOffsetSec } = computeWheelZoom({
        factor,
        norm,
        effectiveOffsetSamples,
        visibleSamples,
        sampleSec,
        minWindowSec,
        maxWindowSec,
        totalSamples,
      });
      setHistoryWindowSec(nextWindowSec);
      setHistoryOffsetSec(nextOffsetSec);
      pulseTimeAxis();
    },
    [
      timeCoordinate,
      timeRect,
      effectiveOffsetSamples,
      maxWindowSec,
      minWindowSec,
      sampleSec,
      setHistoryOffsetSec,
      setHistoryWindowSec,
      showHistoryHud,
      totalSamples,
      visibleSamples,
      pulseTimeAxis,
    ]
  );

  const onHistoryTimeAxisWheel = useCallback(
    (ev) => {
      if (!enabled || totalSamples <= 0) return;
      ev.preventDefault();
      zoomTimeFromWheel(ev);
    },
    [enabled, totalSamples, zoomTimeFromWheel]
  );

  const onHistoryTimeAxisPointerDown = useCallback(
    (ev) => {
      if (!enabled || totalSamples <= visibleSamples || ev.button !== 0) return;
      ev.preventDefault();
      timeAxisPanStartRef.current = { x: timeCoordinate(ev), offset: effectiveOffsetSec };
      if (activeTimerRef.current != null) window.clearTimeout(activeTimerRef.current);
      setIsTimeAxisActive(true);
      holdHistoryHud(true);
      showHistoryHud(1600);
      try {
        ev.currentTarget.setPointerCapture(ev.pointerId);
      } catch (_) {}
    },
    [
      effectiveOffsetSec,
      enabled,
      holdHistoryHud,
      showHistoryHud,
      totalSamples,
      visibleSamples,
      timeCoordinate,
    ]
  );

  const onHistoryTimeAxisPointerMove = useCallback(
    (ev) => {
      const start = timeAxisPanStartRef.current;
      if (!enabled || !start) return;
      const rect = timeRect(ev.currentTarget.getBoundingClientRect());
      const next = computePanOffset(
        start.offset,
        timeCoordinate(ev) - start.x,
        visibleSamples,
        sampleSec,
        rect.width,
        maxOffsetSamples * sampleSec
      );
      setHistoryOffsetSec(next);
      showHistoryHud(1600);
    },
    [
      enabled,
      maxOffsetSamples,
      sampleSec,
      setHistoryOffsetSec,
      showHistoryHud,
      visibleSamples,
      timeCoordinate,
      timeRect,
    ]
  );

  const onHistoryTimeAxisPointerUp = useCallback(
    (ev) => {
      const wasDragging = !!timeAxisPanStartRef.current;
      timeAxisPanStartRef.current = null;
      try {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      } catch (_) {}
      if (!wasDragging) return;
      setIsTimeAxisActive(false);
      holdHistoryHud(false);
      showHistoryHud(900);
    },
    [holdHistoryHud, showHistoryHud]
  );

  const onHistoryTimeAxisDoubleClick = useCallback(
    (ev) => {
      if (!enabled) return;
      ev.preventDefault();
      setHistoryWindowSec(defaultWindowSec);
      setHistoryOffsetSec(0);
      pulseTimeAxis();
      holdHistoryHud(false);
      showHistoryHud(1200);
    },
    [
      defaultWindowSec,
      enabled,
      holdHistoryHud,
      setHistoryOffsetSec,
      setHistoryWindowSec,
      showHistoryHud,
      pulseTimeAxis,
    ]
  );

  return {
    showHistoryHud,
    holdHistoryHud,
    onHistoryPointerDown,
    onHistoryPointerMove,
    onHistoryPointerUp,
    onHistoryWheel,
    isTimeAxisActive,
    historyTimeAxisHandlers: {
      onWheel: onHistoryTimeAxisWheel,
      onPointerDown: onHistoryTimeAxisPointerDown,
      onPointerMove: onHistoryTimeAxisPointerMove,
      onPointerUp: onHistoryTimeAxisPointerUp,
      onPointerCancel: onHistoryTimeAxisPointerUp,
      onDoubleClick: onHistoryTimeAxisDoubleClick,
    },
  };
}
