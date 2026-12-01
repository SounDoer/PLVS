import { createContext, useCallback, useContext, useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { isDockSaveFailure, useDockMode } from "../hooks/useDockMode.js";
import { DOCK_DEFAULT_HEIGHT } from "./dockSizing.js";
import { useSceneGuard } from "../hooks/SceneGuardContext.jsx";
import { useAppSettings } from "../settings/SettingsContext.jsx";
import { useMeterDisplayState } from "../runtime/MeterRuntimeContext.jsx";
import { isTauri } from "../ipc/env.js";
import { noticeErrorDetails } from "../lib/errorDetails.js";
import { reportSceneOperationError } from "../lib/sceneOperationNotice.js";
import { useDockLayout } from "./useDockLayout.js";

/**
 * @typedef {ReturnType<typeof useDockMode> & {
 *   docked: boolean,
 *   layout: ReturnType<typeof useDockLayout>,
 *   exitDockRestoringAttributes: (options?: {
 *     reportError?: boolean, bounds?: any, decorations?: any, alwaysOnTop?: any, origin?: string,
 *   }) => Promise<{ ok: boolean, error: any }>,
 *   onDockChange: (edgeOrNull: string | null) => Promise<void>,
 *   resetDockLayout: () => Promise<void>,
 *   layoutIsDefault: boolean,
 *   onDockHeightChange: (height: number, options?: { persist?: boolean, cancelled?: boolean, origin?: string }) => Promise<void>,
 *   executeDockForControl: (method: string, projected: any) => Promise<any>,
 * }} DockOwner
 */
const DockContext = createContext(/** @type {DockOwner | null} */ (null));

/**
 * The Dock window form: Rust-mirrored mode, strip layout, and the transitions between forms.
 *
 * Encloses the window chrome on purpose. The chrome effects need `docked` to stand down while Rust
 * owns the strip; exit needs the user's stored pin and focus-view values, which are settings and
 * therefore available here, to restore the window.
 */
export function DockProvider({ children }) {
  const { assertSceneOperationAllowed } = useSceneGuard();
  const { focusView, windowPinned: pinned } = useAppSettings();
  const { clearNotice, raiseNotice } = useMeterDisplayState();

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let unlisten;
    void listen("dock-reservation-lost", () => {
      raiseNotice(
        "error",
        "Screen Reservation Lost",
        "Dock remains an overlay. Check Accessibility permission and the Dock display, then turn on Reserve Space again in Views.",
        { helpTopic: "dock" }
      );
    })
      .then((dispose) => {
        if (cancelled) dispose();
        else unlisten = dispose;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [raiseNotice]);

  // Dock hooks run first: `docked` suspends the always-on-top and focus-view
  // window overrides below (Rust owns strip chrome + topmost while docked),
  // and preset capture/apply reads dock state. useDockMode depends only on the
  // profile controller above, so hoisting it above useAlwaysOnTop is safe.
  //
  // Shared authoring controllers survive form changes. Their owners explicitly register Dock
  // transferability; the scene guard still refuses entry for editors without a Dock host.
  const {
    dockEnabled,
    dockEdge,
    dockMonitor,
    dockHeight,
    dockPreviewHeight,
    dockSuspended,
    dockTransitioning,
    reserveSpace,
    aboveFullScreen,
    enterDockMode,
    exitDockMode,
    setReserveSpace,
    toggleReserveSpace,
    setAboveFullScreen,
    toggleAboveFullScreen,
    resizeDockHeight,
    suspendDockMode,
    resumeDockMode,
  } = useDockMode({ assertSceneOperationAllowed });
  const dockLayout = useDockLayout();
  const docked = isTauri() && dockEnabled;

  // Dock transitions. Exit restores the user's TRUE normal-form attributes
  // (override-not-overwrite): decorations follow focusView, always-on-top follows
  // the pin toggle — dock never persists over stored settings. Every transition
  // UI entry points map IPC rejections to actionable notices so a failed click
  // handler cannot leave an unhandled rejection or stale error copy behind.
  // NOTE: there is no in-flight guard against rapid dock transitions (v1 accepts
  // this; a fast toggle spam could interleave enter/exit IPC calls).
  const exitDockRestoringAttributes = useCallback(
    async (
      /** @type {{ reportError?: boolean, bounds?: any, decorations?: any, alwaysOnTop?: any, origin?: string }} */ {
        reportError = true,
        bounds,
        decorations,
        alwaysOnTop,
        origin,
      } = {}
    ) => {
      clearNotice();
      try {
        await exitDockMode({
          decorations: decorations ?? !(focusView.autoHideControls || focusView.borderless),
          alwaysOnTop: alwaysOnTop ?? pinned === true,
          bounds,
          ...(origin ? { origin } : {}),
        });
        return { ok: true, error: null };
      } catch (error) {
        if (reportError) {
          raiseNotice(
            "error",
            isDockSaveFailure(error) ? "Window Mode Not Saved" : "Window Restore Failed",
            noticeErrorDetails(
              isDockSaveFailure(error)
                ? "The main window is open. PLVS will use the last saved window mode on restart."
                : "Choose Off in Views to restore the main window again.",
              error
            ),
            { helpTopic: "dock" }
          );
        }
        return { ok: false, error };
      }
    },
    [
      clearNotice,
      exitDockMode,
      focusView.autoHideControls,
      focusView.borderless,
      pinned,
      raiseNotice,
    ]
  );

  const onDockChange = useCallback(
    async (edgeOrNull) => {
      clearNotice();
      try {
        if (edgeOrNull) {
          await enterDockMode(edgeOrNull);
        } else await exitDockRestoringAttributes();
      } catch (error) {
        reportSceneOperationError(
          raiseNotice,
          error,
          isDockSaveFailure(error) ? "Dock Position Not Saved" : "Dock Move Failed",
          isDockSaveFailure(error)
            ? "Dock is in the new position. PLVS will use the last saved position on restart."
            : "Dock kept its previous position. Select the desired edge again.",
          "dock"
        );
      }
    },
    [clearNotice, enterDockMode, exitDockRestoringAttributes, raiseNotice]
  );

  const executeDockForControl = useCallback(
    async (/** @type {string} */ method, projected) => {
      if (method === "dock.enter") {
        const effective = await enterDockMode(
          projected.edge,
          projected.reserveSpace,
          projected.monitor,
          projected.height,
          "agentControl",
          projected.aboveFullScreen
        );
        return effective;
      }
      if (method === "dock.exit") {
        const result = await exitDockRestoringAttributes({
          reportError: false,
          origin: "agentControl",
        });
        if (!result.ok) throw result.error;
        return;
      }
      if (method === "dock.layout.reset") {
        // Reset Layout's own order: a rejected resize must not partially reset the layout.
        if (projected.height !== dockHeight) {
          await resizeDockHeight(projected.height, { persist: true });
        }
        dockLayout.resetLayout();
        return;
      }
      dockLayout.setPanels(projected);
    },
    [dockHeight, dockLayout, enterDockMode, exitDockRestoringAttributes, resizeDockHeight]
  );
  const onDockHeightChange = useCallback(
    async (height, options) => {
      clearNotice();
      try {
        await resizeDockHeight(height, options);
      } catch (error) {
        raiseNotice(
          "error",
          isDockSaveFailure(error) ? "Dock Height Not Saved" : "Dock Resize Failed",
          noticeErrorDetails(
            isDockSaveFailure(error)
              ? "Dock is at the new height. PLVS will use the last saved height on restart."
              : "Dock kept its previous height. Try resizing it again.",
            error
          ),
          { helpTopic: "dock" }
        );
      }
    },
    [clearNotice, raiseNotice, resizeDockHeight]
  );

  const resetDockLayout = useCallback(async () => {
    clearNotice();
    try {
      // Complete native geometry first: a rejected resize must not partially reset the layout.
      await resizeDockHeight(DOCK_DEFAULT_HEIGHT, { persist: true });
      dockLayout.resetLayout();
    } catch (error) {
      raiseNotice(
        "error",
        isDockSaveFailure(error) ? "Dock Height Not Saved" : "Dock Layout Reset Failed",
        noticeErrorDetails(
          isDockSaveFailure(error)
            ? "Dock is at its default height. The panels kept their layout. Try Reset Layout again."
            : "The panels kept their layout. Try Reset Layout again.",
          error
        ),
        { helpTopic: "dock" }
      );
    }
  }, [clearNotice, resizeDockHeight, dockLayout, raiseNotice]);

  return (
    <DockContext.Provider
      value={{
        dockEnabled,
        dockEdge,
        dockMonitor,
        dockHeight,
        dockPreviewHeight,
        dockSuspended,
        dockTransitioning,
        reserveSpace,
        aboveFullScreen,
        enterDockMode,
        exitDockMode,
        setReserveSpace,
        toggleReserveSpace,
        setAboveFullScreen,
        toggleAboveFullScreen,
        resizeDockHeight,
        suspendDockMode,
        resumeDockMode,
        docked,
        layout: dockLayout,
        exitDockRestoringAttributes,
        onDockChange,
        onDockHeightChange,
        resetDockLayout,
        layoutIsDefault: dockLayout.isDefault && dockHeight === DOCK_DEFAULT_HEIGHT,
        executeDockForControl,
      }}
    >
      {children}
    </DockContext.Provider>
  );
}

export function useDock() {
  const dock = useContext(DockContext);
  if (!dock) throw new Error("useDock must be used inside DockProvider");
  return dock;
}
