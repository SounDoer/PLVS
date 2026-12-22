import { PanelProfile } from "./PanelProfile.jsx";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  flushPersistence,
  presetsStore,
  reportLibraryConflict,
  settingsStore,
  usesTransactionalPersistence,
} from "../persistence/index.js";
import { markStarterItemsSeeded } from "../persistence/starterItemsSeed.js";
import { useBlockingEditor } from "./BlockingEditorsContext.jsx";
import { SCENE_OPERATIONS, SceneOperationBlockedError } from "../lib/sceneOperations.js";
import {
  LOUDNESS_PROFILE_OFF,
  createEmptyRule,
  createProfileDraft,
  parseSelection,
  resolveActiveDocument,
  withReferenceLufs,
} from "../lib/loudnessProfileCatalog.js";
import {
  planLoudnessProfileCreate,
  planLoudnessProfileDelete,
  planLoudnessProfileRename,
  planLoudnessProfileReorder,
  planLoudnessProfileSelect,
  planLoudnessProfileUpdate,
} from "../lib/loudnessProfileLibrary.js";
import {
  normalizeLoudnessProfileSelection,
  normalizeLoudnessProfiles,
  normalizeRuleDocument,
} from "../lib/loudnessProfileNormalize.js";
import { randomUuid } from "../lib/randomUuid.js";

/// Session state for the active Loudness Profile plus the user library.
///
/// One writer: everything that used to read a per-panel `loudnessReferenceLufs` now reads
/// `document.referenceLufs` from here (null when Off). See the design doc, §Persistence.
///
/// One instance too, not one per consumer: Stats, Dock Stats, the Level Meter and the panel
/// settings all read the same document, and a preview draft has to be visible to every one of
/// them at once -- a draft held in any single consumer would be invisible to the other three.

/**
 * A stored Loudness Profile as the app carries it: an id, a name and its rules.
 * @typedef {{ id: string, name: string, referenceLufs?: number | null, [key: string]: any }} LoudnessProfileDocument
 */

/**
 * What the provider hands out: the library and which profile is active, the draft being edited,
 * the operations the app's own UI uses, and under `control` the plan/commit pairs Agent Control
 * drives the same library through.
 * @typedef {{
 *   active: string | null,
 *   document: LoudnessProfileDocument | null,
 *   profiles: LoudnessProfileDocument[],
 *   referenceLufs: number | null,
 *   draft: Record<string, any> | null,
 *   draftGeneration: number,
 *   draftBlocksLibraryActions: boolean,
 *   discardOpen: boolean,
 *   beginCreate: (...args: any[]) => any,
 *   beginEdit: (...args: any[]) => any,
 *   editDraft: (...args: any[]) => any,
 *   setDraftName: (...args: any[]) => any,
 *   setDraftReference: (...args: any[]) => any,
 *   addDraftRule: (...args: any[]) => any,
 *   updateDraftRule: (...args: any[]) => any,
 *   removeDraftRule: (...args: any[]) => any,
 *   reorderDraftRules: (...args: any[]) => any,
 *   inspectDraft: (...args: any[]) => any,
 *   commitDraftDocument: (...args: any[]) => any,
 *   cancelDraft: (...args: any[]) => any,
 *   requestDismiss: (...args: any[]) => any,
 *   keepEditing: (...args: any[]) => any,
 *   confirmDiscard: (...args: any[]) => any,
 *   saveDraft: (...args: any[]) => any,
 *   saveForControl: (...args: any[]) => any,
 *   select: (...args: any[]) => any,
 *   selectOff: (...args: any[]) => any,
 *   removeProfile: (...args: any[]) => any,
 *   reorderProfiles: (...args: any[]) => any,
 *   snapshotForPreset: (...args: any[]) => any,
 *   applyPresetSnapshot: (...args: any[]) => any,
 *   normalizePresetSelection: (raw: unknown) => string,
 *   control: Record<
 *     | "assertAllowed" | "planSelect" | "planCreate" | "planUpdate" | "planRename" | "planDelete"
 *     | "planReorder" | "commit" | "commitDelete" | "select" | "create" | "update" | "rename" | "delete" | "reorder",
 *     (...args: any[]) => any
 *   >,
 * }} LoudnessProfileApi
 */

