import { DELAY_MS } from "../lib/motion.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "../ipc/env.js";

const DOUBLE_PRESS_MAX_DELAY_MS = 500;
const DOUBLE_PRESS_MAX_DISTANCE_PX = 8;

const ESC_PREVIEW_MS = 3000;

function useRevealBar(enabled) {
  const [visible, setVisible] = useState(false);
  const timer = useRef(0);
  const inside = useRef(false);
  // Menu content is portaled. Its pointerup can bubble into a drag release.
  const menus = useRef(new Set());
  const previewUntil = useRef(0);
  const drag = useRef(false);
  const reveal = useCallback(() => {
    window.clearTimeout(timer.current);
    setVisible(true);
  }, []);
  const enter = useCallback(() => {
    inside.current = true;
    reveal();
  }, [reveal]);
  const hide = useCallback(() => {
    if (menus.current.size || drag.current) return;
    previewUntil.current = 0;
    // Hiding unmounts the bar before a pointer leave can clear its hover state.
    inside.current = false;
    window.clearTimeout(timer.current);
    setVisible(false);
  }, []);
  const leave = useCallback(() => {
    inside.current = false;
    window.clearTimeout(timer.current);
    if (!menus.current.size && !drag.current) timer.current = window.setTimeout(hide, DELAY_MS);
  }, [hide]);
  const preview = useCallback(() => {
    previewUntil.current = Date.now() + ESC_PREVIEW_MS;
    reveal();
    if (!inside.current) timer.current = window.setTimeout(hide, ESC_PREVIEW_MS);
  }, [reveal, hide]);
  const hold = useCallback(
    (/** @type {boolean} */ open, owner = "toolbar") => {
      if (open) menus.current.add(owner);
      else menus.current.delete(owner);
      if (open) reveal();
      else if (!inside.current) leave();
    },
    [leave, reveal]
  );
  const holdSourceSelector = useCallback((open) => hold(open, "selector"), [hold]);
  const isPreviewing = useCallback(() => Date.now() < previewUntil.current, []);
  const beginDrag = useCallback(() => {
    drag.current = true;
    reveal();
  }, [reveal]);
  const release = useCallback(() => {
    if (!drag.current) return;
    drag.current = false;
    if (!inside.current) leave();
  }, [leave]);

  useEffect(() => {
    if (!enabled) {
      inside.current = drag.current = false;
      menus.current.clear();
      previewUntil.current = 0;
      timer.current = window.setTimeout(hide, 0);
    }
    return () => window.clearTimeout(timer.current);
  }, [enabled, hide]);
  return {
    visible: enabled && visible,
    enter,
    leave,
    hide,
    preview,
    isPreviewing,
    hold,
    holdSourceSelector,
    beginDrag,
    release,
  };
}

export function useViewsChromeReveal({ autoHideControls, frameless }) {
  const {
    visible: controlsVisible,
    enter: showControls,
    leave: hideControlsLater,
    hide: hideControlsNow,
    preview: previewHeader,
    isPreviewing: headerPreviewing,
    holdSourceSelector,
    hold: holdControls,
    beginDrag,
    release: releaseControlsHold,
  } = useRevealBar(autoHideControls);
  const {
    visible: footerVisible,
    enter: showFooter,
    leave: hideFooterLater,
    hide: hideFooter,
    preview: previewFooter,
    isPreviewing: footerPreviewing,
  } = useRevealBar(autoHideControls);
  const dragTimerRef = useRef(0);
  const lastDragPressRef = useRef(null);
  const toggleControls = useCallback(() => {
    if (!autoHideControls) return;
    if ((controlsVisible && footerVisible) || headerPreviewing() || footerPreviewing()) {
      hideControlsNow();
      hideFooter();
    } else {
      previewHeader();
      previewFooter();
    }
  }, [
    autoHideControls,
    controlsVisible,
    footerVisible,
    headerPreviewing,
    footerPreviewing,
    hideControlsNow,
    hideFooter,
    previewHeader,
    previewFooter,
  ]);
  const leaveWindow = useCallback(() => {
    hideControlsLater();
    hideFooterLater();
  }, [hideControlsLater, hideFooterLater]);

  const handleWindowDrag = useCallback(
    async (event) => {
      if (!frameless || event.button !== 0 || event.target !== event.currentTarget) return;
      if (!isTauri()) return;
      // `releaseAfterDrag` is rebuilt per gesture, so the browser cannot dedupe these against
      // an earlier drag's registrations, and `once: true` only removes a listener that actually
      // fires. Once `startDragging` hands the gesture to the OS the webview usually never sees
      // pointerup at all -- which is why the timeout below exists -- so without an explicit
      // teardown every drag stranded up to four listeners plus their closures on `window`.
      const dragListeners = new AbortController();
      const releaseAfterDrag = () => {
        releaseControlsHold();
        window.clearTimeout(dragTimerRef.current);
        dragListeners.abort();
      };
      try {
        const win = getCurrentWindow();
        const press = {
          target: event.currentTarget,
          timeStamp: event.timeStamp,
          x: event.clientX,
          y: event.clientY,
        };
        const previousPress = lastDragPressRef.current;
        const isNearbyRepeat =
          previousPress !== null &&
          previousPress.target === press.target &&
          press.timeStamp >= previousPress.timeStamp &&
          press.timeStamp - previousPress.timeStamp <= DOUBLE_PRESS_MAX_DELAY_MS &&
          Math.abs(press.x - previousPress.x) <= DOUBLE_PRESS_MAX_DISTANCE_PX &&
          Math.abs(press.y - previousPress.y) <= DOUBLE_PRESS_MAX_DISTANCE_PX;
        const isDoublePress = event.detail === 2 || isNearbyRepeat;
        lastDragPressRef.current = isDoublePress ? null : press;
        if (isDoublePress) {
          if (typeof win.toggleMaximize === "function") await win.toggleMaximize();
          return;
        }
        beginDrag();
        const signal = dragListeners.signal;
        window.addEventListener("pointerup", releaseAfterDrag, {
          once: true,
          capture: true,
          signal,
        });
        window.addEventListener("pointercancel", releaseAfterDrag, {
          once: true,
          capture: true,
          signal,
        });
        window.addEventListener("mouseup", releaseAfterDrag, { once: true, capture: true, signal });
        window.addEventListener("blur", releaseAfterDrag, { once: true, signal });
        dragTimerRef.current = window.setTimeout(releaseAfterDrag, 10000);
        if (typeof win.startDragging === "function") await win.startDragging();
      } catch (_) {
        releaseAfterDrag();
      }
    },
    [frameless, releaseControlsHold, beginDrag]
  );

  useEffect(() => () => window.clearTimeout(dragTimerRef.current), []);
  return {
    controlsVisible,
    footerVisible,
    showFooter,
    hideFooterLater,
    leaveWindow,
    showControls,
    hideControlsLater,
    hideControlsNow,
    toggleControls,
    holdControls,
    holdSourceSelector,
    releaseControlsHold,
    handleWindowDrag,
  };
}
