import { normalizePanelPresentation } from "../lib/panelPresentation.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { applyWindowBounds, currentWindowBounds, resolveWindowBounds } from "../ipc/commands.js";
import { isTauri } from "../ipc/env.js";
import { onWindowBoundsChanged, onWindowDisplaysChanged } from "../ipc/events.js";
import { setWindowDecorations } from "./useFocusViewWindow.js";
import { DEFAULT_FOCUS_VIEW, normalizeFocusView } from "../lib/focusView.js";
import { hasKnownModulesOnly } from "../workspace/panelInstances.js";
import { normalizePanelControlsById } from "../workspace/panelControlInstances.js";
import { normalizePinnedPanelsById } from "../workspace/reducer.js";
import { presetWorkspaceView } from "../lib/presetWorkspaceView.js";
import { presetsStore, workspaceStore } from "../persistence/index.js";
import { starterItemsSeeded, markStarterItemsSeeded } from "../persistence/starterItemsSeed.js";
import { SCENE_OPERATIONS, SceneOperationUnavailableError } from "../lib/sceneOperations.js";
import { useWorkspaceStore } from "../workspace/WorkspaceContext.jsx";
import { normalizeAxisViewportsState } from "../workspace/axisViewports.js";
import { DEFAULT_PRESET_NAME } from "../lib/defaultPreset.js";
import { presetDiverges, sameValue } from "../lib/presetDivergence.js";
import { isWindows, isDockReserveSpaceSupported } from "../lib/platform.js";
import { normalizeSurfaceOpacity } from "../settings/defaults.js";
import { randomUuid } from "../lib/randomUuid.js";

const EMPTY_PRESETS = { list: [], activeId: null };

