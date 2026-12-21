import { DELAY_MS } from "../lib/motion.js";
import { useEffect, useRef, useState } from "react";

/** Shared hover preview and click/keyboard pin behavior. */
export function usePreviewPin() {
  const [mode, setMode] = useState("closed");
  const modeRef = useRef("closed");
  const timer = useRef(null);
  const returnFocusRef = useRef(false);
  const cancelClose = () => clearTimeout(timer.current);
  const changeMode = (nextMode) => {
    cancelClose();
    returnFocusRef.current = modeRef.current === "pinned";
    modeRef.current = nextMode;
    setMode(nextMode);
  };
  const schedulePreview = () => {
    cancelClose();
    if (modeRef.current === "closed")
      timer.current = setTimeout(() => changeMode("preview"), DELAY_MS);
  };
  const scheduleClose = () => {
    cancelClose();
    timer.current = setTimeout(() => {
      if (modeRef.current !== "pinned") {
        modeRef.current = "closed";
        setMode("closed");
      }
    }, DELAY_MS);
  };
  useEffect(() => {
    // An open popover handles its own blur. Before it mounts, cancel only the pending hover.
    const cancelPendingPreview = () => {
      if (modeRef.current === "closed") clearTimeout(timer.current);
    };
    window.addEventListener("blur", cancelPendingPreview);
    return () => {
      window.removeEventListener("blur", cancelPendingPreview);
      clearTimeout(timer.current);
    };
  }, []);
  const onEscape = (event) => {
    if (event.key !== "Escape") return;
    cancelClose();
    if (modeRef.current === "closed") return;
    event.preventDefault();
    event.stopPropagation();
    changeMode("closed");
  };
  return {
    schedulePreview,
    mode,
    modeRef,
    returnFocusRef,
    cancelClose,
    changeMode,
    scheduleClose,
    onEscape,
  };
}