const LoudnessProfileContext = createContext(/** @type {LoudnessProfileApi | null} */ (null));

function readState() {
  return normalizeLoudnessProfiles(settingsStore.read().loudnessProfiles);
}

function writeState(next) {
  settingsStore.patch({ loudnessProfiles: next });
}

function readPresets() {
  const raw = presetsStore.read();
  return {
    ...raw,
    list: Array.isArray(raw.list) ? raw.list : [],
    activeId: typeof raw.activeId === "string" ? raw.activeId : null,
  };
}

const createDraftId = () => `profile-draft-${randomUuid()}`;

function reconcileLoudnessProfileDraft(draft, profiles) {
  if (!draft?.editingId) return draft;
  const latest = profiles.find((profile) => profile.id === draft.editingId) ?? null;
  const stale = JSON.stringify(latest) !== JSON.stringify(draft.baseDocument);
  return stale === draft.stale ? draft : { ...draft, stale };
}

/// `seedColdStart={false}` is for accessory webviews. Each has its own settings cache and no
/// cross-window change events, so a missing library there would seed a second starter with a
/// different UUID and overwrite the main window's. The main window owns that write; an accessory
/// renders the normalized starter in memory only.
export function LoudnessProfileProvider({ children, seedColdStart = true }) {
  const [state, setState] = useState(readState);
  const initialStateRef = useRef(state);
  const stateRef = useRef(state);
  const [activeDocumentSnapshot, setActiveDocumentSnapshot] = useState(() =>
    resolveActiveDocument(state)
  );

  useEffect(() => {
    const syncState = (event) => {
      const previous = stateRef.current;
      const next = readState();
      stateRef.current = next;
      setState(next);
      const openDraft = draftRef.current;
      const reconciledDraft = reconcileLoudnessProfileDraft(openDraft, next.profiles);
      if (reconciledDraft !== openDraft) {
        draftRef.current = reconciledDraft;
        setDraft(reconciledDraft);
      }
      if (event?.origin !== "remote" || next.active !== previous.active) {
        setActiveDocumentSnapshot(resolveActiveDocument(next));
      }
    };
    const unsubscribe = settingsStore.subscribe(syncState);
    const raw = settingsStore.read().loudnessProfiles;
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.profiles)) {
      stateRef.current = initialStateRef.current;
      setState(initialStateRef.current);
      if (seedColdStart) writeState(initialStateRef.current);
    } else {
      syncState();
    }
    // Settled whether or not the starter was seeded, so deleting it is final until Reset PLVS to
    // Default; see `starterItemsSeed.js`.
    if (seedColdStart) markStarterItemsSeeded().catch(() => {});
    return unsubscribe;
  }, [seedColdStart]);

  const commit = useCallback((updater) => {
    const next = normalizeLoudnessProfiles(updater(stateRef.current));
    stateRef.current = next;
    setState(next);
    setActiveDocumentSnapshot(resolveActiveDocument(next));
    writeState(next);
  }, []);

  /// The preview overlay: a draft that outranks the persisted selection for every reader without
  /// ever reaching disk.
  ///
  /// `{ editingId, document, dirty, resumeSelection? }`. `editingId` is null for a profile not in
  /// the library yet; `resumeSelection` is the selection to restore on Save and is only carried by
  /// an edit of an existing profile (see `beginEdit` and `saveDraft`).
  ///
  /// Like ThemeEditor, this draft is an in-memory preview with no persistence side effects to
  /// unwind: cancel is throwing an object away.
  const [draft, setDraft] = useState(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [draftGeneration, setDraftGeneration] = useState(0);

  /// The ref mirrors the draft synchronously, the way `useThemeEditor` keeps a `draftRef`, and for
  /// the same reason: save has to read the draft as it is, not as it was last rendered. Two calls
  /// batched into one tick -- an Enter handler committing a field before saving, a debounced edit
  /// landing with the click -- would otherwise both see the pre-edit document.
  ///
  /// The alternative, reading the draft inside a `setDraft` updater, is not available: StrictMode
  /// re-invokes updaters, so a `commit` (and its `randomUuid()`) in there inserts twice.
  const draftRef = useRef(null);
  const draftBaselineRef = useRef(null);
  const draftGenerationRef = useRef(0);

  const putDraft = useCallback((next) => {
    draftRef.current = next;
    setDraft(next);
  }, []);

  const resetDraftGeneration = useCallback(() => {
    draftGenerationRef.current = 0;
    setDraftGeneration(0);
  }, []);

  /// An open draft blocks every library action that would take it with it -- open, not dirty.
  ///
  /// The popover stays usable while the editor panel is open, so two surfaces mutate this state and
  /// somebody has to lose. Losing the typing is the wrong answer -- the draft outranks the
  /// selection for every reader, so the discard is invisible until much later. The way out is the
  /// panel's own Save or Cancel, which is on screen and already prompts.
  ///
  /// It used to turn on `dirty`, letting an untouched draft yield. One rule is better than two:
  /// `dirty` is invisible to the user and flips mid-interaction, and the scene guard this editor
  /// now feeds (`BlockingEditorsContext`) keys on "open" for exactly that reason. The cost is one
  /// Cancel before switching profiles from an editor nothing was typed into.
  ///
  /// Enforced here rather than only in the popover so a second caller cannot route around it.
  ///
  /// Read from the ref, not from `draft`: a click landing in the same tick as a debounced edit must
  /// see the edit. See the `draftRef` comment above.
  const draftBlocks = useCallback(() => draftRef.current != null, []);

  const assertProfileActionAllowed = useCallback((/** @type {string} */ operation) => {
    if (draftRef.current) {
      throw new SceneOperationBlockedError(operation, ["loudnessProfile"]);
    }
  }, []);

  /// This editor is a blocking editor: while a draft is open, preset apply / save / update and
  /// dock entry are all refused. Registered from the provider so it holds for every surface that
  /// can open the draft.
  useBlockingEditor("loudnessProfile", draft != null, true);

  const beginCreate = useCallback(() => {
    if (draftBlocks()) return;
    const document = createProfileDraft();
    draftBaselineRef.current = structuredClone(document);
    resetDraftGeneration();
    putDraft({
      editingId: null,
      document,
      dirty: false,
      authoring: { mode: "create", sourceId: null, draftId: createDraftId() },
    });
    setDiscardOpen(false);
  }, [draftBlocks, putDraft, resetDraftGeneration]);

  const beginEdit = useCallback(
    (id) => {
      if (draftBlocks()) return;
      const found = state.profiles.find((profile) => profile.id === id);
      if (!found) return;
      // Editing a profile's rules must not change which profile is being monitored -- editing from
      // Off should not silently start judging against the edited rules. Capture the selection now
      // so Save can restore it. Create carries no `resumeSelection`: it selects what it made,
      // which is what the user just asked to create.
      draftBaselineRef.current = structuredClone(found);
      resetDraftGeneration();
      putDraft({
        editingId: id,
        resumeSelection: state.active,
        baseDocument: structuredClone(found),
        document: structuredClone(found),
        dirty: false,
        authoring: { mode: "edit", sourceId: id, draftId: createDraftId() },
      });
      setDiscardOpen(false);
    },
    [draftBlocks, putDraft, resetDraftGeneration, state.profiles, state.active]
  );

  const applyDraftDocument = useCallback(
    (mutate) => {
      const prev = draftRef.current;
      if (!prev) return false;
      const document = mutate(prev.document);
      if (JSON.stringify(document) === JSON.stringify(prev.document)) return false;
      draftGenerationRef.current += 1;
      setDraftGeneration(draftGenerationRef.current);
      putDraft({
        ...prev,
        document,
        dirty: JSON.stringify(document) !== JSON.stringify(draftBaselineRef.current),
      });
      return true;
    },
    [putDraft]
  );

  const commitDraftDocument = useCallback(
    (document) => applyDraftDocument(() => structuredClone(document)),
    [applyDraftDocument]
  );

  const inspectDraft = useCallback(() => {
    const current = draftRef.current;
    if (!current) return null;
    return {
      document: structuredClone(current.document),
      draftGeneration: draftGenerationRef.current,
      dirty: current.dirty,
      stale: current.stale === true,
      canUndo: false,
      canRedo: false,
    };
  }, []);

  const editDraft = applyDraftDocument;

  const setDraftName = useCallback(
    (name) => applyDraftDocument((document) => ({ ...document, name })),
    [applyDraftDocument]
  );

  const setDraftReference = useCallback(
    (value) => applyDraftDocument((document) => withReferenceLufs(document, value)),
    [applyDraftDocument]
  );

  const addDraftRule = useCallback(
    (rule = createEmptyRule("integrated")) =>
      applyDraftDocument((document) => ({
        ...document,
        rules: [...(document.rules ?? []), rule],
      })),
    [applyDraftDocument]
  );

  const updateDraftRule = useCallback(
    (index, patch) =>
      applyDraftDocument((document) => ({
        ...document,
        rules: (document.rules ?? []).map((rule, ruleIndex) => {
          if (ruleIndex !== index) return rule;
          const next = { ...rule, ...patch };
          if (
            patch.metricId !== undefined &&
            patch.metricId !== rule.metricId &&
            !Object.hasOwn(patch, "value")
          ) {
            delete next.value;
          }
          return next;
        }),
      })),
    [applyDraftDocument]
  );

  const removeDraftRule = useCallback(
    (index) =>
      applyDraftDocument((document) => ({
        ...document,
        rules: (document.rules ?? []).filter((_, ruleIndex) => ruleIndex !== index),
      })),
    [applyDraftDocument]
  );

  const reorderDraftRules = useCallback(
    (order) =>
      applyDraftDocument((document) => {
        const rules = document.rules ?? [];
        const next = order.map((index) => rules[index]).filter(Boolean);
        return next.length === rules.length ? { ...document, rules: next } : document;
      }),
    [applyDraftDocument]
  );

  const cancelDraft = useCallback(() => {
    draftBaselineRef.current = null;
    putDraft(null);
    setDiscardOpen(false);
  }, [putDraft]);

  const requestDismiss = useCallback(() => {
    const current = draftRef.current;
    if (!current) return;
    if (current.dirty) setDiscardOpen(true);
    else cancelDraft();
  }, [cancelDraft]);

  const keepEditing = useCallback(() => setDiscardOpen(false), []);
  const confirmDiscard = useCallback(() => cancelDraft(), [cancelDraft]);

  /// The only path out of the overlay that writes anything. Insert when `editingId` is null,
  /// replace in place otherwise -- editing twice must not leave two entries behind.
  ///
  /// An `editingId` no longer in the library falls back to inserting. Mapping over an array that
  /// does not contain the id matches nothing, so Save would write nothing and still close the
  /// panel: the user's whole profile, gone with no error. The guards above should keep the draft
  /// and the library in step; this is what happens when they do not.
  const commitPlan = useCallback((planned) => {
    if (!planned || planned.issues?.length > 0) return planned;
    const currentProfiles = stateRef.current;
    if (
      planned.loudnessProfiles &&
      JSON.stringify(planned.loudnessProfiles) !== JSON.stringify(currentProfiles)
    ) {
      const next = normalizeLoudnessProfiles(planned.loudnessProfiles);
      stateRef.current = next;
      setState(next);
      setActiveDocumentSnapshot(resolveActiveDocument(next));
      writeState(next);
    }
    if (planned.presets) {
      const currentPresets = readPresets();
      if (JSON.stringify(planned.presets) !== JSON.stringify(currentPresets)) {
        const patch = {};
        for (const key of Object.keys(planned.presets)) {
          if (JSON.stringify(planned.presets[key]) !== JSON.stringify(currentPresets[key])) {
            patch[key] = planned.presets[key];
          }
        }
        presetsStore.patch(patch);
      }
    }
    return planned;
  }, []);

  const planSelect = useCallback((/** @type {string} */ profileId) => {
    return planLoudnessProfileSelect(stateRef.current, readPresets(), profileId);
  }, []);

  const planCreate = useCallback((document, options) => {
    return planLoudnessProfileCreate(stateRef.current, readPresets(), document, options);
  }, []);

  const planUpdate = useCallback((/** @type {string} */ profileId, document) => {
    return planLoudnessProfileUpdate(stateRef.current, profileId, document);
  }, []);

  const planRename = useCallback((/** @type {string} */ profileId, /** @type {string} */ name) => {
    return planLoudnessProfileRename(stateRef.current, profileId, name);
  }, []);

  const planDelete = useCallback((/** @type {string} */ profileId) => {
    return planLoudnessProfileDelete(stateRef.current, readPresets(), profileId);
  }, []);

  const planReorder = useCallback((profileIds) => {
    return planLoudnessProfileReorder(stateRef.current, profileIds);
  }, []);

  const commitDeletePlan = useCallback(
    (planned) => {
      if (!usesTransactionalPersistence || !planned.affectedPresetIds?.length) {
        return commitPlan(planned);
      }
      // Clear Preset references only once the shared Profile deletion has passed its revision check.
      commitPlan({ ...planned, presets: undefined });
      return flushPersistence().then(() => {
        const { deletedProfile } = planned;
        const linkedPresets = planLoudnessProfileDelete(
          { active: LOUDNESS_PROFILE_OFF, profiles: [deletedProfile] },
          readPresets(),
          deletedProfile.id
        ).presets;
        commitPlan({ ...planned, loudnessProfiles: undefined, presets: linkedPresets });
        return planned;
      });
    },
    [commitPlan]
  );

  const controlSelect = useCallback(
    (profileId) => {
      assertProfileActionAllowed("loudnessProfile.select");
      return commitPlan(planSelect(profileId));
    },
    [assertProfileActionAllowed, commitPlan, planSelect]
  );

  const controlCreate = useCallback(
    (document, { makeId = () => randomUuid() } = {}) => {
      assertProfileActionAllowed("loudnessProfile.create");
      return commitPlan(planCreate(document, { makeId }));
    },
    [assertProfileActionAllowed, commitPlan, planCreate]
  );

  const controlUpdate = useCallback(
    (profileId, document) => {
      assertProfileActionAllowed("loudnessProfile.update");
      return commitPlan(planUpdate(profileId, document));
    },
    [assertProfileActionAllowed, commitPlan, planUpdate]
  );

  const controlRename = useCallback(
    (profileId, name) => {
      assertProfileActionAllowed("loudnessProfile.rename");
      return commitPlan(planRename(profileId, name));
    },
    [assertProfileActionAllowed, commitPlan, planRename]
  );

  const controlDelete = useCallback(
    (profileId) => {
      assertProfileActionAllowed("loudnessProfile.delete");
      return commitDeletePlan(planDelete(profileId));
    },
    [assertProfileActionAllowed, commitDeletePlan, planDelete]
  );

  const controlReorder = useCallback(
    (profileIds) => commitPlan(planReorder(profileIds)),
    [commitPlan, planReorder]
  );

  const finishSaveDraft = useCallback(
    (forControl = false) => {
      const current = draftRef.current;
      if (!current) {
        if (forControl)
          throw Object.assign(new Error("The Profile draft is no longer open."), {
            code: "editorDraftNotFound",
          });
        return;
      }
      if (
        forControl &&
        current.editingId &&
        (current.stale ||
          JSON.stringify(
            stateRef.current.profiles.find(({ id }) => id === current.editingId) ?? null
          ) !== JSON.stringify(current.baseDocument))
      ) {
        throw Object.assign(new Error("The Profile source changed."), { code: "draftStale" });
      }
      if (current.stale && current.editingId) {
        reportLibraryConflict("loudnessProfile", current.document);
        putDraft(null);
        return;
      }
      const normalized = normalizeRuleDocument(current.document);
      if (!normalized) {
        if (forControl)
          throw Object.assign(new Error("The Profile draft cannot be saved."), {
            code: "draftActionUnavailable",
          });
        return;
      }
      const { id: _id, ...document } = normalized;
      const planned = current.editingId
        ? planUpdate(current.editingId, document)
        : planCreate(document, { makeId: () => randomUuid() });
      if (current.editingId && current.resumeSelection !== stateRef.current.active) {
        planned.loudnessProfiles = {
          ...planned.loudnessProfiles,
          active: current.resumeSelection,
        };
        planned.changed = [...planned.changed, "loudnessProfiles.active"];
      }
      if (planned.issues?.length > 0) {
        if (forControl)
          throw Object.assign(new Error("The Profile draft cannot be saved."), {
            code: "draftActionUnavailable",
            details: { issues: planned.issues },
          });
        return;
      }
      commitPlan(planned);
      putDraft(null);
      const saved = planned.profile;
      return {
        savedId: saved.id,
        document: saved,
        changed: planned.changed.length > 0,
        state: planned.loudnessProfiles,
      };
    },
    [commitPlan, planCreate, planUpdate, putDraft]
  );
  const saveDraft = useCallback(() => finishSaveDraft(), [finishSaveDraft]);
  const saveForControl = useCallback(() => finishSaveDraft(true), [finishSaveDraft]);

  // The draft outranks the selection: while one exists, Stats colours, the reference line, the
  // footer and the TP Max marker all follow what the user is typing.
  //
  // Normalized here, and only here. The editor renders `draft.document` raw so its inputs show
  // exactly what was typed; everything that *judges* reads this, and it has to agree with what
  // Save would persist -- otherwise the meter answers "is this threshold sane" about a document
  // the persistence layer would reject.
  const document = useMemo(
    () => (draft ? normalizeRuleDocument(draft.document) : activeDocumentSnapshot),
    [draft, activeDocumentSnapshot]
  );

  /// Blocked under a dirty draft: the draft outranks the selection, so the click would look like it
  /// did nothing while quietly persisting a selection and dirtying the preset.
  const select = useCallback(
    (/** @type {string} */ selection) => {
      if (draftBlocks()) return;
      const { kind, id } = parseSelection(selection);
      commitPlan(planSelect(kind === "profile" ? id : LOUDNESS_PROFILE_OFF));
    },
    [commitPlan, draftBlocks, planSelect]
  );

  const selectOff = useCallback(() => select(LOUDNESS_PROFILE_OFF), [select]);

  /// Deleting the active profile drops the session to Off; normalize would do it anyway, but
  /// doing it here keeps the transition explicit.
  ///
  /// Delete sits two icons from Edit in the same row, so the draft has to be dealt with here: any
  /// open draft blocks the delete. Leaving the panel open on a profile that no longer exists is
  /// how Save came to write nothing at all, and closing it for the user is the discard this whole
  /// guard exists to prevent -- so the click is refused instead, and the panel says why.
  const removeProfile = useCallback(
    (id) => {
      if (draftBlocks()) return;
      void Promise.resolve(commitDeletePlan(planDelete(id))).catch((error) => {
        if (error?.reason !== "conflict")
          console.error("Unable to delete Loudness Profile:", error);
      });
    },
    [commitDeletePlan, draftBlocks, planDelete]
  );

  /// Pure reordering of the library: never touches `active`, so it cannot dirty a preset and
  /// never needs to consult the draft-blocking rule the other library actions enforce.
  const reorderProfiles = useCallback(
    (nextIds) => commitPlan(planReorder(nextIds)),
    [commitPlan, planReorder]
  );

  /// Layout presets snapshot which profile was active, never the library itself -- the same way
  /// a view snapshot records the active theme rather than every theme.
  const snapshotForPreset = useCallback(
    () => ({ loudnessProfileActive: state.active }),
    [state.active]
  );

  /// Preset application must be rejected before mutation while a blocking editor is active.
  /// This function must never discard an editor draft implicitly.
  ///
  /// It used to do the opposite -- cancel the draft, on the grounds that an apply arriving from
  /// elsewhere must win. That made a missed guard upstream destroy user content silently. The
  /// caller (`usePresets.apply`) now refuses the whole operation before touching anything; this
  /// throw is the last line of defence for an entry point that forgets to, and it is a refusal,
  /// not a discard.
  const applyPresetSnapshot = useCallback(
    (snapshot) => {
      if (draftRef.current) {
        throw new SceneOperationBlockedError(SCENE_OPERATIONS.presetApply, ["loudnessProfile"]);
      }
      commit((prev) => (snapshot ? { ...prev, active: snapshot.loudnessProfileActive } : prev));
    },
    [commit]
  );

  /// The selection `applyPresetSnapshot` would leave for a stored one: a profile no longer in the
  /// library falls back to Off. The preset modified state compares against this.
  const normalizePresetSelection = useCallback(
    (raw) => normalizeLoudnessProfileSelection(raw, state.profiles),
    [state.profiles]
  );

  const value = useMemo(
    () => ({
      active: state.active,
      document,
      profiles: state.profiles,
      referenceLufs: document?.referenceLufs ?? null,
      draft,
      draftGeneration,
      discardOpen,
      // The provider already refuses these; the popover renders them disabled because a button
      // that silently does nothing is worse than one that looks disabled.
      draftBlocksLibraryActions: draft != null,
      beginCreate,
      beginEdit,
      editDraft,
      setDraftName,
      setDraftReference,
      addDraftRule,
      updateDraftRule,
      removeDraftRule,
      reorderDraftRules,
      inspectDraft,
      commitDraftDocument,
      cancelDraft,
      requestDismiss,
      keepEditing,
      confirmDiscard,
      saveDraft,
      saveForControl,
      select,
      selectOff,
      removeProfile,
      reorderProfiles,
      snapshotForPreset,
      applyPresetSnapshot,
      normalizePresetSelection,
      control: {
        assertAllowed: assertProfileActionAllowed,
        planSelect,
        planCreate,
        planUpdate,
        planRename,
        planDelete,
        planReorder,
        commit: commitPlan,
        commitDelete: commitDeletePlan,
        select: controlSelect,
        create: controlCreate,
        update: controlUpdate,
        rename: controlRename,
        delete: controlDelete,
        reorder: controlReorder,
      },
    }),
    [
      state,
      document,
      draft,
      draftGeneration,
      discardOpen,
      beginCreate,
      beginEdit,
      editDraft,
      setDraftName,
      setDraftReference,
      addDraftRule,
      updateDraftRule,
      removeDraftRule,
      reorderDraftRules,
      inspectDraft,
      commitDraftDocument,
      cancelDraft,
      requestDismiss,
      keepEditing,
      confirmDiscard,
      saveDraft,
      saveForControl,
      select,
      selectOff,
      removeProfile,
      reorderProfiles,
      snapshotForPreset,
      applyPresetSnapshot,
      normalizePresetSelection,
      assertProfileActionAllowed,
      planSelect,
      planCreate,
      planUpdate,
      planRename,
      planDelete,
      planReorder,
      commitPlan,
      controlSelect,
      controlCreate,
      controlUpdate,
      controlRename,
      controlDelete,
      commitDeletePlan,
      controlReorder,
    ]
  );

  return (
    <LoudnessProfileContext.Provider value={value}>
      <PanelProfile value={value.document ?? null}>{children}</PanelProfile>
    </LoudnessProfileContext.Provider>
  );
}

/** Fixed, side-effect-free Profile context for trusted visual fixtures. */
export function LoudnessProfilePreviewProvider({ document, children }) {
  // Only what a panel reads. A fixture has no library to edit, so the operations are left out, and
  // nothing mounted under this provider calls them.
  const value = useMemo(
    () =>
      /** @type {LoudnessProfileApi} */ (
        /** @type {Partial<LoudnessProfileApi>} */ ({
          document,
          referenceLufs: document?.referenceLufs ?? null,
          draft: null,
          active: "preview",
          profiles: document ? [document] : [],
        })
      ),
    [document]
  );
  return (
    <LoudnessProfileContext.Provider value={value}>
      <PanelProfile value={value.document ?? null}>{children}</PanelProfile>
    </LoudnessProfileContext.Provider>
  );
}

/// Throws outside the provider on purpose: a component rendered outside it would silently read a
/// second, unshared copy of the profile, which is exactly the dock/main split this owner exists
/// to prevent.
export function useLoudnessProfile() {
  const value = useContext(LoudnessProfileContext);
  if (!value) throw new Error("useLoudnessProfile must be used inside LoudnessProfileProvider");
  return value;
}
