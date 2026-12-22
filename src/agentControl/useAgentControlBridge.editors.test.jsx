/** @vitest-environment jsdom */
import {
  adapter,
  makeTheme,
  seedThemeLibrary,
  request,
  mountWithProfiles,
  mountWithThemes,
  mount,
  waitUntilReady,
  send,
} from "./agentControlBridgeTestHarness.jsx";
import { describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { presetsStore, settingsStore, themesStore } from "../persistence/index.js";
import { BUILTIN_THEMES_V2 } from "../theme/builtinThemesV2.js";

describe("useAgentControlBridge", () => {
  it("describes and inspects only the exact mounted editor draft without exposing its internal id", async () => {
    const inspect = vi.fn(() => ({
      document: { id: "internal", name: "Draft", referenceLufs: -23, rules: [] },
      draftGeneration: 4,
      dirty: true,
      stale: false,
      canUndo: false,
      canRedo: false,
    }));
    mount({
      agentEditorDraft: { inspect },
      agentUi: {
        inspectUi: () => ({
          uiGeneration: 8,
          surfaces: [
            {
              surfaceId: `ui-${"a".repeat(16)}`,
              kind: "loudnessProfileEditor",
              target: { intent: "create", draftId: "draft-public" },
            },
          ],
        }),
      },
    });
    await waitUntilReady();

    const described = await send(
      request("editorDraft.describe", { kind: "loudness-profile" }, "draft-describe")
    );
    expect(described.result).toMatchObject({
      revision: 0,
      kind: "loudnessProfile",
      history: { undo: false, redo: false },
      operations: expect.arrayContaining(["setName", "addRule", "reorderRules"]),
    });

    const inspected = await send(
      request(
        "editorDraft.inspect",
        { kind: "loudness-profile", surfaceId: `ui-${"a".repeat(16)}` },
        "draft-inspect"
      )
    );
    expect(inspect).toHaveBeenCalledWith("loudnessProfile", `ui-${"a".repeat(16)}`);
    expect(inspected.result).toMatchObject({
      revision: 0,
      uiGeneration: 8,
      draftGeneration: 4,
      kind: "loudnessProfile",
      surfaceId: `ui-${"a".repeat(16)}`,
      dirty: true,
      stale: false,
      document: { name: "Draft", referenceLufs: -23, rules: [] },
      target: { intent: "create", draftId: "draft-public" },
    });
    expect(inspected.result.document).not.toHaveProperty("id");
  });

  it("checks all three tokens before one atomic Theme patch and leaves revision unchanged", async () => {
    const surfaceId = `ui-${"a".repeat(16)}`;
    let uiGeneration = 5;
    let snapshot = {
      document: {
        ...structuredClone(BUILTIN_THEMES_V2["plvs-dark"]),
        id: "custom-draft",
        name: "Before",
      },
      draftGeneration: 2,
      dirty: false,
      stale: false,
      canUndo: false,
      canRedo: false,
    };
    const commit = vi.fn((kind, exactSurfaceId, document) => {
      expect([kind, exactSurfaceId]).toEqual(["theme", surfaceId]);
      snapshot = {
        ...snapshot,
        document,
        draftGeneration: 3,
        dirty: true,
        canUndo: true,
      };
      uiGeneration = 6;
      return true;
    });
    mount({
      agentEditorDraft: {
        inspect: () => structuredClone(snapshot),
        commit,
      },
      agentUi: {
        inspectUi: () => ({
          uiGeneration,
          topSurfaceId: surfaceId,
          surfaces: [
            {
              surfaceId,
              kind: "themeEditor",
              dirty: snapshot.dirty,
              target: { draftId: "draft-public" },
            },
          ],
        }),
      },
    });
    await waitUntilReady();

    const stale = await send(
      request(
        "editorDraft.patch",
        {
          kind: "theme",
          surfaceId,
          patch: { operations: [{ op: "setName", name: "After" }] },
          expectedRevision: 0,
          expectedUiGeneration: 5,
          expectedDraftGeneration: 1,
        },
        "draft-stale"
      )
    );
    expect(stale.error.data.reason).toBe("draftGenerationConflict");
    expect(commit).not.toHaveBeenCalled();

    const changed = await send(
      request(
        "editorDraft.patch",
        {
          kind: "theme",
          surfaceId,
          patch: { operations: [{ op: "setName", name: "After" }] },
          expectedRevision: 0,
          expectedUiGeneration: 5,
          expectedDraftGeneration: 2,
        },
        "draft-patch"
      )
    );
    expect(commit).toHaveBeenCalledTimes(1);
    expect(changed.result).toMatchObject({
      changed: true,
      action: "editorDraft.patch",
      revision: 0,
      uiGeneration: 6,
      draftGeneration: 3,
      dirty: true,
      document: { name: "After" },
    });
  });

  it.each(["theme", "loudness-profile"])(
    "saves %s through the real owner, flushes, and closes the exact draft",
    async (kind) => {
      const surfaceId = `ui-${"a".repeat(16)}`;
      let view;
      const owner = () => (kind === "theme" ? view.theme.editor : view.profile);
      const isOpen = () =>
        kind === "theme" ? view.theme.editor.isEditing : view.profile.draft != null;
      const flush = vi.fn(async () => {});
      const options = {
        flush,
        agentEditorDraft: {
          inspect: () => owner().inspectDraft(),
          save: () => owner().saveForControl(),
        },
        agentUi: {
          inspectUi: () => ({
            uiGeneration: isOpen() ? 3 : 4,
            topSurfaceId: isOpen() ? surfaceId : null,
            surfaces: isOpen() ? [{ surfaceId }] : [],
            activeBlockingEditors: isOpen() ? [kind === "theme" ? "theme" : "loudnessProfile"] : [],
          }),
        },
      };
      view = kind === "theme" ? mountWithThemes(options) : mountWithProfiles(options);
      await waitUntilReady();
      act(() => {
        if ("theme" in view) view.theme.createCustomTheme();
        else view.profile.beginCreate();
      });
      act(() => {
        if (kind === "theme") owner().setName("Saved Draft");
        else owner().setDraftName("Saved Draft");
      });
      const baseline = await send(request("app.inspect", {}, "save-baseline"));
      const params = {
        kind,
        surfaceId,
        expectedRevision: baseline.result.revision,
        expectedUiGeneration: 3,
        expectedDraftGeneration: owner().inspectDraft().draftGeneration,
      };
      const result = await send(request("editorDraft.save", params, "save-draft"));
      expect(result.error).toBeUndefined();
      expect(result.result).toMatchObject({
        action: "editorDraft.save",
        status: "completed",
        changed: true,
        revision: baseline.result.revision + 1,
        uiGeneration: 4,
        document: { name: "Saved Draft" },
      });
      expect(flush).toHaveBeenCalledTimes(1);
      expect(isOpen()).toBe(false);
      const replay = await send(request("editorDraft.save", params, "save-replay"));
      expect(replay.error.data.reason).toBe("revisionConflict");
      expect(flush).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    [{ expectedRevision: 9 }, {}, "revisionConflict"],
    [{ expectedUiGeneration: 9 }, {}, "uiGenerationConflict"],
    [{ expectedDraftGeneration: 9 }, {}, "draftGenerationConflict"],
    [{}, { stale: true }, "draftStale"],
  ])("refuses Save before mutation for %j and draft %j (%s)", async (overrides, draft, reason) => {
    const surfaceId = `ui-${"a".repeat(16)}`;
    const save = vi.fn();
    const flush = vi.fn();
    mount({
      flush,
      agentEditorDraft: { inspect: () => ({ draftGeneration: 2, ...draft }), save },
      agentUi: {
        inspectUi: () => ({ uiGeneration: 3, topSurfaceId: surfaceId, surfaces: [{ surfaceId }] }),
      },
    });
    await waitUntilReady();
    const result = await send(
      request(
        "editorDraft.save",
        {
          kind: "theme",
          surfaceId,
          expectedRevision: 0,
          expectedUiGeneration: 3,
          expectedDraftGeneration: 2,
          ...overrides,
        },
        "refused-save"
      )
    );
    expect(result.error.data.reason).toBe(reason);
    expect(save).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("reports the saved resource and committed revision when persistence fails", async () => {
    const surfaceId = `ui-${"a".repeat(16)}`;
    let view;
    const flush = vi.fn(async () => {
      throw new Error("disk unavailable");
    });
    view = mountWithThemes({
      flush,
      agentEditorDraft: {
        inspect: () => view.theme.editor.inspectDraft(),
        save: () => view.theme.editor.saveForControl(),
      },
      agentUi: {
        inspectUi: () => ({
          uiGeneration: 3,
          topSurfaceId: surfaceId,
          surfaces: view.theme.editor.isEditing ? [{ surfaceId }] : [],
        }),
      },
    });
    await waitUntilReady();
    act(() => view.theme.createCustomTheme());
    const response = await send(
      request(
        "editorDraft.save",
        {
          kind: "theme",
          surfaceId,
          expectedRevision: 0,
          expectedUiGeneration: 3,
          expectedDraftGeneration: 0,
        },
        "save-disk-error"
      )
    );
    expect(response.error.data).toMatchObject({
      reason: "persistenceFailed",
      details: {
        stateCommitted: true,
        savedId: "custom-editor",
        revision: 1,
      },
    });
    expect(view.theme.editor.isEditing).toBe(false);
    expect(themesStore.read().themes["custom-editor"]).toBeDefined();
  });

  it("refuses Save underneath a nested decision without invoking its owner", async () => {
    const surfaceId = `ui-${"a".repeat(16)}`;
    const save = vi.fn();
    const flush = vi.fn();
    mount({
      flush,
      agentEditorDraft: { inspect: () => ({ draftGeneration: 0 }), save },
      agentUi: {
        inspectUi: () => ({
          uiGeneration: 3,
          topSurfaceId: `ui-${"b".repeat(16)}`,
          surfaces: [{ surfaceId }],
        }),
      },
    });
    await waitUntilReady();
    const response = await send(
      request(
        "editorDraft.save",
        {
          kind: "theme",
          surfaceId,
          expectedRevision: 0,
          expectedUiGeneration: 3,
          expectedDraftGeneration: 0,
        },
        "save-nested"
      )
    );
    expect(response.error.data.reason).toBe("uiConflict");
    expect(save).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("closes an unchanged saved draft without a persistence write or revision increment", async () => {
    const surfaceId = `ui-${"a".repeat(16)}`;
    let view;
    const flush = vi.fn();
    view = mountWithThemes({
      flush,
      agentEditorDraft: {
        inspect: () => view.theme.editor.inspectDraft(),
        save: () => view.theme.editor.saveForControl(),
      },
      agentUi: {
        inspectUi: () => ({
          uiGeneration: 3,
          topSurfaceId: surfaceId,
          surfaces: view.theme.editor.isEditing ? [{ surfaceId }] : [],
        }),
      },
    });
    await waitUntilReady();
    act(() => view.theme.createCustomTheme());
    act(() => view.theme.editor.save());
    act(() => view.theme.editCustomTheme("custom-editor"));
    const baseline = await send(request("app.inspect", {}, "clean-save-baseline"));
    const response = await send(
      request(
        "editorDraft.save",
        {
          kind: "theme",
          surfaceId,
          expectedRevision: baseline.result.revision,
          expectedUiGeneration: 3,
          expectedDraftGeneration: 0,
        },
        "clean-save"
      )
    );
    expect(response.result).toMatchObject({
      status: "completed",
      changed: false,
      revision: baseline.result.revision,
    });
    expect(flush).not.toHaveBeenCalled();
    expect(view.theme.editor.isEditing).toBe(false);
  });

  it("rescues persistence and identifies the saved resource when editor closure is not observed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const surfaceId = `ui-${"a".repeat(16)}`;
      let view;
      const flush = vi.fn(async () => {});
      view = mountWithThemes({
        flush,
        agentEditorDraft: {
          inspect: () => view.theme.editor.inspectDraft(),
          save: () => view.theme.editor.saveForControl(),
        },
        agentUi: {
          inspectUi: () => ({
            uiGeneration: 3,
            topSurfaceId: surfaceId,
            surfaces: [{ surfaceId }],
          }),
        },
      });
      await waitUntilReady();
      act(() => view.theme.createCustomTheme());
      await act(async () => {
        adapter.handler(
          request(
            "editorDraft.save",
            {
              kind: "theme",
              surfaceId,
              expectedRevision: 0,
              expectedUiGeneration: 3,
              expectedDraftGeneration: 0,
            },
            "save-not-observed"
          )
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      const response = adapter.responses.find(({ requestId }) => requestId === "save-not-observed");
      expect(response.error.data).toMatchObject({
        reason: "commitNotObserved",
        details: {
          stateCommitted: true,
          persisted: true,
          savedId: "custom-editor",
          revision: 1,
        },
      });
      expect(flush).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("Theme Control", () => {
    function authoring(name = "Studio", overrides = {}) {
      const { id: _id, ...document } = makeTheme("unused", name);
      return { ...document, ...overrides };
    }

    it("inspects Appearance and describes built-in and custom current documents", async () => {
      seedThemeLibrary([makeTheme("custom-studio", "Studio")]);
      mountWithThemes();
      await waitUntilReady();

      const inspected = await send(request("theme.inspect", {}, "theme-inspect"));
      const builtin = await send(
        request("theme.describe", { themeId: "plvs-dark" }, "theme-describe-builtin")
      );
      const custom = await send(
        request("theme.describe", { themeId: "custom-studio" }, "theme-describe-custom")
      );

      expect(inspected.result).toEqual({
        revision: 0,
        appearance: { mode: "system", selectedThemeId: null, resolvedThemeId: "plvs-dark" },
      });
      expect(builtin.result).toMatchObject({
        revision: 0,
        theme: { id: "plvs-dark", formatVersion: 2, semanticsVersion: 6 },
        kind: "builtin",
        active: true,
        index: null,
      });
      expect(custom.result).toMatchObject({
        theme: {
          id: "custom-studio",
          name: "Studio",
          formatVersion: 2,
          semanticsVersion: 6,
        },
        kind: "custom",
        active: false,
        index: 0,
      });
      expect(builtin.result.theme).not.toHaveProperty("roles");
      const missing = await send(
        request("theme.describe", { themeId: "missing" }, "theme-describe-missing")
      );
      expect(missing.error.data.reason).toBe("themeNotFound");
    });

    it("selects, follows System, creates, updates, renames, duplicates, reorders, and deletes", async () => {
      const flush = vi.fn(async () => {});
      mountWithThemes({ flush });
      await waitUntilReady();
      let revision = 0;

      let response = await send(
        request(
          "theme.select",
          { themeId: "plvs-light", expectedRevision: revision },
          "theme-select"
        )
      );
      revision = response.result.revision;
      expect(response.result.state.appearance).toMatchObject({
        mode: "fixed",
        selectedThemeId: "plvs-light",
      });

      response = await send(
        request("theme.followSystem", { expectedRevision: revision }, "theme-follow")
      );
      revision = response.result.revision;
      expect(response.result.state.appearance.mode).toBe("system");

      response = await send(
        request(
          "theme.create",
          { document: authoring("Created"), expectedRevision: revision },
          "theme-create"
        )
      );
      expect(response.error).toBeUndefined();
      revision = response.result.revision;
      const createdId = response.result.plan.theme.id;
      expect(createdId).toMatch(/^custom-/);
      expect(response.result.state.appearance.selectedThemeId).toBe(createdId);

      response = await send(
        request(
          "theme.update",
          {
            themeId: createdId,
            document: authoring("Updated", {
              core: { ...authoring().core, workspace: "#111111" },
            }),
            expectedRevision: revision,
          },
          "theme-update"
        )
      );
      revision = response.result.revision;
      expect(response.result.plan.theme).toMatchObject({ id: createdId, name: "Updated" });
      expect(response.result.state.appearance.selectedThemeId).toBe(createdId);

      response = await send(
        request(
          "theme.rename",
          { themeId: createdId, name: "Renamed", expectedRevision: revision },
          "theme-rename"
        )
      );
      revision = response.result.revision;
      expect(response.result.plan.theme.name).toBe("Renamed");

      response = await send(
        request(
          "theme.duplicate",
          { themeId: "plvs-dark", name: "Dark Copy", expectedRevision: revision },
          "theme-duplicate"
        )
      );
      revision = response.result.revision;
      const duplicateId = response.result.plan.theme.id;
      expect(response.result.plan.source.kind).toBe("builtin");
      expect(response.result.state.appearance.selectedThemeId).toBe(duplicateId);

      response = await send(
        request(
          "theme.reorder",
          { themeIds: [duplicateId, createdId], expectedRevision: revision },
          "theme-reorder"
        )
      );
      revision = response.result.revision;
      expect(response.result.plan.themeIds).toEqual([duplicateId, createdId]);

      response = await send(
        request(
          "theme.delete",
          { themeId: duplicateId, expectedRevision: revision },
          "theme-delete"
        )
      );
      expect(response.result.plan.fallbackThemeId).toBe("plvs-dark");
      expect(response.result.state.appearance).toMatchObject({
        mode: "fixed",
        selectedThemeId: "plvs-dark",
      });
      expect(response.result.revision).toBe(8);
      expect(flush).toHaveBeenCalledTimes(8);
    });

    it("keeps dry-run and no-op side-effect free and enforces revision and permissions", async () => {
      const flush = vi.fn(async () => {});
      mountWithThemes({ flush });
      await waitUntilReady();

      const preview = await send(
        request(
          "theme.create",
          { document: authoring("Preview"), expectedRevision: 0, dryRun: true },
          "theme-create-preview"
        )
      );
      expect(preview.result).toMatchObject({ dryRun: true, revision: 0, changed: true });
      expect(preview.result.plan).not.toHaveProperty("theme");
      expect(preview.result.state.themes.filter(({ kind }) => kind === "custom")).toEqual([]);

      const noOp = await send(
        request("theme.followSystem", { expectedRevision: 0 }, "theme-follow-noop")
      );
      expect(noOp.result).toMatchObject({ changed: false, revision: 0 });

      const stale = await send(
        request("theme.select", { themeId: "plvs-dark", expectedRevision: 9 }, "theme-select-stale")
      );
      expect(stale.error.data.reason).toBe("revisionConflict");

      const immutable = await send(
        request(
          "theme.update",
          { themeId: "plvs-dark", document: authoring(), expectedRevision: 0 },
          "theme-update-builtin"
        )
      );
      expect(immutable.error.data.reason).toBe("themeNotMutable");

      const invalid = await send(
        request(
          "theme.create",
          { document: { ...authoring(), id: "claimed" }, expectedRevision: 0 },
          "theme-create-invalid"
        )
      );
      expect(invalid.error.data).toMatchObject({
        reason: "invalidTheme",
        details: { issues: [expect.objectContaining({ path: "$.id" })] },
      });
      expect(flush).not.toHaveBeenCalled();
    });

    it("blocks conflicting mutations before draft, stores, preview, ID, or persistence changes", async () => {
      const flush = vi.fn(async () => {});
      const view = mountWithThemes({ flush });
      await waitUntilReady();
      act(() => view.theme.editor.beginCreate("Draft"));
      const beforeDraft = structuredClone(view.theme.editor.draft);
      const beforeSettings = settingsStore.read();
      const beforeThemes = themesStore.read();

      const response = await send(
        request(
          "theme.create",
          { document: authoring("Blocked"), expectedRevision: 0 },
          "theme-create-blocked"
        )
      );
      expect(response.error.data).toMatchObject({
        reason: "editorActive",
        details: { editors: ["theme"] },
      });
      expect(view.theme.editor.draft).toEqual(beforeDraft);
      expect(settingsStore.read()).toEqual(beforeSettings);
      expect(themesStore.read()).toEqual(beforeThemes);
      expect(flush).not.toHaveBeenCalled();

      const reordered = await send(
        request("theme.reorder", { themeIds: [], expectedRevision: 0 }, "theme-reorder-editor")
      );
      expect(reordered.result.changed).toBe(false);
    });

    it("reports committed state and revision when persistence fails", async () => {
      const flush = vi.fn(async () => {
        throw new Error("disk full");
      });
      mountWithThemes({ flush });
      await waitUntilReady();
      const response = await send(
        request(
          "theme.select",
          { themeId: "plvs-light", expectedRevision: 0 },
          "theme-persistence-failure"
        )
      );
      expect(response.error).toMatchObject({
        code: -32030,
        data: {
          reason: "persistenceFailed",
          details: { stateCommitted: true, revision: 1 },
        },
      });
    });
  });

  describe("Loudness Profile control", () => {
    const PROFILE_A = { id: "prof-a", name: "A", referenceLufs: -23, rules: [] };
    const PROFILE_B = { id: "prof-b", name: "B", referenceLufs: null, rules: [] };
    const DOCUMENT = {
      name: "Broadcast",
      referenceLufs: -24,
      rules: [{ metricId: "truePeak", op: ">", value: -1, severity: "warn" }],
    };

    function seedProfiles(active = "off") {
      settingsStore.patch({ loudnessProfiles: { active, profiles: [PROFILE_A, PROFILE_B] } });
    }

    it("describes a complete normalized Profile", async () => {
      seedProfiles("profile:prof-a");
      mountWithProfiles();
      await waitUntilReady();

      const response = await send(
        request("loudnessProfile.describe", { profileId: "prof-a" }, "profile-describe")
      );
      expect(response.result).toEqual({
        revision: 0,
        profile: PROFILE_A,
        active: true,
        index: 0,
      });
    });

    it("selects a Profile when the stored Preset record is dirty but no Preset is active", async () => {
      // Editing a panel with no active Preset leaves `dirty: true` in the store, which the app
      // renders as not dirty. The selection plan reads the store; the settlement must wait for
      // what the app renders, or it waits for a Preset state that can never appear.
      seedProfiles();
      presetsStore.patch({ list: [], activeId: null, dirty: true });
      const flush = vi.fn(async () => {});
      mountWithProfiles({ flush });
      await waitUntilReady();

      const response = await send(
        request(
          "loudnessProfile.select",
          { profileId: "prof-a", expectedRevision: 0 },
          "profile-select-stale-dirty"
        )
      );

      expect(response.error).toBeUndefined();
      expect(response.result).toMatchObject({ changed: true, revision: 1 });
      expect(settingsStore.read().loudnessProfiles.active).toBe("profile:prof-a");
      expect(flush).toHaveBeenCalledTimes(1);
    }, 8000);

    it("executes select/create/update/rename/reorder/delete with one revision and flush each", async () => {
      seedProfiles();
      presetsStore.patch({
        list: [{ id: "preset-a", loudnessProfileActive: "profile:prof-a" }],
        activeId: "preset-a",
        dirty: false,
      });
      const flush = vi.fn(async () => {});
      mountWithProfiles({ flush });
      await waitUntilReady();

      const selected = await send(
        request(
          "loudnessProfile.select",
          { profileId: "prof-a", expectedRevision: 0 },
          "profile-select"
        )
      );
      expect(selected.result).toMatchObject({
        dryRun: false,
        revision: 1,
        changed: true,
        plan: { from: null, to: "prof-a" },
        state: { activeId: "prof-a" },
      });

      const created = await send(
        request(
          "loudnessProfile.create",
          { document: DOCUMENT, expectedRevision: 1 },
          "profile-create"
        )
      );
      const createdId = created.result.plan.profile.id;
      expect(created.result).toMatchObject({
        revision: 2,
        plan: { document: DOCUMENT, selectCreated: true },
        state: { activeId: createdId },
      });

      const updated = await send(
        request(
          "loudnessProfile.update",
          { profileId: "prof-a", document: DOCUMENT, expectedRevision: 2 },
          "profile-update"
        )
      );
      expect(updated.result).toMatchObject({
        revision: 3,
        plan: { profile: { id: "prof-a", ...DOCUMENT } },
        state: { activeId: createdId },
      });

      const renamed = await send(
        request(
          "loudnessProfile.rename",
          { profileId: "prof-a", name: "  Renamed  ", expectedRevision: 3 },
          "profile-rename"
        )
      );
      expect(renamed.result).toMatchObject({
        revision: 4,
        plan: { profile: { id: "prof-a", name: "Renamed" } },
      });

      const reordered = await send(
        request(
          "loudnessProfile.reorder",
          { profileIds: [createdId, "prof-b", "prof-a"], expectedRevision: 4 },
          "profile-reorder"
        )
      );
      expect(reordered.result).toMatchObject({
        revision: 5,
        plan: { profileIds: [createdId, "prof-b", "prof-a"] },
      });

      const deleted = await send(
        request(
          "loudnessProfile.delete",
          { profileId: "prof-a", expectedRevision: 5 },
          "profile-delete"
        )
      );
      expect(deleted.result).toMatchObject({
        revision: 6,
        plan: {
          deletedProfile: { id: "prof-a", name: "Renamed" },
          selectionFallsBackToOff: false,
          affectedPresetIds: ["preset-a"],
        },
      });
      expect(presetsStore.read().list[0].loudnessProfileActive).toBe("off");
      expect(flush).toHaveBeenCalledTimes(6);
    });

    it("dry-runs and no-ops without allocation, mutation, revision, or persistence", async () => {
      seedProfiles("profile:prof-a");
      const flush = vi.fn(async () => {});
      mountWithProfiles({ flush });
      await waitUntilReady();
      const before = structuredClone(settingsStore.read());

      const dryRun = await send(
        request(
          "loudnessProfile.create",
          { document: DOCUMENT, expectedRevision: 0, dryRun: true },
          "profile-create-dry"
        )
      );
      expect(dryRun.result).toMatchObject({
        dryRun: true,
        revision: 0,
        changed: true,
        plan: { document: DOCUMENT, selectCreated: true },
      });
      expect(dryRun.result.plan).not.toHaveProperty("profile");

      const noOp = await send(
        request(
          "loudnessProfile.select",
          { profileId: "prof-a", expectedRevision: 0 },
          "profile-select-noop"
        )
      );
      expect(noOp.result).toMatchObject({ changed: false, revision: 0 });
      expect(settingsStore.read()).toEqual(before);
      expect(flush).not.toHaveBeenCalled();
    });

    it("dry-runs every mutation through its real planner without changing either store", async () => {
      seedProfiles();
      presetsStore.patch({
        list: [{ id: "preset-a", loudnessProfileActive: "profile:prof-a" }],
        activeId: "preset-a",
        dirty: false,
      });
      const flush = vi.fn(async () => {});
      mountWithProfiles({ flush });
      await waitUntilReady();
      const settingsBefore = structuredClone(settingsStore.read());
      const presetsBefore = structuredClone(presetsStore.read());
      const cases = [
        ["loudnessProfile.select", { profileId: "prof-a" }],
        ["loudnessProfile.create", { document: DOCUMENT }],
        ["loudnessProfile.update", { profileId: "prof-a", document: DOCUMENT }],
        ["loudnessProfile.rename", { profileId: "prof-a", name: "Renamed" }],
        ["loudnessProfile.delete", { profileId: "prof-a" }],
        ["loudnessProfile.reorder", { profileIds: ["prof-b", "prof-a"] }],
      ];

      for (const [method, params] of cases) {
        const response = await send(
          request(
            method,
            { .../** @type {object} */ (params), expectedRevision: 0, dryRun: true },
            `dry-${method}`
          )
        );
        expect(response.result).toMatchObject({
          dryRun: true,
          revision: 0,
          changed: true,
          warnings: [],
          plan: expect.any(Object),
          state: { profiles: expect.any(Array) },
        });
      }
      expect(settingsStore.read()).toEqual(settingsBefore);
      expect(presetsStore.read()).toEqual(presetsBefore);
      expect(flush).not.toHaveBeenCalled();
    });

    it("detects normalized select, update, rename, and reorder no-ops", async () => {
      seedProfiles("profile:prof-a");
      const flush = vi.fn(async () => {});
      mountWithProfiles({ flush });
      await waitUntilReady();
      for (const [method, params] of [
        ["loudnessProfile.select", { profileId: "prof-a" }],
        [
          "loudnessProfile.update",
          {
            profileId: "prof-a",
            document: { name: " A ", referenceLufs: -23, rules: [] },
          },
        ],
        ["loudnessProfile.rename", { profileId: "prof-a", name: " A " }],
        ["loudnessProfile.reorder", { profileIds: ["prof-a", "prof-b"] }],
      ]) {
        const response = await send(
          request(
            method,
            { .../** @type {object} */ (params), expectedRevision: 0 },
            `noop-${method}`
          )
        );
        expect(response.result).toMatchObject({ dryRun: false, changed: false, revision: 0 });
      }
      expect(flush).not.toHaveBeenCalled();
    });

    it("rejects a stale revision before planning every mutation", async () => {
      seedProfiles();
      const settingsBefore = structuredClone(settingsStore.read());
      mountWithProfiles();
      await waitUntilReady();
      for (const [method, params] of [
        ["loudnessProfile.select", { profileId: "prof-a" }],
        ["loudnessProfile.create", { document: DOCUMENT }],
        ["loudnessProfile.update", { profileId: "prof-a", document: DOCUMENT }],
        ["loudnessProfile.rename", { profileId: "prof-a", name: "Renamed" }],
        ["loudnessProfile.delete", { profileId: "prof-a" }],
        ["loudnessProfile.reorder", { profileIds: ["prof-b", "prof-a"] }],
      ]) {
        const response = await send(
          request(
            method,
            { .../** @type {object} */ (params), expectedRevision: 9 },
            `stale-${method}`
          )
        );
        expect(response.error.data.reason).toBe("revisionConflict");
      }
      expect(settingsStore.read()).toEqual(settingsBefore);
    });

    it("maps validation, missing target, permutation, and stale revision failures", async () => {
      seedProfiles();
      mountWithProfiles();
      await waitUntilReady();
      const invalid = await send(
        request(
          "loudnessProfile.create",
          { document: { name: "", referenceLufs: 4, rules: [] }, expectedRevision: 0 },
          "profile-invalid"
        )
      );
      expect(invalid.error.data).toMatchObject({
        reason: "invalidProfile",
        details: { issues: expect.any(Array) },
      });
      const missing = await send(
        request(
          "loudnessProfile.delete",
          { profileId: "missing", expectedRevision: 0 },
          "profile-missing"
        )
      );
      expect(missing.error.data.reason).toBe("loudnessProfileNotFound");
      const permutation = await send(
        request(
          "loudnessProfile.reorder",
          { profileIds: ["prof-a"], expectedRevision: 0 },
          "profile-permutation"
        )
      );
      expect(permutation.error.data.reason).toBe("invalidPermutation");
      const stale = await send(
        request(
          "loudnessProfile.select",
          { profileId: "off", expectedRevision: 9 },
          "profile-stale"
        )
      );
      expect(stale.error.data.reason).toBe("revisionConflict");
    });

    it("refuses blocked mutations before Settings or Presets change while allowing reorder", async () => {
      seedProfiles();
      presetsStore.patch({ list: [], activeId: null, dirty: false });
      const view = mountWithProfiles();
      await waitUntilReady();
      act(() => view.profile.beginEdit("prof-a"));
      const settingsBefore = structuredClone(settingsStore.read());
      const presetsBefore = structuredClone(presetsStore.read());

      for (const [method, params] of [
        ["loudnessProfile.select", { profileId: "prof-a" }],
        ["loudnessProfile.create", { document: DOCUMENT }],
        ["loudnessProfile.update", { profileId: "prof-a", document: DOCUMENT }],
        ["loudnessProfile.rename", { profileId: "prof-a", name: "Name" }],
        ["loudnessProfile.delete", { profileId: "prof-a" }],
      ]) {
        const response = await send(
          request(
            method,
            { .../** @type {object} */ (params), expectedRevision: 0 },
            `blocked-${method}`
          )
        );
        expect(response.error.data).toMatchObject({
          reason: "editorActive",
          details: { editors: ["loudnessProfile"] },
        });
        expect(settingsStore.read()).toEqual(settingsBefore);
        expect(presetsStore.read()).toEqual(presetsBefore);
      }

      const reorder = await send(
        request(
          "loudnessProfile.reorder",
          { profileIds: ["prof-b", "prof-a"], expectedRevision: 0 },
          "blocked-reorder"
        )
      );
      expect(reorder.result.changed).toBe(true);
      expect(view.profile.draft).not.toBe(null);
    });

    it("reports persistence failure after a committed Profile mutation", async () => {
      seedProfiles();
      const flush = vi.fn(async () => {
        throw new Error("disk full");
      });
      mountWithProfiles({ flush });
      await waitUntilReady();

      const response = await send(
        request(
          "loudnessProfile.rename",
          { profileId: "prof-a", name: "Renamed", expectedRevision: 0 },
          "profile-persistence"
        )
      );
      expect(response.error).toMatchObject({
        data: {
          reason: "persistenceFailed",
          details: { stateCommitted: true, revision: 1 },
        },
      });
      expect(settingsStore.read().loudnessProfiles.profiles[0].name).toBe("Renamed");
    });

    it.each([
      ["select", "loudnessProfile.select", { profileId: "prof-a" }],
      ["create", "loudnessProfile.create", { document: DOCUMENT }],
      ["update", "loudnessProfile.update", { profileId: "prof-a", document: DOCUMENT }],
      ["rename", "loudnessProfile.rename", { profileId: "prof-a", name: "Renamed" }],
      ["delete", "loudnessProfile.delete", { profileId: "prof-a" }],
      ["reorder", "loudnessProfile.reorder", { profileIds: ["prof-b", "prof-a"] }],
    ])("reports committed revision when %s persistence fails", async (_name, method, params) => {
      seedProfiles();
      presetsStore.patch({ list: [], activeId: "preset-a", dirty: false });
      const flush = vi.fn(async () => {
        throw new Error("disk full");
      });
      mountWithProfiles({ flush });
      await waitUntilReady();

      const response = await send(
        request(method, { ...params, expectedRevision: 0 }, `flush-${method}`)
      );
      expect(response.error).toMatchObject({
        data: {
          reason: "persistenceFailed",
          details: { stateCommitted: true, revision: 1 },
        },
      });
    });
  });
});
