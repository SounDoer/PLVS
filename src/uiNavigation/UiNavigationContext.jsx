import { declaredTargets } from "./uiTargets.js";
import { scrollUiTarget } from "./uiScroll.js";
import { flushSync } from "react-dom";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useBlockingEditors } from "../hooks/BlockingEditorsContext.jsx";
import { useUiSurfaceScopeActive } from "./uiSurfaceScope.jsx";
import { holdNavigationSurfaces } from "./navigationHold.js";
import { MCP_SETUP_COPY_TARGET } from "../agentControl/settingsSurfaceCatalog.js";
import {
  createUiNavigationState,
  createUiNavigationError,
  createUiSurfaceId,
  focusUiSurface,
  mountUiSurface,
  projectUiInspection,
  unmountUiSurface,
} from "./uiNavigationModel.js";

const UiNavigationContext = createContext(null);
const UiSurfaceRegistryContext = createContext(null);

export function UiNavigationProvider({
  children,
  displayName = "PLVS",
  windowForm = "normal",
  windowVisible = true,
  getRevision = () => null,
  settlementTimeoutMs = 3000,
}) {
  const [state, setState] = useState(createUiNavigationState);
  const [environment, setEnvironment] = useState(() => ({
    displayName,
    windowForm,
    windowVisible: windowVisible === true,
  }));
  const stateRef = useRef(state);
  stateRef.current = state;
  const countsRef = useRef(new Map());
  const targetsRef = useRef(new Map());
  const statusRef = useRef([]);
  const actionQueueRef = useRef(Promise.resolve());
  const { activeBlockingEditors, getSceneOperationBlockers } = useBlockingEditors();
  const activeBlockingEditorsRef = useRef(activeBlockingEditors);
  activeBlockingEditorsRef.current = activeBlockingEditors;
  const readBlockingEditors = useCallback(
    () => getSceneOperationBlockers?.() ?? activeBlockingEditorsRef.current,
    [getSceneOperationBlockers]
  );
  const boot = globalThis.window?.__PLVS_INITIAL_STATE__ ?? {};
  const commitState = useCallback((reduce) => {
    const next = reduce(stateRef.current);
    stateRef.current = next;
    setState(next);
    return next;
  }, []);
  const registerUiSurface = useCallback(
    (surfaceId, descriptor, actionsRef) => {
      const counts = countsRef.current;
      const current = counts.get(surfaceId);
      if (current?.removal) current.removal.cancelled = true;
      counts.set(surfaceId, {
        ...current,
        count: (current?.count ?? 0) + 1,
        actionsRef,
        yields: descriptor.yields === true,
        removal: null,
      });
      commitState((current) => mountUiSurface(current, { ...descriptor, surfaceId }));
      return () => {
        const entry = counts.get(surfaceId);
        const remaining = (entry?.count ?? 0) - 1;
        if (remaining > 0) {
          counts.set(surfaceId, { ...entry, count: remaining });
          return;
        }
        const removal = { cancelled: false };
        counts.set(surfaceId, { ...entry, count: 0, removal });
        queueMicrotask(() => {
          const latest = counts.get(surfaceId);
          if (removal.cancelled || latest?.removal !== removal || latest.count !== 0) return;
          counts.delete(surfaceId);
          commitState((currentState) => unmountUiSurface(currentState, surfaceId));
        });
      };
    },
    [commitState]
  );
  const updateUiSurface = useCallback(
    (surfaceId, descriptor) => {
      if (!countsRef.current.has(surfaceId)) return;
      commitState((current) => mountUiSurface(current, { ...descriptor, surfaceId }));
    },
    [commitState]
  );
  const reportUiStatus = useCallback((items) => {
    statusRef.current = items;
  }, []);
  // Every registration under a key, oldest first; `targetsRef` holds the newest. One panel can be
  // mounted twice at once -- in its leaf and in the Fullscreen overlay -- and when the overlay goes,
  // the leaf's registration has to come back rather than leave the key empty.
  const targetStacksRef = useRef(new Map());
  const registerUiTarget = useCallback((kind, controllerRef) => {
    const stack = targetStacksRef.current.get(kind) ?? [];
    stack.push(controllerRef);
    targetStacksRef.current.set(kind, stack);
    targetsRef.current.set(kind, controllerRef);
    return () => {
      const index = stack.lastIndexOf(controllerRef);
      if (index >= 0) stack.splice(index, 1);
      if (stack.length > 0) {
        targetsRef.current.set(kind, stack[stack.length - 1]);
      } else {
        targetStacksRef.current.delete(kind);
        targetsRef.current.delete(kind);
      }
    };
  }, []);
  const enqueueAction = useCallback((action) => {
    const pending = actionQueueRef.current.catch(() => {}).then(action);
    actionQueueRef.current = pending;
    return pending;
  }, []);
  const waitForSurfaceAbsent = useCallback(
    async (surfaceId) => {
      const deadline = Date.now() + settlementTimeoutMs;
      while (stateRef.current.surfaces.some((surface) => surface.surfaceId === surfaceId)) {
        if (Date.now() >= deadline) {
          throw createUiNavigationError("uiNotSettled", { surfaceId });
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    },
    [settlementTimeoutMs]
  );
  const waitForSurfaceChanged = useCallback(
    async (surfaceId, previousUiGeneration) => {
      const deadline = Date.now() + settlementTimeoutMs;
      while (
        stateRef.current.uiGeneration === previousUiGeneration &&
        stateRef.current.surfaces.some((surface) => surface.surfaceId === surfaceId)
      ) {
        if (Date.now() >= deadline) {
          throw createUiNavigationError("uiNotSettled", { surfaceId });
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    },
    [settlementTimeoutMs]
  );
  const closeSurface = useCallback(
    ({ surfaceId, expectedRevision, expectedUiGeneration }) =>
      enqueueAction(async () => {
        const currentRevision = getRevision();
        if (Number.isSafeInteger(currentRevision) && expectedRevision !== currentRevision) {
          throw Object.assign(new Error("The Agent Control revision changed."), {
            reason: "revisionConflict",
            details: { expectedRevision, currentRevision },
          });
        }
        const currentState = stateRef.current;
        if (expectedUiGeneration !== currentState.uiGeneration) {
          throw createUiNavigationError("uiGenerationConflict", {
            expectedUiGeneration,
            currentUiGeneration: currentState.uiGeneration,
          });
        }
        const surface = currentState.surfaces.find(
          (candidate) => candidate.surfaceId === surfaceId
        );
        const entry = countsRef.current.get(surfaceId);
        if (!surface || !entry) {
          throw createUiNavigationError("uiSurfaceNotFound", { surfaceId });
        }
        if (entry.actionPending) {
          throw createUiNavigationError("uiBusy", { surfaceId, kind: surface.kind });
        }
        if (!surface.supportedActions.includes("close") || !entry.actionsRef.current.close) {
          throw createUiNavigationError("uiActionUnavailable", {
            surfaceId,
            kind: surface.kind,
            action: "close",
          });
        }
        entry.actionPending = true;
        try {
          await entry.actionsRef.current.close();
          await waitForSurfaceAbsent(surfaceId);
        } catch (error) {
          const currentEntry = countsRef.current.get(surfaceId);
          if (currentEntry) currentEntry.actionPending = false;
          throw error;
        }
        return {
          changed: true,
          action: "ui.close",
          revision: getRevision(),
          uiGeneration: stateRef.current.uiGeneration,
          surface,
        };
      }),
    [enqueueAction, getRevision, waitForSurfaceAbsent]
  );
  const cancelSurface = useCallback(
    ({ surfaceId, expectedRevision, expectedUiGeneration }) =>
      enqueueAction(async () => {
        const currentRevision = getRevision();
        if (Number.isSafeInteger(currentRevision) && expectedRevision !== currentRevision) {
          throw Object.assign(new Error("The Agent Control revision changed."), {
            reason: "revisionConflict",
            details: { expectedRevision, currentRevision },
          });
        }
        const currentState = stateRef.current;
        if (expectedUiGeneration !== currentState.uiGeneration) {
          throw createUiNavigationError("uiGenerationConflict", {
            expectedUiGeneration,
            currentUiGeneration: currentState.uiGeneration,
          });
        }
        const surface = currentState.surfaces.find(
          (candidate) => candidate.surfaceId === surfaceId
        );
        const entry = countsRef.current.get(surfaceId);
        if (!surface || !entry) {
          throw createUiNavigationError("uiSurfaceNotFound", { surfaceId });
        }
        if (entry.actionPending) {
          throw createUiNavigationError("uiBusy", { surfaceId, kind: surface.kind });
        }
        if (!surface.supportedActions.includes("cancel") || !entry.actionsRef.current.cancel) {
          throw createUiNavigationError("uiActionUnavailable", {
            surfaceId,
            kind: surface.kind,
            action: "cancel",
          });
        }
        entry.actionPending = true;
        try {
          await entry.actionsRef.current.cancel();
          await waitForSurfaceChanged(surfaceId, currentState.uiGeneration);
          const currentEntry = countsRef.current.get(surfaceId);
          if (currentEntry) currentEntry.actionPending = false;
        } catch (error) {
          const currentEntry = countsRef.current.get(surfaceId);
          if (currentEntry) currentEntry.actionPending = false;
          throw error;
        }
        return {
          changed: true,
          action: "ui.cancel",
          revision: getRevision(),
          uiGeneration: stateRef.current.uiGeneration,
          surface,
        };
      }),
    [enqueueAction, getRevision, waitForSurfaceChanged]
  );
  const decideSurface = useCallback(
    ({
      surfaceId,
      choice,
      expectedRevision,
      expectedUiGeneration,
      dryRun = false,
      delivered = false,
    }) =>
      enqueueAction(async () => {
        const currentRevision = getRevision();
        if (Number.isSafeInteger(currentRevision) && expectedRevision !== currentRevision) {
          throw Object.assign(new Error("The Agent Control revision changed."), {
            reason: "revisionConflict",
            details: { expectedRevision, currentRevision },
          });
        }
        const { uiGeneration, surfaces } = stateRef.current;
        if (expectedUiGeneration !== uiGeneration) {
          throw createUiNavigationError("uiGenerationConflict", {
            expectedUiGeneration,
            currentUiGeneration: uiGeneration,
          });
        }
        const surface = surfaces.find((candidate) => candidate.surfaceId === surfaceId);
        const entry = countsRef.current.get(surfaceId);
        if (!surface || !entry?.count) {
          throw createUiNavigationError("uiSurfaceNotFound", { surfaceId });
        }
        const details = { surfaceId, kind: surface.kind, action: choice };
        const top = [...surfaces]
          .reverse()
          .find(
            (candidate) =>
              candidate.kind !== "status" && !countsRef.current.get(candidate.surfaceId)?.yields
          );
        if (top?.surfaceId !== surfaceId) throw createUiNavigationError("uiConflict", details);
        if (surface.busy || entry.actionPending) throw createUiNavigationError("uiBusy", details);
        const selected = entry.actionsRef.current.choices?.find((option) => option.id === choice);
        if (!selected || selected.disabled || (dryRun && !selected.preview)) {
          throw createUiNavigationError("uiActionUnavailable", details);
        }
        const result = { surfaceId, choice, changed: !dryRun };
        if (dryRun) return { ...result, dryRun: true, preview: await selected.preview() };

        if (selected.afterDelivery && !delivered) {
          return {
            ...result,
            accepted: true,
            afterResponse: () =>
              decideSurface({
                surfaceId,
                choice,
                expectedRevision,
                expectedUiGeneration,
                delivered: true,
              }),
          };
        }

        entry.actionPending = true;
        try {
          /** @type {any} */
          let pending;
          flushSync(() => {
            pending = selected.run();
          });
          const outcome = await pending;
          return { ...result, ...(outcome ? { outcome } : {}) };
        } finally {
          const current = countsRef.current.get(surfaceId);
          if (current) current.actionPending = false;
        }
      }),
    [enqueueAction, getRevision]
  );
  const waitForSurface = useCallback(
    async (kind, target) => {
      const deadline = Date.now() + settlementTimeoutMs;
      for (;;) {
        const surface = stateRef.current.surfaces.find(
          (candidate) =>
            candidate.kind === kind &&
            Object.entries(target).every((entry) => candidate.target[entry[0]] === entry[1])
        );
        if (surface) return surface;
        if (Date.now() >= deadline) throw createUiNavigationError("uiNotSettled", { kind });
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    },
    [settlementTimeoutMs]
  );
  const waitForTarget = useCallback(
    async (key) => {
      const deadline = Date.now() + settlementTimeoutMs;
      for (;;) {
        const controller = targetsRef.current.get(key)?.current;
        if (controller) return controller;
        if (Date.now() >= deadline) {
          throw createUiNavigationError("uiNotSettled", { kind: key.split(":")[0] });
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    },
    [settlementTimeoutMs]
  );
  const scrollTarget = useCallback(
    (method, params, remote = null) =>
      enqueueAction(async () => {
        const check = () => {
          const { expectedRevision, expectedUiGeneration } = params;
          const currentRevision = getRevision();
          if (Number.isSafeInteger(currentRevision) && currentRevision !== expectedRevision)
            throw Object.assign(new Error("The Agent Control revision changed."), {
              reason: "revisionConflict",
              details: { expectedRevision, currentRevision },
            });
          const { uiGeneration } = stateRef.current;
          if (uiGeneration !== expectedUiGeneration)
            throw createUiNavigationError("uiGenerationConflict", {
              expectedUiGeneration,
              currentUiGeneration: uiGeneration,
            });
        };
        check();
        if (remote && !declaredTargets(document).some(([id]) => id === params.target))
          return remote(check);
        return { ...(await scrollUiTarget(method, params)), surface: "main" };
      }),
    [enqueueAction, getRevision]
  );
  const showTarget = useCallback(
    (kind, target, action, expectedRevision, expectedUiGeneration) =>
      enqueueAction(async () => {
        const currentRevision = getRevision();
        if (Number.isSafeInteger(currentRevision) && expectedRevision !== currentRevision) {
          throw Object.assign(new Error("The Agent Control revision changed."), {
            reason: "revisionConflict",
            details: { expectedRevision, currentRevision },
          });
        }
        const before = stateRef.current;
        if (expectedUiGeneration !== before.uiGeneration) {
          throw createUiNavigationError("uiGenerationConflict", {
            expectedUiGeneration,
            currentUiGeneration: before.uiGeneration,
          });
        }
        // A target owned by one of many instances is registered under its key: a Panel's gesture
        // reference by Panel ID, a dropdown by its control name, a Sources group by its group.
        const instanceKey = target.panelId ?? target.control ?? target.group;
        const controller =
          targetsRef.current.get(kind)?.current ??
          (instanceKey === undefined
            ? undefined
            : targetsRef.current.get(`${kind}:${instanceKey}`)?.current);
        if (!controller) {
          throw createUiNavigationError("surfaceUnavailable", { kind });
        }
        const obstructingSurface = [...before.surfaces]
          .reverse()
          .find(
            (surface) =>
              surface.origin !== "navigable" &&
              !countsRef.current.get(surface.surfaceId)?.yields &&
              !(kind === "toolbarMenu" && target.menu === "status" && surface.kind === "status")
          );
        if (obstructingSurface) {
          throw createUiNavigationError(obstructingSurface.busy ? "uiBusy" : "uiConflict", {
            kind: obstructingSurface.kind,
            surfaceId: obstructingSurface.surfaceId,
          });
        }
        const blockers = readBlockingEditors();
        const isMatchingBlockingEditor =
          blockers.length === 1 &&
          blockers[0] === controller.blockingEditorId &&
          controller.matches?.(target) === true;
        if (blockers.length > 0 && !isMatchingBlockingEditor) {
          const authoringEditors = blockers.filter((editor) =>
            ["theme", "loudnessProfile", "feedback"].includes(editor)
          );
          if (authoringEditors.length > 0) {
            throw createUiNavigationError("editorActive", { kind, editors: authoringEditors });
          }
          throw createUiNavigationError("uiConflict", { kind });
        }
        holdNavigationSurfaces();
        if (kind === "panelSettings") {
          if (typeof controller.prepare !== "function") {
            throw createUiNavigationError("surfaceUnavailable", { kind });
          }
          const prepared = await controller.prepare(target);
          if (prepared?.handled !== true) {
            const panelController = await waitForTarget(`${kind}:${target.panelId}`);
            if (typeof panelController.show !== "function") {
              throw createUiNavigationError("surfaceUnavailable", { kind });
            }
            await panelController.show(target);
          }
        } else {
          if (typeof controller.show !== "function") {
            throw createUiNavigationError("surfaceUnavailable", { kind });
          }
          await controller.show(target);
        }
        let surface = await waitForSurface(kind, target);
        const after = commitState((current) => focusUiSurface(current, surface.surfaceId));
        surface = after.surfaces.find((candidate) => candidate.surfaceId === surface.surfaceId);
        return {
          changed: after.uiGeneration !== before.uiGeneration,
          revision: getRevision(),
          uiGeneration: after.uiGeneration,
          action,
          surface,
        };
      }),
    [commitState, enqueueAction, getRevision, readBlockingEditors, waitForSurface, waitForTarget]
  );
  const showSettings = useCallback(
    ({ section, expectedRevision, expectedUiGeneration }) =>
      showTarget(
        "settings",
        { section },
        "ui.show.settings",
        expectedRevision,
        expectedUiGeneration
      ),
    [showTarget]
  );
  const showPanelSettings = useCallback(
    ({ panelId, expectedRevision, expectedUiGeneration }) =>
      showTarget(
        "panelSettings",
        { panelId },
        "ui.show.panel-settings",
        expectedRevision,
        expectedUiGeneration
      ),
    [showTarget]
  );
  const showThemeEditor = useCallback(
    ({ mode, themeId, page, expectedRevision, expectedUiGeneration }) =>
      showTarget(
        "themeEditor",
        {
          intent: mode,
          ...(themeId === undefined ? {} : { themeId }),
          ...(page === undefined ? {} : { page }),
        },
        "ui.show.theme-editor",
        expectedRevision,
        expectedUiGeneration
      ),
    [showTarget]
  );
  const showLoudnessProfileEditor = useCallback(
    ({ mode, profileId, expectedRevision, expectedUiGeneration }) =>
      showTarget(
        "loudnessProfileEditor",
        {
          intent: mode,
          ...(profileId === undefined ? {} : { profileId }),
        },
        "ui.show.loudness-profile-editor",
        expectedRevision,
        expectedUiGeneration
      ),
    [showTarget]
  );
  const showFeedback = useCallback(
    ({ expectedRevision, expectedUiGeneration }) =>
      showTarget("feedback", {}, "ui.show.feedback", expectedRevision, expectedUiGeneration),
    [showTarget]
  );
  /** Start Tour / Next / Back through the tour's own handlers; settles on the next card state. */
  const stepQuickTour = useCallback(
    ({ action, expectedRevision, expectedUiGeneration }) =>
      enqueueAction(async () => {
        const currentRevision = getRevision();
        if (Number.isSafeInteger(currentRevision) && expectedRevision !== currentRevision) {
          throw Object.assign(new Error("The Agent Control revision changed."), {
            reason: "revisionConflict",
            details: { expectedRevision, currentRevision },
          });
        }
        const before = stateRef.current;
        if (expectedUiGeneration !== before.uiGeneration) {
          throw createUiNavigationError("uiGenerationConflict", {
            expectedUiGeneration,
            currentUiGeneration: before.uiGeneration,
          });
        }
        const controller = targetsRef.current.get("quickTour")?.current;
        if (typeof controller?.[action] !== "function") {
          throw createUiNavigationError("surfaceUnavailable", { kind: "quickTour" });
        }
        const expected = controller[action]();
        const previous = before.surfaces.find((surface) => surface.kind === "quickTour");
        let surface = null;
        if (expected) surface = await waitForSurface("quickTour", expected);
        else if (previous) await waitForSurfaceAbsent(previous.surfaceId);
        return {
          changed: true,
          revision: getRevision(),
          uiGeneration: stateRef.current.uiGeneration,
          action: `ui.quick-tour.${action}`,
          surface,
        };
      }),
    [enqueueAction, getRevision, waitForSurface, waitForSurfaceAbsent]
  );
  const showToolbarMenu = useCallback(
    ({ menu, expectedRevision, expectedUiGeneration }) =>
      showTarget(
        "toolbarMenu",
        { menu },
        "ui.show.toolbar-menu",
        expectedRevision,
        expectedUiGeneration
      ),
    [showTarget]
  );
  const showPanelHelp = useCallback(
    ({ panelId, expectedRevision, expectedUiGeneration }) =>
      showTarget(
        "panelHelp",
        { panelId },
        "ui.show.panel-help",
        expectedRevision,
        expectedUiGeneration
      ),
    [showTarget]
  );
  const showPanelFullscreen = useCallback(
    ({ panelId, expectedRevision, expectedUiGeneration }) =>
      showTarget(
        "panelFullscreen",
        { panelId },
        "ui.show.panel-fullscreen",
        expectedRevision,
        expectedUiGeneration
      ),
    [showTarget]
  );
  const showAddPanel = useCallback(
    ({ expectedRevision, expectedUiGeneration }) =>
      showTarget("addPanel", {}, "ui.show.add-panel", expectedRevision, expectedUiGeneration),
    [showTarget]
  );
  const showSourceGroup = useCallback(
    ({ group, expectedRevision, expectedUiGeneration }) =>
      showTarget(
        "sourceGroup",
        { group },
        "ui.show.source-group",
        expectedRevision,
        expectedUiGeneration
      ),
    [showTarget]
  );
  const showDropdown = useCallback(
    ({ control, expectedRevision, expectedUiGeneration }) =>
      showTarget(
        "dropdown",
        { control },
        "ui.show.dropdown",
        expectedRevision,
        expectedUiGeneration
      ),
    [showTarget]
  );
  const showDockToolbar = useCallback(
    ({ expectedRevision, expectedUiGeneration }) =>
      showTarget("dockToolbar", {}, "ui.show.dock-toolbar", expectedRevision, expectedUiGeneration),
    [showTarget]
  );
  const getPanelGestures = useCallback(
    (panelId) => targetsRef.current.get(`panelGestures:${panelId}`)?.current ?? null,
    []
  );
  const getPanelReadout = useCallback(
    (panelId) => targetsRef.current.get(`panelReadout:${panelId}`)?.current ?? null,
    []
  );
  /**
   * The split-layout Pin control, or just the shown panel's pin state in Fullscreen.
   */
  const getPanelPin = useCallback((panelId) => {
    const fullscreen = targetsRef.current.get("fullscreenPin")?.current;
    if (fullscreen?.panelId) {
      if (fullscreen.panelId !== panelId) return { fullscreen: true, pinned: null, toggle: null };
      return {
        fullscreen: true,
        pinned: fullscreen.pinned,
        toggle: null,
      };
    }
    return targetsRef.current.get(`panelPin:${panelId}`)?.current ?? null;
  }, []);
  const runNamedAction = useCallback(
    ({ target, expectedRevision, expectedUiGeneration }) =>
      enqueueAction(async () => {
        const currentRevision = getRevision();
        if (Number.isSafeInteger(currentRevision) && currentRevision !== expectedRevision) {
          throw createUiNavigationError("revisionConflict", { expectedRevision, currentRevision });
        }
        const { uiGeneration, surfaces } = stateRef.current;
        if (uiGeneration !== expectedUiGeneration) {
          throw createUiNavigationError("uiGenerationConflict", {
            expectedUiGeneration,
            currentUiGeneration: uiGeneration,
          });
        }
        const statusAction = target.startsWith("status-");
        const top = surfaces.filter((surface) => surface.kind !== "status").at(-1);
        if (target === MCP_SETUP_COPY_TARGET) {
          const copy = targetsRef.current.get(target)?.current;
          if (top?.kind !== "settings" || top.target.section !== "agent-control" || !copy?.run) {
            throw createUiNavigationError("uiTargetNotVisible", { control: target });
          }
          await copy.run();
          return { copied: true };
        }
        if (statusAction && (top?.kind !== "toolbarMenu" || top.target.menu !== "status")) {
          throw createUiNavigationError("uiTargetNotVisible", { target });
        }
        const controller = targetsRef.current.get(
          statusAction ? "statusAction" : "externalHelp"
        )?.current;
        if (!controller?.run) throw createUiNavigationError("uiActionUnavailable", { target });
        const closeStatus = async () => {
          const close = countsRef.current.get(top?.surfaceId)?.actionsRef.current.close;
          if (close) {
            await close();
            await waitForSurfaceAbsent(top.surfaceId);
          }
        };
        const result = await controller.run(target, closeStatus);
        if (result?.afterResponse) return { accepted: true, afterResponse: result.afterResponse };
        if (result?.showUpdate) {
          const surface = await waitForSurface("update", {});
          return { surface };
        }
        return result?.url ? { url: result.url } : {};
      }),
    [enqueueAction, getRevision, waitForSurface, waitForSurfaceAbsent]
  );
  const inspectUi = useCallback(
    () =>
      projectUiInspection(stateRef.current, {
        workbench: {
          instanceId: typeof boot.instanceId === "string" ? boot.instanceId : null,
          workspaceId: typeof boot.workspaceId === "string" ? boot.workspaceId : null,
          displayName: environment.displayName,
        },
        window: { form: environment.windowForm, visible: environment.windowVisible },
        activeBlockingEditors: readBlockingEditors(),
        status: statusRef.current,
      }),
    [boot.instanceId, boot.workspaceId, environment, readBlockingEditors]
  );
  const updateEnvironment = useCallback((next) => {
    setEnvironment((current) => {
      const resolved = {
        displayName: next.displayName ?? current.displayName,
        windowForm: next.windowForm ?? current.windowForm,
        windowVisible:
          next.windowVisible === undefined ? current.windowVisible : next.windowVisible === true,
      };
      return JSON.stringify(resolved) === JSON.stringify(current) ? current : resolved;
    });
  }, []);
  const value = useMemo(
    () => ({
      uiGeneration: state.uiGeneration,
      inspectUi,
      runNamedAction,
      showSettings,
      showPanelSettings,
      showThemeEditor,
      showLoudnessProfileEditor,
      showFeedback,
      showToolbarMenu,
      showDockToolbar,
      stepQuickTour,
      getPanelGestures,
      getPanelReadout,
      getPanelPin,
      showPanelHelp,
      showPanelFullscreen,
      showAddPanel,
      showSourceGroup,
      showDropdown,
      scrollTarget,
      closeSurface,
      cancelSurface,
      decideSurface,
      updateEnvironment,
    }),
    [
      closeSurface,
      cancelSurface,
      decideSurface,
      inspectUi,
      runNamedAction,
      showPanelSettings,
      showThemeEditor,
      showLoudnessProfileEditor,
      showFeedback,
      showSettings,
      showToolbarMenu,
      showDockToolbar,
      stepQuickTour,
      getPanelGestures,
      getPanelReadout,
      getPanelPin,
      showPanelHelp,
      showPanelFullscreen,
      showAddPanel,
      showSourceGroup,
      showDropdown,
      scrollTarget,
      state.uiGeneration,
      updateEnvironment,
    ]
  );
  const registry = useMemo(
    () => ({ registerUiSurface, updateUiSurface, registerUiTarget, reportUiStatus }),
    [registerUiSurface, registerUiTarget, reportUiStatus, updateUiSurface]
  );
  return (
    <UiNavigationContext.Provider value={value}>
      <UiSurfaceRegistryContext.Provider value={registry}>
        {children}
      </UiSurfaceRegistryContext.Provider>
    </UiNavigationContext.Provider>
  );
}

export function useUiNavigation() {
  const value = useContext(UiNavigationContext);
  if (!value) throw new Error("useUiNavigation must be used inside UiNavigationProvider");
  return value;
}

export function useUiNavigationEnvironment(environment) {
  const navigation = useUiNavigation();
  const environmentKey = JSON.stringify(environment);
  useEffect(() => {
    navigation.updateEnvironment(environment);
    // The serialized public environment is the update boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [environmentKey, navigation.updateEnvironment]);
}

/** Reports the status entry's current conditions for `ui inspect`. */
export function useUiStatusReport(items) {
  const registry = useContext(UiSurfaceRegistryContext);
  useEffect(() => {
    registry?.reportUiStatus(items);
  }, [items, registry]);
}

export function useUiSurface({
  active = true,
  lifetimeKey = undefined,
  onClose = undefined,
  onCancel = undefined,
  choices = undefined,
  // Read only by scripts/developmentFixtureCoverage.test.js: every event surface names the
  // development fixture that can show it, or { none: "<reason>" }.
  developmentFixture: _developmentFixture = undefined,
  // `yields: true` marks a surface that hides itself while another opens, like the Quick Tour
  // card; it does not obstruct navigation and is not projected into `ui inspect`.
  ...descriptor
}) {
  const registry = useContext(UiSurfaceRegistryContext);
  // A surface inside a closing popover or dialog closes with it, even while still mounted.
  const scopeActive = useUiSurfaceScopeActive();
  active = active && scopeActive;
  const surfaceIdRef = useRef(null);
  const lifetimeKeyRef = useRef(lifetimeKey);
  const wasActiveRef = useRef(false);
  if (surfaceIdRef.current === null) {
    surfaceIdRef.current = createUiSurfaceId();
  } else if (active && (!wasActiveRef.current || lifetimeKeyRef.current !== lifetimeKey)) {
    surfaceIdRef.current = createUiSurfaceId();
  }
  wasActiveRef.current = active;
  if (active) lifetimeKeyRef.current = lifetimeKey;
  const surfaceId = surfaceIdRef.current;
  const publicDescriptor = {
    ...descriptor,
    ...(Array.isArray(choices)
      ? {
          choices: choices.map(({ id, label, disabled, preview, selected, afterDelivery }) => ({
            id,
            label,
            ...(disabled && { disabled: true }),
            ...(selected !== undefined && { selected }),
            ...(afterDelivery && { afterDelivery: true }),
            ...(preview && { dryRun: true }),
          })),
        }
      : {}),
  };
  const descriptorKey = JSON.stringify(publicDescriptor);
  const actionsRef = useRef(null);
  actionsRef.current = {
    close: onClose,
    cancel: onCancel,
    choices: Array.isArray(choices) ? choices : [],
  };

  useEffect(() => {
    if (!active || !registry) return undefined;
    return registry.registerUiSurface(surfaceId, publicDescriptor, actionsRef);
    // Registration owns the lifetime. Descriptor changes are handled by the update effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, registry, surfaceId]);

  useEffect(() => {
    if (active) registry?.updateUiSurface(surfaceId, publicDescriptor);
    // The serialized public observation is the update boundary, not the caller's object identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, descriptorKey, registry, surfaceId]);

  return active ? surfaceId : null;
}

export function useUiNavigationTarget(kind, targetOrController, maybeController = undefined) {
  const registry = useContext(UiSurfaceRegistryContext);
  const key = maybeController === undefined ? kind : `${kind}:${targetOrController}`;
  const controller = maybeController ?? targetOrController;
  const controllerRef = useRef(controller);
  controllerRef.current = controller;
  useEffect(() => {
    if (!registry || !key) return undefined;
    return registry.registerUiTarget(key, controllerRef);
  }, [key, registry]);
}

/** Internal adapter boundary for Settings rendered in its accessory WebView. */
export function UiSurfaceRegistryProvider({ registry, children }) {
  return (
    <UiSurfaceRegistryContext.Provider value={registry}>
      {children}
    </UiSurfaceRegistryContext.Provider>
  );
}

export function useUiSurfaceRegistry() {
  return useContext(UiSurfaceRegistryContext);
}
