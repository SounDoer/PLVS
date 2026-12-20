import { createContext, useCallback, useContext, useMemo } from "react";
import { usePresets } from "./usePresets.js";
import { useLoudnessProfile } from "./LoudnessProfileContext.jsx";
import { useSceneGuard } from "./SceneGuardContext.jsx";
import { syncSurfaceOpacityWindowShadow } from "./useSurfaceOpacityWindowShadow.js";
import { useAppSettings } from "../settings/SettingsContext.jsx";
import { useDock } from "../dock/DockContext.jsx";
import { useMeterDisplayState, useMeterRuntime } from "../runtime/MeterRuntimeContext.jsx";
import { reportSceneOperationError } from "../lib/sceneOperationNotice.js";
import { SCENE_OPERATIONS, sceneOperationUnavailableReason } from "../lib/sceneOperations.js";

const PresetsContext = createContext(
  /** @type {import("./usePresets.js").PresetsApi | null} */ (null)
);

/**
 * The preset library and the hand-off that applies a preset's Dock state.
 *
 * Enclosed by everything a preset captures or replaces -- workspace, view settings, Dock, loudness
 * profile -- and by the scene guard, so Apply, Save and Update are refused in the business function
 * whichever entry point calls them.
 */
export function PresetsProvider({ children }) {
  const { sourceMode } = useMeterRuntime();
  const { clearNotice, raiseNotice, setSelectedOffset } = useMeterDisplayState();
  const { activeBlockingEditors, assertSceneOperationAllowed } = useSceneGuard();
  const loudnessProfile = useLoudnessProfile();
  const {
    windowPinned: pinned,
    setWindowPinned: setPinnedStored,
    focusView,
    panelPresentation,
    setPanelPresentation,
    setFocusView,
    surfaceOpacity,
    setSurfaceOpacity: setSurfaceOpacityStored,
    glassEnabled,
    setGlassEnabled: setGlassEnabledStored,
    dockSurfaceOpacity,
    setDockSurfaceOpacity,
  } = useAppSettings();
  const {
    dockEnabled,
    dockEdge,
    dockMonitor,
    dockHeight,
    reserveSpace,
    aboveFullScreen,
    enterDockMode,
    setReserveSpace,
    setAboveFullScreen,
    resizeDockHeight,
    exitDockRestoringAttributes,
    layout: dockLayout,
  } = useDock();

  // Preset apply hand-off: dock geometry is Rust-owned, so a preset's dock
  // state is applied via enter/exit dock rather than window bounds. Left
  // uncaught here on purpose — usePresets.apply wraps this call and clears
  // activeId on failure (mirroring its existing applyWindowBounds handling).
  const applyDockPreset = useCallback(
    async (presetDock, normalWindow = {}) => {
      clearNotice();
      const { transition, fromDock } = normalWindow;
      const from = fromDock ?? {
        enabled: dockEnabled,
        edge: dockEdge,
        monitor: dockMonitor,
        reserveSpace,
        aboveFullScreen,
        height: dockHeight,
      };
      const completed = (patch) => {
        if (!transition) return true;
        transition.dock = { ...transition.dock, ...patch };
        return transition.current();
      };
      if (presetDock.enabled) {
        const requiresDockTransition =
          !from.enabled || from.edge !== presetDock.edge || from.monitor !== presetDock.monitor;
        if (requiresDockTransition) {
          const effective = await enterDockMode(
            presetDock.edge,
            presetDock.reserveSpace,
            presetDock.monitor,
            presetDock.height,
            "preset",
            presetDock.aboveFullScreen
          );
          completed(effective ?? presetDock);
        } else {
          if (presetDock.reserveSpace !== from.reserveSpace) {
            await setReserveSpace(presetDock.reserveSpace, presetDock.edge, "preset");
            if (!completed({ reserveSpace: presetDock.reserveSpace })) return false;
          }
          if (presetDock.aboveFullScreen !== from.aboveFullScreen) {
            await setAboveFullScreen(presetDock.aboveFullScreen, "preset");
            if (!completed({ aboveFullScreen: presetDock.aboveFullScreen })) return false;
          }
          if (Number.isFinite(presetDock.height) && presetDock.height !== from.height) {
            await resizeDockHeight(presetDock.height, { persist: true, origin: "preset" });
            if (!completed({ height: presetDock.height })) return false;
          }
        }
      } else if (from.enabled) {
        const result = await exitDockRestoringAttributes({
          reportError: false,
          origin: "preset",
          bounds: normalWindow.bounds,
          decorations: normalWindow.focusView
            ? !(normalWindow.focusView.autoHideControls || normalWindow.focusView.borderless)
            : undefined,
          alwaysOnTop: typeof normalWindow.pinned === "boolean" ? normalWindow.pinned : undefined,
        });
        if (!result.ok) throw result.error;
        completed({ enabled: false });
        return true;
      }
      return false;
    },
    [
      clearNotice,
      enterDockMode,
      dockEnabled,
      dockEdge,
      dockMonitor,
      dockHeight,
      exitDockRestoringAttributes,
      reserveSpace,
      aboveFullScreen,
      resizeDockHeight,
      setReserveSpace,
      setAboveFullScreen,
    ]
  );

  const commitDockLayout = useCallback(
    (layout) => {
      dockLayout.setPanels(layout);
      setSelectedOffset(-1);
    },
    [dockLayout, setSelectedOffset]
  );

  const onPresetApplyError = useCallback(
    (error) => {
      reportSceneOperationError(
        raiseNotice,
        error,
        "Preset Apply Failed",
        "Some settings may already be in effect. Check the panel layout, window position and Dock mode before applying the preset again.",
        "preset"
      );
    },
    [raiseNotice]
  );

  // Stable identity: an inline literal would churn captureSnapshot (and the
  // memoized presets API) on every render.
  const presetDockState = useMemo(
    () => ({
      enabled: dockEnabled,
      edge: dockEdge,
      monitor: dockMonitor,
      reserveSpace,
      aboveFullScreen,
      surfaceOpacity: dockSurfaceOpacity,
      height: dockHeight,
      panelsById: dockLayout.panelsById,
      panelOrder: dockLayout.panelOrder,
      panelSizesById: dockLayout.panelSizesById,
      controlsByPanelId: dockLayout.controlsByPanelId,
    }),
    [
      dockEnabled,
      dockEdge,
      dockMonitor,
      dockHeight,
      dockLayout.controlsByPanelId,
      dockLayout.panelOrder,
      dockLayout.panelSizesById,
      dockLayout.panelsById,
      reserveSpace,
      aboveFullScreen,
      dockSurfaceOpacity,
    ]
  );

  const presets = usePresets({
    windowPinned: pinned,
    setWindowPinned: setPinnedStored,
    focusView,
    panelPresentation,
    setPanelPresentation,
    setFocusView,
    surfaceOpacity,
    setSurfaceOpacity: setSurfaceOpacityStored,
    glassEnabled,
    setGlassEnabled: setGlassEnabledStored,
    setDockSurfaceOpacity,
    dock: presetDockState,
    applyDockPreset,
    commitDockLayout,
    applySurfaceOpacity: syncSurfaceOpacityWindowShadow,
    dockPresetUnavailableReason: (presetDock) =>
      presetDock.enabled
        ? sceneOperationUnavailableReason(SCENE_OPERATIONS.dockEnter, { sourceMode })
        : null,
    onApplyError: onPresetApplyError,
    snapshotLoudnessProfile: loudnessProfile.snapshotForPreset,
    applyLoudnessProfileSnapshot: loudnessProfile.applyPresetSnapshot,
    normalizeLoudnessProfileActive: loudnessProfile.normalizePresetSelection,
    assertSceneOperationAllowed,
    blockingEditors: activeBlockingEditors,
  });

  return <PresetsContext.Provider value={presets}>{children}</PresetsContext.Provider>;
}

/// Named for what it returns: `usePresets` is the owner hook this provider mounts.
export function usePresetLibrary() {
  const presets = useContext(PresetsContext);
  if (!presets) throw new Error("usePresetLibrary must be used inside PresetsProvider");
  return presets;
}
