import { useCallback, useEffect, useRef, useState } from "react";
import { makeCustomThemeV2FromBase } from "../theme/customTheme.js";
import { BUILTIN_THEMES_V2 } from "../theme/builtinThemesV2.js";
import { themeRuntime } from "../theme/themeRuntime.js";
import { applyPalettePreset } from "../theme/palettePresets.js";
import {
  setThemeAppearance,
  resolveThemeAppearance,
  normalizeThemeDocumentShape,
  normalizeThemeName,
} from "../theme/themeSchema.js";

/** @typedef {import("../theme/themeSchema.js").ThemeDocument} ThemeDocument */

const noop = () => {};
/**
 * @param {{
 *   activeTheme: ThemeDocument,
 *   onSave: (theme: ThemeDocument, options: {isNew: boolean, stale?: boolean, forControl?: boolean, baseline?: ThemeDocument}) => any,
 *   publish?: (theme: ThemeDocument) => void,
 *   makeId?: () => string,
 *   onChange?: (...args: any[]) => void,
 *   onFinish?: (...args: any[]) => void,
 * }} opts
 */
export function useThemeEditor(opts) {
  const { activeTheme, onSave, publish: publishOverride, makeId, onChange, onFinish = noop } = opts;
  const publish = publishOverride ?? themeRuntime.publishAuthoring;
  const notify = onChange ?? noop;
  const [draft, setDraft] = useState(/** @type {ThemeDocument|null} */ (null));
  const [dirty, setDirty] = useState(false);
  const [stale, setStale] = useState(false);
  const [authoring, setAuthoring] = useState(null);
  const [page, setPageState] = useState(/** @type {"core"|"palettes"|"advanced"} */ ("core"));
  const [discardOpen, setDiscardOpen] = useState(false);
  const [draftGeneration, setDraftGeneration] = useState(0);
  const draftRef = useRef(/** @type {ThemeDocument|null} */ (null));
  const draftGenerationRef = useRef(0);
  const dirtyRef = useRef(false);
  const staleRef = useRef(false);
  const wasNewRef = useRef(false);
  const restoreThemeRef = useRef(activeTheme);
  const [original, setOriginal] = useState(null);
  const baselineRef = useRef(/** @type {ThemeDocument|null} */ (null));
  const gesture = useRef(null);
  const historyRef = useRef({ past: [], future: [], lastKey: null, lastAt: 0 });
  const pendingPublicationRef = useRef(null);
  const publicationFrameRef = useRef(null);
  const [historyAvailability, setHistoryAvailability] = useState({ undo: false, redo: false });

  const applyDraft = useCallback((next) => publish(next), [publish]);

  const cancelScheduledPublication = useCallback(() => {
    if (publicationFrameRef.current != null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(publicationFrameRef.current);
    }
    publicationFrameRef.current = null;
    pendingPublicationRef.current = null;
  }, []);

  const scheduleDraftPublication = useCallback(
    (next) => {
      if (typeof requestAnimationFrame !== "function") {
        applyDraft(next);
        return;
      }
      pendingPublicationRef.current = next;
      if (publicationFrameRef.current != null) return;
      publicationFrameRef.current = requestAnimationFrame(() => {
        publicationFrameRef.current = null;
        const pending = pendingPublicationRef.current;
        pendingPublicationRef.current = null;
        if (pending) applyDraft(pending);
      });
    },
    [applyDraft]
  );

  useEffect(
    () => () => {
      cancelScheduledPublication();
      if (draftRef.current) onFinish();
    },
    [cancelScheduledPublication, onFinish]
  );

  // Keep state and ref in sync so save/cancel can read the latest draft without a state-updater.
  const setDraftBoth = useCallback((next) => {
    draftRef.current = next;
    setDraft(next);
  }, []);

  const resetHistory = useCallback((baseline) => {
    gesture.current = null;
    baselineRef.current = structuredClone(baseline);
    setOriginal(baselineRef.current);
    historyRef.current = { past: [], future: [], lastKey: null, lastAt: 0 };
    setHistoryAvailability({ undo: false, redo: false });
  }, []);

  const setDirtyBoth = useCallback((next) => {
    dirtyRef.current = next;
    setDirty(next);
  }, []);

  const setStaleBoth = useCallback((next) => {
    staleRef.current = next;
    setStale(next);
  }, []);

  const resetDraftGeneration = useCallback(() => {
    draftGenerationRef.current = 0;
    setDraftGeneration(0);
  }, []);

  const advanceDraftGeneration = useCallback(() => {
    draftGenerationRef.current += 1;
    setDraftGeneration(draftGenerationRef.current);
  }, []);

  const syncDirty = useCallback(
    (next) => {
      setDirtyBoth(JSON.stringify(next) !== JSON.stringify(baselineRef.current));
    },
    [setDirtyBoth]
  );

  const setPage = useCallback((next) => {
    if (["core", "palettes", "advanced"].includes(next)) setPageState(next);
  }, []);

  const beginEdit = useCallback(
    (theme, origin = { mode: "edit", sourceId: theme?.id ?? null }) => {
      wasNewRef.current = false;
      restoreThemeRef.current = theme;
      const d = structuredClone(theme);
      setDraftBoth(d);
      resetHistory(d);
      setDirtyBoth(false);
      setStaleBoth(false);
      resetDraftGeneration();
      setAuthoring({ ...origin, draftId: d.id });
      setPageState("core");
      setDiscardOpen(false);
      applyDraft(d);
    },
    [applyDraft, resetDraftGeneration, resetHistory, setDirtyBoth, setDraftBoth, setStaleBoth]
  );

  const beginCreate = useCallback(
    (
      /** @type {string} */ name,
      baseTheme = activeTheme,
      /** @type {{ mode: string, sourceId: string|null }} */ origin = {
        mode: "create",
        sourceId: null,
      }
    ) => {
      wasNewRef.current = true;
      restoreThemeRef.current = activeTheme;
      const source = makeCustomThemeV2FromBase(baseTheme, name, makeId);
      const d = origin.mode === "create" ? setThemeAppearance(source, "auto") : source;
      setDraftBoth(d);
      resetHistory(d);
      setDirtyBoth(false);
      setStaleBoth(false);
      resetDraftGeneration();
      setAuthoring({ ...origin, draftId: d.id });
      setPageState("core");
      setDiscardOpen(false);
      applyDraft(d);
    },
    [
      activeTheme,
      applyDraft,
      makeId,
      resetDraftGeneration,
      resetHistory,
      setDirtyBoth,
      setDraftBoth,
      setStaleBoth,
    ]
  );

  // Pure mutate of the current draft, then sync + apply + mark dirty (no side-effects in setState).
  const edit = useCallback(
    (mutate, actionKey) => {
      const d = draftRef.current;
      if (!d) return false;
      const changed = mutate(d);
      const next =
        gesture.current && changed.appearanceMode === "auto"
          ? { ...changed, colorScheme: gesture.current }
          : resolveThemeAppearance(changed);
      if (JSON.stringify(next) === JSON.stringify(d)) return false;
      const history = historyRef.current;
      const now = Date.now();
      if (
        (actionKey === "intensity-stops" && !gesture.current) ||
        history.lastKey !== actionKey ||
        (!gesture.current && now - history.lastAt > 500)
      ) {
        history.past.push(structuredClone(d));
      }
      history.future = [];
      history.lastKey = actionKey;
      history.lastAt = now;
      setDraftBoth(next);
      advanceDraftGeneration();
      syncDirty(next);
      // Compilation normalizes Auto again. Publish an explicit scheme only for the gesture.
      scheduleDraftPublication(
        gesture.current && next.appearanceMode === "auto"
          ? setThemeAppearance(next, gesture.current)
          : next
      );
      setHistoryAvailability({ undo: history.past.length > 0, redo: false });
      return true;
    },
    [advanceDraftGeneration, scheduleDraftPublication, setDraftBoth, syncDirty]
  );

  const setGesture = useCallback(
    (active) => {
      const d = draftRef.current;
      if (!d || !!gesture.current === active) return;
      historyRef.current.lastKey = null;
      gesture.current = active ? d.colorScheme : null;
      if (!active && d.appearanceMode === "auto") {
        const next = resolveThemeAppearance(d);
        if (next.colorScheme !== d.colorScheme) {
          setDraftBoth(next);
          syncDirty(next);
          advanceDraftGeneration();
        }
        scheduleDraftPublication(next);
      }
    },
    [advanceDraftGeneration, scheduleDraftPublication, setDraftBoth, syncDirty]
  );

  const commitDraftDocument = useCallback(
    (document) => edit(() => structuredClone(document), "agent-control"),
    [edit]
  );

  const inspectDraft = useCallback(() => {
    if (!draftRef.current) return null;
    return {
      document: structuredClone(draftRef.current),
      draftGeneration: draftGenerationRef.current,
      dirty: dirtyRef.current,
      stale: staleRef.current,
      canUndo: historyRef.current.past.length > 0,
      canRedo: historyRef.current.future.length > 0,
    };
  }, []);

  const setName = useCallback(
    (name) => {
      const normalized = normalizeThemeName(name);
      if (normalized) edit((draft) => ({ ...draft, name: normalized }), "name");
    },
    [edit]
  );

  const updateCore = useCallback(
    (key, value) =>
      edit((draft) => ({ ...draft, core: { ...draft.core, [key]: value } }), `core:${key}`),
    [edit]
  );

  const resetCore = useCallback(
    () =>
      edit((draft) => {
        const builtin = BUILTIN_THEMES_V2[`plvs-${draft.colorScheme}`];
        return { ...draft, core: structuredClone(builtin.core) };
      }, "core:reset"),
    [edit]
  );

  const updateColorScheme = useCallback(
    (/** @type {string} */ colorScheme) => {
      if (!["auto", "dark", "light"].includes(colorScheme)) return;
      edit((draft) => setThemeAppearance(draft, colorScheme), "colorScheme");
    },
    [edit]
  );

  const updatePaletteColor = useCallback(
    (palette, key, value) =>
      edit(
        (draft) => ({
          ...draft,
          palettes: {
            ...draft.palettes,
            [palette]: { ...draft.palettes[palette], presetId: null, [key]: value },
          },
        }),
        `palette:${palette}:${key}`
      ),
    [edit]
  );

  const updateIntensityStop = useCallback(
    (index, value) =>
      edit(
        (draft) => ({
          ...draft,
          palettes: {
            ...draft.palettes,
            intensity: {
              ...draft.palettes.intensity,
              presetId: null,
              stops: draft.palettes.intensity.stops.map((stop, stopIndex) =>
                stopIndex === index ? { ...stop, color: value } : stop
              ),
            },
          },
        }),
        `intensity-stop:${index}`
      ),
    [edit]
  );

  const updateIntensityStops = useCallback(
    (stops) =>
      edit(
        (draft) => ({
          ...draft,
          palettes: {
            ...draft.palettes,
            intensity: { presetId: null, stops: stops.map((stop) => ({ ...stop })) },
          },
        }),
        "intensity-stops"
      ),
    [edit]
  );

  const applyPreset = useCallback(
    (/** @type {string} */ kind, /** @type {string} */ presetId) => {
      const palette = applyPalettePreset(kind, presetId);
      if (!palette) return;
      edit(
        (draft) => ({
          ...draft,
          palettes: { ...draft.palettes, [kind]: palette },
        }),
        `preset:${kind}`
      );
    },
    [edit]
  );

  const updateOverride = useCallback(
    (roleId, override) =>
      edit((draft) => {
        const overrides = { ...draft.overrides };
        if (override == null) delete overrides[roleId];
        else overrides[roleId] = override;
        return { ...draft, overrides };
      }, `override:${roleId}`),
    [edit]
  );

  const resetOverrides = useCallback(
    (roleIds) =>
      edit(
        (draft) => {
          const overrides = { ...draft.overrides };
          for (const roleId of roleIds) delete overrides[roleId];
          return { ...draft, overrides };
        },
        `override-section:${[...roleIds].sort().join(",")}`
      ),
    [edit]
  );

  const moveHistory = useCallback(
    (from, to) => {
      const history = historyRef.current;
      const next = history[from].pop();
      const current = draftRef.current;
      if (!next || !current) return;
      history[to].push(structuredClone(current));
      history.lastKey = null;
      cancelScheduledPublication();
      setDraftBoth(next);
      advanceDraftGeneration();
      syncDirty(next);
      applyDraft(next);
      setHistoryAvailability({
        undo: history.past.length > 0,
        redo: history.future.length > 0,
      });
    },
    [advanceDraftGeneration, applyDraft, cancelScheduledPublication, setDraftBoth, syncDirty]
  );

  const undo = useCallback(() => moveHistory("past", "future"), [moveHistory]);
  const redo = useCallback(() => moveHistory("future", "past"), [moveHistory]);

  const syncSource = useCallback(
    (source) => {
      if (!draftRef.current || wasNewRef.current) return;
      setStaleBoth(JSON.stringify(source) !== JSON.stringify(baselineRef.current));
    },
    [setStaleBoth]
  );

  const finishSave = useCallback(
    (forControl = false) => {
      const d = draftRef.current;
      if (forControl && (!d || !normalizeThemeDocumentShape(d))) {
        throw Object.assign(new Error("The Theme draft cannot be saved."), {
          code: "draftActionUnavailable",
        });
      }
      if (forControl && staleRef.current) {
        throw Object.assign(new Error("The Theme source changed."), { code: "draftStale" });
      }
      const outcome =
        d &&
        onSave?.(d, {
          isNew: wasNewRef.current,
          stale: staleRef.current,
          ...(forControl ? { forControl: true, baseline: baselineRef.current } : {}),
        });
      if (outcome === false) {
        if (forControl)
          throw Object.assign(new Error("The Theme draft cannot be saved."), {
            code: "draftActionUnavailable",
          });
        return;
      }
      cancelScheduledPublication();
      setDraftBoth(null);
      setDirtyBoth(false);
      setStaleBoth(false);
      setAuthoring(null);
      setDiscardOpen(false);
      if (d) notify();
      onFinish();
      return outcome;
    },
    [cancelScheduledPublication, notify, onSave, onFinish, setDirtyBoth, setDraftBoth, setStaleBoth]
  );
  const save = useCallback(() => finishSave(), [finishSave]);
  const saveForControl = useCallback(() => finishSave(true), [finishSave]);

  const cancel = useCallback(() => {
    cancelScheduledPublication();
    publish(restoreThemeRef.current);
    setDraftBoth(null);
    setDirtyBoth(false);
    setStaleBoth(false);
    setAuthoring(null);
    setDiscardOpen(false);
    onFinish();
  }, [cancelScheduledPublication, publish, onFinish, setDirtyBoth, setDraftBoth, setStaleBoth]);

  const requestDismiss = useCallback(() => {
    if (!draftRef.current) return;
    if (dirtyRef.current) setDiscardOpen(true);
    else cancel();
  }, [cancel]);

  const keepEditing = useCallback(() => setDiscardOpen(false), []);
  const confirmDiscard = useCallback(() => cancel(), [cancel]);

  return {
    isEditing: draft != null,
    original,
    setGesture,
    draft,
    dirty,
    stale,
    draftGeneration,
    authoring,
    page,
    setPage,
    discardOpen,
    canSave: normalizeThemeDocumentShape(draft) != null,
    canUndo: historyAvailability.undo,
    canRedo: historyAvailability.redo,
    beginCreate,
    beginEdit,
    setName,
    updateColorScheme,
    updateCore,
    resetCore,
    updatePaletteColor,
    updateIntensityStop,
    updateIntensityStops,
    applyPreset,
    updateOverride,
    resetOverrides,
    undo,
    redo,
    syncSource,
    save,
    saveForControl,
    cancel,
    requestDismiss,
    keepEditing,
    confirmDiscard,
    inspectDraft,
    commitDraftDocument,
    isEditingNow: () => draftRef.current != null,
  };
}