function clone(value) {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function presetApplyError(error, stage) {
  const failure = error instanceof Error ? error : new Error(error?.message || String(error));
  return Object.assign(failure, { stage });
}

/// The Presets state as the app renders it, which is not the stored record verbatim: Presets
/// built from modules this build does not know are hidden, an `activeId` naming none of the rest
/// is no selection. Whether the active one is modified is not stored: `usePresets` derives it.
export function normalizePresets(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return EMPTY_PRESETS;
  const list = (Array.isArray(raw.list) ? raw.list : []).filter(hasKnownModulesOnly);
  const rawActiveId = typeof raw.activeId === "string" ? raw.activeId : null;
  const activeId = list.some((preset) => preset.id === rawActiveId) ? rawActiveId : null;
  return { list, activeId };
}

// Local edits compare against the effective scene. Peer edits compare against
// the Library version we applied, even if a resource fallback changed the scene.
function readSelection() {
  const raw = presetsStore.read();
  const normalized = normalizePresets(raw);
  const saved = normalized.list.find((p) => p.id === normalized.activeId) ?? null;
  const applied =
    saved && raw.appliedPreset?.id === saved.id && hasKnownModulesOnly(raw.appliedPreset)
      ? raw.appliedPreset
      : saved;
  const source =
    applied && raw.appliedPresetSource?.id === applied.id ? raw.appliedPresetSource : applied;
  return { ...normalized, applied, source, saved };
}

function matchesSettings(a, b) {
  return a === b || Boolean(a && b && sameValue({ ...a, name: b.name }, b));
}

// During a native transition React can observe either the old value or a
// completed step. Layout and appearance are never written by those steps.
function samePlacement(a, b) {
  return (
    a === b ||
    Boolean(
      a && b && ["x", "y", "width", "height", "isMaximized"].every((key) => a[key] === b[key])
    )
  );
}

const dockGeometry = ["enabled", "edge", "monitor", "reserveSpace", "aboveFullScreen", "height"];
function unchangedScene(before, current, nativeDock) {
  const dock = { ...current.dock };
  for (const key of dockGeometry) {
    if (dock[key] === nativeDock?.[key]) dock[key] = before.dock[key];
  }
  return sameValue({ ...current, dock }, before);
}

/// First run: no workspace has been stored, the library holds no preset, and the installation has
/// not settled this before. The first-run scene is then saved as the "PLVS Default" preset, so a new
/// user has a named way back to it. An existing user always has a stored workspace; a new
/// workspace opened later is covered by the settled marker, so deleting the preset is final until
/// Reset PLVS to Default.
function isFirstRun() {
  return (
    !starterItemsSeeded() &&
    workspaceStore.read().tree === undefined &&
    normalizePresets(presetsStore.read()).list.length === 0
  );
}

async function readWindowBounds() {
  if (!isTauri()) return undefined;
  try {
    return await currentWindowBounds();
  } catch (_) {
    return undefined;
  }
}

async function resolvePresetWindowBounds(preset) {
  if (!preset?.windowBounds || preset.dock?.enabled === true) return undefined;
  if (!isTauri()) return preset.windowBounds;
  return resolveWindowBounds(preset.windowBounds);
}

/**
 * What `usePresets` hands out: the list, which preset is active and whether it has drifted, and
 * the operations on them. Everything that shows or drives presets takes this.
 * @typedef {ReturnType<typeof usePresets>} PresetsApi
 */

/**
 * The read-only part of {@link PresetsApi}, for callers that only report it.
 * @typedef {{
 *   list?: { id: string, name: string }[],
 *   activeId?: string | null,
 *   dirty?: boolean,
 *   blocked?: boolean,
 * }} PresetsSummary
 */

/**
 * What a surface needs to list presets and apply one: the tray menu takes exactly this, and
 * falls back to an empty one before the app has handed it the real thing.
 * @typedef {{
 *   list: { id: string, name: string }[],
 *   activeId: string | null,
 *   dirty?: boolean,
 *   blocked?: boolean,
 *   apply: (id: string) => void | Promise<unknown>,
 * }} PresetsMenu
 */

/**
 * What the Presets popover needs on top of the menu: the operations that change the list.
 * @typedef {PresetsMenu & {
 *   save: (name: string) => unknown,
 *   conflictToken?: string | null,
 *   update: (id: string, confirmation?: string | null) => unknown,
 *   rename: (id: string, name: string) => unknown,
 *   remove: (id: string) => unknown,
 *   reorder?: (ids: string[]) => unknown,
 * }} PresetsEditor
 */

/**
 * @param {{
 *   windowPinned?: boolean,
 *   setWindowPinned?: (...args: any[]) => any,
 *   panelPresentation?: import("../lib/panelPresentation.js").PanelPresentation,
 *   setPanelPresentation?: (...args: any[]) => any,
 *   focusView?: import("../lib/focusView.js").FocusView,
 *   setFocusView?: (...args: any[]) => any,
 *   surfaceOpacity?: number,
 *   setSurfaceOpacity?: (...args: any[]) => any,
 *   glassEnabled?: boolean,
 *   setGlassEnabled?: (...args: any[]) => any,
 *   setDockSurfaceOpacity?: (value: number) => any,
 *   dock?: import("../workspace/types.js").DockScene,
 *   commitDockLayout?: (dock: any) => void,
 *   applyDockPreset?: (...args: any[]) => any,
 *   applySurfaceOpacity?: (...args: any[]) => any,
 *   dockPresetUnavailableReason?: (...args: any[]) => any,
 *   onApplyError?: (...args: any[]) => any,
 *   snapshotLoudnessProfile?: (...args: any[]) => any,
 *   applyLoudnessProfileSnapshot?: (...args: any[]) => any,
 *   normalizeLoudnessProfileActive?: (raw: unknown) => string,
 *   assertSceneOperationAllowed?: (...args: any[]) => any,
 *   blockingEditors?: any,
 * }} [options]
 */
export function usePresets({
  windowPinned = false,
  setWindowPinned = () => {},
  panelPresentation,
  setPanelPresentation = () => {},
  focusView = DEFAULT_FOCUS_VIEW,
  setFocusView = () => {},
  surfaceOpacity = 100,
  setSurfaceOpacity = () => {},
  glassEnabled = false,
  setGlassEnabled = () => {},
  setDockSurfaceOpacity = () => {},
  dock = {
    enabled: false,
    edge: "bottom",
    monitor: null,
    reserveSpace: false,
    height: 72,
    panelsById: {},
    panelOrder: [],
    panelSizesById: {},
    controlsByPanelId: undefined,
  },
  applyDockPreset = async () => {},
  commitDockLayout = () => {},
  applySurfaceOpacity = async () => false,
  // Returns the reason the preset's dock cannot be honoured, or null. A reason refuses the whole
  // apply before anything moves; a platform that simply has no dock is not one -- `applyDockPreset`
  // drops the dock and applies the rest.
  dockPresetUnavailableReason = () => null,
  onApplyError = () => {},
  // Which Loudness Profile was active, never the library itself -- the same way a view snapshot
  // records the active theme rather than every theme.
  snapshotLoudnessProfile = () => ({}),
  applyLoudnessProfileSnapshot = () => {},
  // The selection applying a stored one leaves behind, given the library as it is now. Without it the
  // modified state does not compare the Loudness Profile.
  normalizeLoudnessProfileActive = undefined,
  // Apply, Save and Update are scene operations: the first replaces the scene, the other two
  // capture it. All three are refused while a draft-style editor is open, and refused here rather
  // than in the popover so the dock, the tray and Agent Control get the same answer. Throws a
  // SceneOperationBlockedError; see `lib/sceneOperations.js`.
  assertSceneOperationAllowed = () => {},
  blockingEditors = [],
} = {}) {
  const { state: workspaceState, setView } = useWorkspaceStore();
  const [presets, setPresets] = useState(readSelection);
  const applyingFailureCommitRef = useRef(null);
  // The bounds Rust last persisted, which already leave out minimised and docked windows. Undefined
  // outside Tauri, where bounds are not compared.
  // Published positions can arrive before React renders. Remember an independent
  // move even when the preset's own final bounds event subsequently overtakes it.
  const moving = useRef(null);
  const [windowBounds, setWindowBounds] = useState(undefined);
  const [displayVersion, setDisplayVersion] = useState(0);

  useEffect(() => {
    applyingFailureCommitRef.current?.();
    applyingFailureCommitRef.current = null;
  }, [presets]);

  useEffect(() => () => applyingFailureCommitRef.current?.(), []);

  useEffect(
    () =>
      presetsStore.subscribe(() => {
        setPresets(readSelection());
      }),
    []
  );

  const write = useCallback((next, applied = null, source = null) => {
    if (Object.hasOwn(next, "activeId")) {
      const list = next.list ?? presetsStore.read().list ?? [];
      const saved = list.find((p) => p.id === next.activeId);
      next = {
        ...next,
        activeId: saved?.id ?? null,
        appliedPreset: saved ? (applied ?? saved) : null,
        appliedPresetSource: saved && source && !matchesSettings(source, applied) ? source : null,
      };
    }
    presetsStore.patch(next);
    setPresets(readSelection());
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    const subscription = onWindowDisplaysChanged(() => setDisplayVersion((version) => version + 1));
    return () => {
      void subscription.then((unsubscribe) => unsubscribe());
    };
  }, []);

  const clearActive = useCallback(() => {
    write({ activeId: null });
  }, [write]);

  useEffect(() => {
    if (!isTauri()) return undefined;
    let disposed = false;
    let unlisten = null;
    let heardEvent = false;
    onWindowBoundsChanged((bounds) => {
      heardEvent = true;
      const operation = moving.current;
      if (
        bounds &&
        operation &&
        !samePlacement(bounds, operation.expected) &&
        !samePlacement(bounds, operation.start)
      )
        operation.local = bounds;
      if (bounds) setWindowBounds(bounds);
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    readWindowBounds().then((bounds) => {
      if (!disposed && !heardEvent && bounds) setWindowBounds(bounds);
    });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, []);

  // Everything a snapshot captures except window bounds, which are only known asynchronously.
  // Uncloned: Save and Update clone it, and the modified state only reads it.
  const scene = useMemo(
    () => ({
      tree: workspaceState.tree,
      panelsById: workspaceState.panelsById,
      panelOrder: workspaceState.panelOrder,
      panelControlsById: normalizePanelControlsById(
        workspaceState.panelsById,
        workspaceState.panelControlsById
      ),
      pinnedPanelsById: normalizePinnedPanelsById(
        workspaceState.panelsById,
        workspaceState.pinnedPanelsById
      ),
      axisViewports: normalizeAxisViewportsState(workspaceState.axisViewports),
      windowPinned: windowPinned === true,
      focusView: normalizeFocusView(focusView),
      panelPresentation: normalizePanelPresentation(panelPresentation, focusView),
      surfaceOpacity,
      glassEnabled,
      dock: {
        enabled: dock.enabled === true,
        edge: dock.edge === "top" ? "top" : "bottom",
        monitor: typeof dock.monitor === "string" ? dock.monitor : null,
        reserveSpace: dock.reserveSpace === true,
        aboveFullScreen: dock.aboveFullScreen !== false,
        surfaceOpacity: normalizeSurfaceOpacity(dock.surfaceOpacity),
        height: Number.isFinite(dock.height) ? dock.height : 72,
        panelsById: dock.panelsById ?? {},
        panelOrder: Array.isArray(dock.panelOrder) ? dock.panelOrder : [],
        panelSizesById: dock.panelSizesById ?? {},
        controlsByPanelId: dock.controlsByPanelId ?? {},
      },
      ...snapshotLoudnessProfile(),
    }),
    [
      snapshotLoudnessProfile,
      windowPinned,
      focusView,
      panelPresentation,
      surfaceOpacity,
      glassEnabled,
      dock,
      workspaceState.axisViewports,
      workspaceState.panelControlsById,
      workspaceState.panelOrder,
      workspaceState.panelsById,
      workspaceState.pinnedPanelsById,
      workspaceState.tree,
    ]
  );

  const applyingPresetRef = useRef(false);
  const applicationRevision = useRef(0);
  const capturedAt = useRef(new WeakMap());
  const assertCaptureCurrent = useCallback((revision = applicationRevision.current) => {
    if (applyingPresetRef.current || revision !== applicationRevision.current)
      throw new SceneOperationUnavailableError(SCENE_OPERATIONS.presetApply, "alreadyApplying");
  }, []);
  const captureSnapshot = useCallback(async () => {
    const revision = applicationRevision.current;
    assertCaptureCurrent(revision);
    const bounds = await readWindowBounds();
    assertCaptureCurrent(revision);
    const snapshot = clone(scene);
    if (bounds) snapshot.windowBounds = bounds;
    // Agent Control can separate capture and commit. Never serialize this
    // process-local version into the shared Library or an exported Preset.
    capturedAt.current.set(snapshot, revision);
    return snapshot;
  }, [scene, assertCaptureCurrent]);

  const { applied: activePreset, source, saved } = presets;
  useEffect(() => {
    const raw = presetsStore.read();
    if (
      raw.activeId &&
      raw.activeId === presets.activeId &&
      activePreset &&
      raw.appliedPreset?.id !== raw.activeId
    ) {
      presetsStore.patch({ appliedPreset: activePreset, appliedPresetSource: null });
    } else if (raw.activeId && !presets.activeId && !raw.list?.some((p) => p.id === raw.activeId)) {
      presetsStore.patch({ activeId: null, appliedPreset: null, appliedPresetSource: null });
    }
  }, [activePreset, presets.activeId]);
  const [resolvedWindow, setResolvedWindow] = useState(null);
  useEffect(() => {
    if (!activePreset?.windowBounds || activePreset.dock?.enabled || dock.enabled) return;
    let cancelled = false;
    void resolvePresetWindowBounds(activePreset)
      .then((bounds) => {
        if (!cancelled) setResolvedWindow({ preset: activePreset, bounds });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activePreset, displayVersion, dock.enabled, windowBounds]);
  const resolvedWindowBounds =
    resolvedWindow?.preset === activePreset ? resolvedWindow.bounds : activePreset?.windowBounds;
  const dirty = useMemo(
    () =>
      activePreset !== null &&
      presetDiverges(
        activePreset,
        { ...scene, windowBounds },
        {
          dockReserveSpaceSupported: isDockReserveSpaceSupported(),
          dockAboveFullScreenSupported: isWindows(),
          normalizeLoudnessProfileActive,
          resolvedWindowBounds,
        }
      ),
    [activePreset, normalizeLoudnessProfileActive, resolvedWindowBounds, scene, windowBounds]
  );

  const saveSnapshot = useCallback(
    (name, snapshot) => {
      assertCaptureCurrent(capturedAt.current.get(snapshot));
      const trimmed = String(name ?? "").trim();
      if (!trimmed) return null;
      const preset = {
        id: `preset-${randomUuid()}`,
        name: trimmed,
        ...snapshot,
      };
      const current = normalizePresets(presetsStore.read());
      write({ list: [...current.list, preset], activeId: preset.id });
      return preset;
    },
    [write, assertCaptureCurrent]
  );

  // Decided during the first render: the workspace provider stores its state right after mount,
  // which would make every later read look like an existing installation.
  const [seedDefaultPreset] = useState(isFirstRun);
  const defaultPresetSeededRef = useRef(false);
  useEffect(() => {
    if (defaultPresetSeededRef.current) return;
    defaultPresetSeededRef.current = true;
    if (seedDefaultPreset) {
      captureSnapshot()
        .then((snapshot) => saveSnapshot(DEFAULT_PRESET_NAME, snapshot))
        .catch(onApplyError);
    }
    // Settled either way: an installation that already existed must not be seeded later from a
    // new workspace. Losing the write to another window settling it at the same moment is fine.
    markStarterItemsSeeded().catch(() => {});
  }, [seedDefaultPreset, captureSnapshot, saveSnapshot, onApplyError]);

  const save = useCallback(
    async (name) => {
      assertSceneOperationAllowed(SCENE_OPERATIONS.presetSave);
      const trimmed = String(name ?? "").trim();
      if (!trimmed) return null;
      const snapshot = await captureSnapshot();
      assertSceneOperationAllowed(SCENE_OPERATIONS.presetSave);
      return saveSnapshot(trimmed, snapshot);
    },
    [assertSceneOperationAllowed, captureSnapshot, saveSnapshot]
  );

  const assertCanApplySnapshot = useCallback(() => {
    assertSceneOperationAllowed(SCENE_OPERATIONS.presetApply);
    if (applyingPresetRef.current) {
      throw new SceneOperationUnavailableError(SCENE_OPERATIONS.presetApply, "alreadyApplying");
    }
  }, [assertSceneOperationAllowed]);

  const preflightApplySnapshot = useCallback(
    (id, { presetOverride = null } = {}) => {
      assertCanApplySnapshot();
      const current = normalizePresets(presetsStore.read());
      const savedPreset = current.list.find((p) => p.id === id);
      const preset = presetOverride?.id === id ? presetOverride : savedPreset;
      if (!preset) return null;
      const presetDock = {
        enabled: preset.dock?.enabled === true,
        edge: preset.dock?.edge === "top" ? "top" : "bottom",
        monitor: typeof preset.dock?.monitor === "string" ? preset.dock.monitor : null,
        reserveSpace: preset.dock?.reserveSpace === true,
        aboveFullScreen: preset.dock?.aboveFullScreen !== false,
        // A docked preset that predates the field restores an opaque strip.
        surfaceOpacity: normalizeSurfaceOpacity(preset.dock?.surfaceOpacity),
        height: Number.isFinite(preset.dock?.height) ? preset.dock.height : undefined,
        panelsById: preset.dock?.panelsById,
        panelOrder: preset.dock?.panelOrder,
        panelSizesById: preset.dock?.panelSizesById,
        controlsByPanelId: preset.dock?.controlsByPanelId,
      };
      const dockUnavailableReason = presetDock.enabled
        ? dockPresetUnavailableReason(presetDock)
        : null;
      if (dockUnavailableReason) {
        throw new SceneOperationUnavailableError(
          SCENE_OPERATIONS.presetApply,
          dockUnavailableReason
        );
      }
      return { preset, presetDock, savedPreset };
    },
    [assertCanApplySnapshot, dockPresetUnavailableReason]
  );

  // Recheck after native awaits. A newer Library save, local edit, deletion
  // or editor opened during a transition takes precedence over the old reply.
  const pendingScene = useRef(null);
  useLayoutEffect(() => {
    pendingScene.current = { scene, blocked: blockingEditors.length > 0 };
    return () => {
      pendingScene.current = null;
    };
  }, [scene, blockingEditors.length]);

  const applyPreparedSnapshot = useCallback(
    async (id, { preset, presetDock, savedPreset }, applyWorkspace, stillCurrent) => {
      const prior = scene.dock;
      const placement = { start: windowBounds, expected: null, local: null };
      if (stillCurrent && isTauri()) moving.current = placement;
      const transition = {
        dock: prior,
        current: () => !stillCurrent || (!placement.local && stillCurrent(transition.dock)),
      };
      const priorBounds =
        stillCurrent && !prior.enabled && isTauri()
          ? ((await readWindowBounds()) ?? windowBounds)
          : undefined;
      if (!transition.current()) return false;
      const targetBounds =
        stillCurrent && isTauri() ? await resolvePresetWindowBounds(preset) : null;
      if (!transition.current()) return false;
      let changedChrome = false;
      let changedBounds = false;
      let changedDock = false;
      const presetFocusView = preset.focusView ? normalizeFocusView(preset.focusView) : null;
      const presetSurfaceOpacity =
        typeof preset.surfaceOpacity === "number" ? preset.surfaceOpacity : null;
      let surfaceOpacityShadowApplied = false;
      if (
        presetSurfaceOpacity !== null &&
        (presetSurfaceOpacity === 0) !== (surfaceOpacity === 0)
      ) {
        try {
          surfaceOpacityShadowApplied = await applySurfaceOpacity(presetSurfaceOpacity);
        } catch (error) {
          throw presetApplyError(error, "window");
        }
      }
      const rollbackSurfaceOpacityShadow = async () => {
        if (!surfaceOpacityShadowApplied) return;
        try {
          await applySurfaceOpacity(pendingScene.current?.scene.surfaceOpacity ?? surfaceOpacity);
        } catch (_) {
          // Preserve the original transition failure. The normal React effect
          // retries the persisted opacity's native state on the next boundary.
        }
      };
      const rollback = async () => {
        const latest = pendingScene.current?.scene ?? scene;
        const focus = latest.focusView;
        try {
          if (changedDock) {
            const restore = { ...prior };
            // Preserve a newer independent geometry change.
            for (const key of dockGeometry) {
              if (latest.dock[key] !== transition.dock[key]) restore[key] = latest.dock[key];
            }
            await applyDockPreset(restore, {
              fromDock: transition.dock,
              bounds: placement.local ?? priorBounds,
              focusView: focus,
              pinned: latest.windowPinned,
            });
          }
          if (changedChrome)
            await setWindowDecorations(!(focus.autoHideControls || focus.borderless));
          const restoreBounds = placement.local ?? priorBounds;
          if ((changedBounds || changedChrome) && restoreBounds)
            await applyWindowBounds(restoreBounds);
        } finally {
          await rollbackSurfaceOpacityShadow();
        }
        return false;
      };
      if (!transition.current()) return rollback();
      let windowBoundsAppliedByDockExit;

      try {
        if (prior.enabled && !presetDock.enabled) placement.expected = targetBounds;
        windowBoundsAppliedByDockExit = await applyDockPreset(presetDock, {
          bounds: preset.windowBounds,
          focusView: presetFocusView ?? undefined,
          pinned: preset.windowPinned,
          ...(stillCurrent ? { transition } : {}),
        });
        if (transition.dock === prior) transition.dock = presetDock;
        changedDock = prior.enabled || presetDock.enabled;
      } catch (error) {
        changedDock = transition.dock !== prior;
        if (stillCurrent) await rollback();
        else await rollbackSurfaceOpacityShadow();
        if (!transition.current()) return false;
        throw presetApplyError(error, "dock");
      }
      if (!transition.current()) return rollback();
      if (
        !presetDock.enabled &&
        preset.windowBounds &&
        !windowBoundsAppliedByDockExit &&
        isTauri()
      ) {
        const previousDecorations = !(focusView.autoHideControls || focusView.borderless);
        const nextDecorations =
          presetFocusView && !(presetFocusView.autoHideControls || presetFocusView.borderless);
        try {
          // Chrome before geometry. windowBounds pairs an outer position with an
          // inner size, so the frame must already match the preset's when the
          // bounds land. setFocusView below only schedules the change — it runs in
          // useFocusViewWindow's effect, after this await chain — and Windows keeps
          // the outer rect when decorations drop, handing the title bar area back
          // to the client and growing the window by that much. The dock path
          // already gets this right by passing decorations into exit_dock.
          if (presetFocusView) {
            changedChrome = nextDecorations !== previousDecorations;
            await setWindowDecorations(nextDecorations);
            if (!transition.current()) return rollback();
          }
          placement.expected = targetBounds;
          changedBounds = true;
          await applyWindowBounds(preset.windowBounds);
        } catch (error) {
          if (stillCurrent) {
            await rollback();
            if (!transition.current()) return false;
            throw presetApplyError(error, "window");
          }
          if (presetFocusView && nextDecorations !== previousDecorations) {
            // The native decoration can already have changed when chrome synchronization fails.
            await setWindowDecorations(previousDecorations).catch(() => {});
          }
          await rollbackSurfaceOpacityShadow();
          throw presetApplyError(error, "window");
        }
      }
      if (!transition.current()) return rollback();
      try {
        assertSceneOperationAllowed(SCENE_OPERATIONS.presetApply);
      } catch (error) {
        if (stillCurrent) await rollback();
        else await rollbackSurfaceOpacityShadow();
        // Native window operations may have completed while an editor was opening.
        throw presetApplyError(error, "scene");
      }

      applyLoudnessProfileSnapshot(preset);
      if (presetDock.enabled) commitDockLayout(presetDock);
      if (applyWorkspace) {
        setView(presetWorkspaceView(preset));
      }
      if (typeof preset.windowPinned === "boolean") {
        setWindowPinned(preset.windowPinned);
      }
      if (presetFocusView) {
        setFocusView(presetFocusView);
      }
      // A preset that captured neither leaves presentation alone, as it always left Focus View.
      if (preset.panelPresentation || presetFocusView) {
        const presentation = normalizePanelPresentation(preset.panelPresentation, presetFocusView);
        if (!presetDock.enabled)
          presentation.dock = normalizePanelPresentation(panelPresentation, focusView).dock;
        setPanelPresentation(presentation);
      }
      if (typeof preset.surfaceOpacity === "number") {
        setSurfaceOpacity(preset.surfaceOpacity);
      }
      if (typeof preset.glassEnabled === "boolean") {
        setGlassEnabled(preset.glassEnabled);
      }
      // Like the strip's layout, a preset that does not dock leaves the Dock's look alone.
      if (presetDock.enabled) setDockSurfaceOpacity(presetDock.surfaceOpacity);
      write({ activeId: id }, preset, savedPreset);
      return true;
    },
    [
      setView,
      setWindowPinned,
      setFocusView,
      setPanelPresentation,
      panelPresentation,
      focusView,
      setSurfaceOpacity,
      setGlassEnabled,
      setDockSurfaceOpacity,
      applyDockPreset,
      commitDockLayout,
      assertSceneOperationAllowed,
      applySurfaceOpacity,
      surfaceOpacity,
      applyLoudnessProfileSnapshot,
      scene,
      windowBounds,
      write,
    ]
  );

  const applySnapshot = useCallback(
    async (
      id,
      {
        applyWorkspace = true,
        presetOverride = null,
        awaitFailureCommit = false,
        stillCurrent = null,
      } = {}
    ) => {
      const preflight = preflightApplySnapshot(id, { presetOverride });
      if (!preflight) return false;
      applyingPresetRef.current = true;
      applicationRevision.current += 1;
      try {
        return await applyPreparedSnapshot(id, preflight, applyWorkspace, stillCurrent);
      } catch (error) {
        if (stillCurrent && !stillCurrent()) throw error;
        // Report a partial application after the shell has published its actual scene.
        if (awaitFailureCommit) {
          await new Promise((resolve) => {
            applyingFailureCommitRef.current = resolve;
            write({ activeId: null });
          });
        } else {
          write({ activeId: null });
        }
        throw error;
      } finally {
        moving.current = null;
        applyingPresetRef.current = false;
      }
    },
    [applyPreparedSnapshot, preflightApplySnapshot, write]
  );

  // A Library refresh never drives native window operations. Only an explicit
  // reload of a changed Preset needs to race another save or local edits.
  const conflictToken = useMemo(
    () => (saved && !matchesSettings(source, saved) ? randomUuid() : null),
    [source, saved]
  );

  const activateSnapshot = useCallback(
    (id, presetOverride = null) => {
      assertCanApplySnapshot();
      const current = normalizePresets(presetsStore.read());
      const savedPreset = current.list.find((preset) => preset.id === id);
      if (!savedPreset) return false;
      write({ activeId: id }, presetOverride ?? savedPreset, savedPreset);
      return true;
    },
    [assertCanApplySnapshot, write]
  );

  const apply = useCallback(
    async (id) => {
      // Before `setView`, before the dock transition, before any window call: a refusal must not
      // leave half a preset applied.
      assertSceneOperationAllowed(SCENE_OPERATIONS.presetApply);
      try {
        if (id !== saved?.id || !conflictToken) return await applySnapshot(id);
        const stillCurrent = (nativeDock = scene.dock) => {
          const current = readSelection();
          const latest = pendingScene.current;
          return (
            latest &&
            !latest.blocked &&
            current.activeId === id &&
            matchesSettings(current.saved, saved) &&
            matchesSettings(current.applied, activePreset) &&
            unchangedScene(scene, latest.scene, nativeDock)
          );
        };
        return stillCurrent() && (await applySnapshot(id, { stillCurrent }));
      } catch (error) {
        onApplyError(error);
        return false;
      }
    },
    [
      applySnapshot,
      assertSceneOperationAllowed,
      onApplyError,
      saved,
      activePreset,
      conflictToken,
      scene,
    ]
  );

  const updateSnapshot = useCallback(
    (id, snapshot, confirmation = null) => {
      assertCaptureCurrent(capturedAt.current.get(snapshot));
      // Keep the version the caller saw before awaiting native bounds.
      const expected = presets.list.find((p) => p.id === id);
      const current = normalizePresets(presetsStore.read());
      const existing = current.list.find((p) => p.id === id);
      if (!existing) return null;
      const requiredConfirmation = id === saved?.id ? conflictToken : null;
      if (!sameValue(existing, expected) || confirmation !== requiredConfirmation) {
        throw new SceneOperationUnavailableError(SCENE_OPERATIONS.presetUpdate, "presetChanged");
      }
      const updated = { id, name: existing.name, ...snapshot };
      write({
        list: current.list.map((p) => (p.id === id ? updated : p)),
        activeId: id,
      });
      return updated;
    },
    [presets.list, write, assertCaptureCurrent, conflictToken, saved]
  );

  const update = useCallback(
    async (id, confirmation = null) => {
      assertSceneOperationAllowed(SCENE_OPERATIONS.presetUpdate);
      const snapshot = await captureSnapshot();
      assertSceneOperationAllowed(SCENE_OPERATIONS.presetUpdate);
      return updateSnapshot(id, snapshot, confirmation);
    },
    [assertSceneOperationAllowed, captureSnapshot, updateSnapshot]
  );

  const rename = useCallback(
    (id, name) => {
      const trimmed = String(name ?? "").trim();
      if (!trimmed) return false;
      const current = normalizePresets(presetsStore.read());
      write({
        list: current.list.map((p) => (p.id === id ? { ...p, name: trimmed } : p)),
      });
      return true;
    },
    [write]
  );

  const remove = useCallback(
    (id) => {
      const current = normalizePresets(presetsStore.read());
      write({
        list: current.list.filter((p) => p.id !== id),
        ...(current.activeId === id ? { activeId: null } : {}),
      });
    },
    [write]
  );

  const reorder = useCallback(
    (nextIds) => {
      const current = normalizePresets(presetsStore.read());
      const byId = new Map(current.list.map((p) => [p.id, p]));
      const reordered = nextIds.map((id) => byId.get(id)).filter(Boolean);
      if (reordered.length !== current.list.length) return;
      write({ list: reordered });
    },
    [write]
  );

  return useMemo(
    () => ({
      list: presets.list,
      activeId: presets.activeId,
      dirty,
      conflictToken,
      // What the popover, the dock row and the tray grey out. The refusal above is the guard;
      // this only makes it legible.
      blocked: blockingEditors.length > 0,
      save,
      apply,
      update,
      rename,
      remove,
      reorder,
      clearActive,
      captureSnapshot,
      assertSceneOperationAllowed,
      saveSnapshot,
      updateSnapshot,
      applySnapshot,
      activateSnapshot,
      preflightApplySnapshot,
      resolvePresetWindowBounds,
    }),
    [
      apply,
      applySnapshot,
      activateSnapshot,
      assertSceneOperationAllowed,
      blockingEditors,
      captureSnapshot,
      clearActive,
      dirty,
      conflictToken,
      preflightApplySnapshot,
      presets.activeId,
      presets.list,
      remove,
      reorder,
      rename,
      save,
      saveSnapshot,
      update,
      updateSnapshot,
    ]
  );
}
