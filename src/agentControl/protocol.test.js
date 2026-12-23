import { describe, expect, it } from "vitest";
import {
  DEVICE_CONTROL_METHODS,
  isDeviceMutation,
  isDeviceQuery,
  normalizeAgentControlRequest,
} from "./protocol.js";
import { runningAppCommandEntries } from "./commandManifest.js";
import { canonicalManifestParams } from "./commandManifestTestFixtures.js";

function request(method, params = {}) {
  return { jsonrpc: "2.0", id: "req-1", method, params };
}

describe("normalizeAgentControlRequest", () => {
  it("requires exact scroll destinations, named targets and both UI tokens", () => {
    const base = { target: "scroll:settings", expectedRevision: 1, expectedUiGeneration: 2 };
    const valid = (params, method = "ui.scroll") =>
      normalizeAgentControlRequest(request(method, { ...base, ...params })).ok;
    for (const params of [
      { to: "top" },
      { to: "right" },
      { axis: "x", by: -40 },
      { by: -300 },
      { percent: 100, durationMs: 3000 },
    ])
      expect(valid(params)).toBe(true);
    for (const params of [
      {},
      { to: "left", axis: "y" },
      { axis: "z", by: 1 },
      { by: 1, percent: 0 },
      { percent: 101 },
      { by: 1.1 },
      { by: 2, durationMs: 3001 },
      { by: 1, target: "#settings" },
      { by: 0, expectedRevision: undefined },
      { to: "bottom", expectedUiGeneration: undefined },
    ])
      expect(valid(params)).toBe(false);
    expect(valid({ by: 4 }, "ui.reveal")).toBe(false);
    expect(valid({ durationMs: 200 }, "ui.reveal")).toBe(true);
  });

  it("normalizes one safe canonical request for every manifest wire method", () => {
    const normalizedMethods = new Set();
    for (const entry of runningAppCommandEntries) {
      const normalized = normalizeAgentControlRequest(
        request(entry.wireMethod, canonicalManifestParams(entry))
      );
      expect(normalized, entry.id).toMatchObject({ ok: true });
      normalizedMethods.add(normalized.request.method);
    }
    expect(normalizedMethods).toEqual(
      new Set(runningAppCommandEntries.map(({ wireMethod }) => wireMethod))
    );

    const orphan = normalizeAgentControlRequest(request("orphan.command"));
    expect(orphan).toMatchObject({
      ok: false,
      error: { reason: "methodNotFound", path: "$.method", code: -32601 },
    });
  });

  it.each([
    "app.capabilities",
    "app.inspect",
    "measurement.describe",
    "measurement.inspect",
    "view.describe",
    "view.inspect",
    "axis.describe",
    "axis.inspect",
    "theme.inspect",
    "config.export",
    "settings.describe",
    "settings.inspect",
    "device.list",
    "device.inspect",
    "transport.inspect",
    "dock.describe",
    "dock.inspect",
    "visual.describe",
    "ui.inspect",
  ])("accepts %s with empty params", (method) => {
    expect(normalizeAgentControlRequest(request(method))).toEqual({
      ok: true,
      request: { id: "req-1", method, params: {} },
    });
  });

  it("validates measurement spectrum and fills in the default resolution", () => {
    expect(
      normalizeAgentControlRequest(request("measurement.spectrum", { panelId: "panel-1" }))
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "measurement.spectrum",
        params: { panelId: "panel-1", resolution: "third" },
      },
    });
    for (const [params, path] of [
      [{}, "$.params.panelId"],
      [{ panelId: " " }, "$.params.panelId"],
      [{ panelId: "panel-1", resolution: "half" }, "$.params.resolution"],
      [{ panelId: "panel-1", expectedRevision: 1 }, "$.params.expectedRevision"],
    ]) {
      expect(normalizeAgentControlRequest(request("measurement.spectrum", params))).toMatchObject({
        ok: false,
        error: { path },
      });
    }
  });

  describe("editor draft requests", () => {
    it.each(["theme", "loudness-profile", "mix"])(
      "validates exact Save tokens for %s and rejects implicit actions",
      (kind) => {
        const params = {
          kind,
          surfaceId: `ui-${"a".repeat(16)}`,
          expectedRevision: 1,
          expectedUiGeneration: 2,
          expectedDraftGeneration: 3,
        };
        expect(normalizeAgentControlRequest(request("editorDraft.save", params)).ok).toBe(true);
        for (const key of ["expectedRevision", "expectedUiGeneration", "expectedDraftGeneration"]) {
          const incomplete = { ...params };
          delete incomplete[key];
          expect(normalizeAgentControlRequest(request("editorDraft.save", incomplete)).ok).toBe(
            false
          );
        }
        for (const extra of [
          { dryRun: true },
          { force: true },
          { decisionSurfaceId: params.surfaceId },
        ]) {
          expect(
            normalizeAgentControlRequest(request("editorDraft.save", { ...params, ...extra })).ok
          ).toBe(false);
        }
      }
    );

    it.each(["theme", "loudness-profile", "mix"])(
      "normalizes describe and exact inspect for %s",
      (kind) => {
        expect(normalizeAgentControlRequest(request("editorDraft.describe", { kind }))).toEqual({
          ok: true,
          request: { id: "req-1", method: "editorDraft.describe", params: { kind } },
        });
        expect(
          normalizeAgentControlRequest(
            request("editorDraft.inspect", { kind, surfaceId: `ui-${"a".repeat(16)}` })
          )
        ).toEqual({
          ok: true,
          request: {
            id: "req-1",
            method: "editorDraft.inspect",
            params: { kind, surfaceId: `ui-${"a".repeat(16)}` },
          },
        });
      }
    );

    it.each([
      ["editorDraft.describe", { kind: "profile" }, "kind"],
      ["editorDraft.describe", { kind: "theme", state: {} }, "state"],
      ["editorDraft.inspect", { kind: "theme", surfaceId: "old" }, "surfaceId"],
    ])("rejects invalid %s params %j (case %#)", (method, params, path) => {
      expect(normalizeAgentControlRequest(request(method, params))).toMatchObject({
        ok: false,
        error: { reason: "invalidParams", path: `$.params.${path}` },
      });
    });

    it.each([
      ["editorDraft.patch", { patch: { operations: [{ op: "setName", name: "After" }] } }],
      ["editorDraft.undo", {}],
      ["editorDraft.redo", {}],
      ["editorDraft.discard", { decisionSurfaceId: `ui-${"b".repeat(16)}` }],
    ])("normalizes exact mutation tokens for %s", (method, actionParams) => {
      const params = {
        kind: "theme",
        surfaceId: `ui-${"a".repeat(16)}`,
        expectedRevision: 2,
        expectedUiGeneration: 3,
        expectedDraftGeneration: 4,
        ...actionParams,
      };
      expect(normalizeAgentControlRequest(request(method, params))).toEqual({
        ok: true,
        request: { id: "req-1", method, params },
      });
    });

    it.each(["expectedRevision", "expectedUiGeneration", "expectedDraftGeneration"])(
      "requires %s before an editor draft mutation",
      (missing) => {
        const params = {
          kind: "theme",
          surfaceId: `ui-${"a".repeat(16)}`,
          patch: { operations: [{ op: "setName", name: "After" }] },
          expectedRevision: 2,
          expectedUiGeneration: 3,
          expectedDraftGeneration: 4,
        };
        delete params[missing];
        expect(normalizeAgentControlRequest(request("editorDraft.patch", params))).toMatchObject({
          ok: false,
          error: { path: `$.params.${missing}` },
        });
      }
    );
  });

  describe("Pointer and target requests", () => {
    it("accepts only declared target ids and bounded durations", () => {
      const params = { target: "toolbar:presets", durationMs: 600, expectedRevision: 1 };
      expect(normalizeAgentControlRequest(request("pointer.move", params))).toEqual({
        ok: true,
        request: { id: "req-1", method: "pointer.move", params },
      });
      for (const invalid of [{ target: "#presets" }, { durationMs: 3001 }, { durationMs: 1.5 }]) {
        expect(
          normalizeAgentControlRequest(request("pointer.move", { ...params, ...invalid }))
        ).toMatchObject({ ok: false, error: { reason: "invalidParams" } });
      }
      expect(
        normalizeAgentControlRequest(request("pointer.move", { ...params, button: "left" }))
      ).toMatchObject({ ok: false, error: { path: "$.params.button" } });
      expect(
        normalizeAgentControlRequest(request("ui.locate", { target: "button.primary" }))
      ).toMatchObject({ ok: false });
      expect(normalizeAgentControlRequest(request("ui.quickTour.jump", {}))).toMatchObject({
        ok: false,
      });
    });
  });

  describe("Window Control requests", () => {
    it("accepts a CSS pixel size within bounds and refuses anything else", () => {
      const params = { width: 1280, height: 720, expectedRevision: 2 };
      expect(normalizeAgentControlRequest(request("window.resize", params))).toEqual({
        ok: true,
        request: { id: "req-1", method: "window.resize", params },
      });
      for (const invalid of [{ width: 319 }, { height: 7681 }, { width: 1280.5 }]) {
        expect(
          normalizeAgentControlRequest(request("window.resize", { ...params, ...invalid }))
        ).toMatchObject({ ok: false, error: { reason: "invalidParams" } });
      }
      expect(
        normalizeAgentControlRequest(request("window.hide", { expectedRevision: 2, width: 1 }))
      ).toMatchObject({ ok: false, error: { path: "$.params.width" } });
      expect(normalizeAgentControlRequest(request("window.show", {}))).toMatchObject({
        ok: false,
        error: { reason: "revisionRequired" },
      });
    });
  });

  describe("UI navigation requests", () => {
    it.each([
      ["ui.show.settings", { section: "appearance" }],
      ["ui.show.panelSettings", { panelId: "stats-2" }],
      ["ui.show.themeEditor", { mode: "customize", themeId: "plvs-light", page: "advanced" }],
      ["ui.show.loudnessProfileEditor", { mode: "edit", profileId: "broadcast" }],
      ["ui.show.feedback", {}],
      ["ui.show.toolbarMenu", { menu: "presets" }],
      ["ui.show.dockToolbar", {}],
      ["ui.close", { surfaceId: `ui-${"a".repeat(16)}` }],
      ["ui.cancel", { surfaceId: `ui-${"b".repeat(16)}` }],
    ])("requires and preserves both concurrency tokens for %s", (method, target) => {
      const params = { ...target, expectedRevision: 4, expectedUiGeneration: 7 };
      expect(normalizeAgentControlRequest(request(method, params))).toEqual({
        ok: true,
        request: { id: "req-1", method, params },
      });

      for (const missing of ["expectedRevision", "expectedUiGeneration"]) {
        const incomplete = { ...params };
        delete incomplete[missing];
        expect(normalizeAgentControlRequest(request(method, incomplete))).toMatchObject({
          ok: false,
          error: {
            reason: missing === "expectedRevision" ? "revisionRequired" : "uiGenerationRequired",
            path: `$.params.${missing}`,
          },
        });
      }
    });

    it("rejects unsafe UI generations and unknown fields", () => {
      expect(
        normalizeAgentControlRequest(
          request("ui.show.settings", {
            section: "appearance",
            expectedRevision: 4,
            expectedUiGeneration: -1,
          })
        ).error
      ).toMatchObject({ reason: "invalidParams", path: "$.params.expectedUiGeneration" });
      expect(
        normalizeAgentControlRequest(
          request("ui.show.settings", {
            section: "appearance",
            expectedRevision: 4,
            expectedUiGeneration: 7,
            dryRun: true,
          })
        ).error.path
      ).toBe("$.params.dryRun");
    });

    it.each([
      ["ui.show.themeEditor", { mode: "create", themeId: "custom-1" }, "themeId"],
      ["ui.show.themeEditor", { mode: "edit" }, "themeId"],
      ["ui.show.themeEditor", { mode: "customize", themeId: "plvs-light", page: "review" }, "page"],
      ["ui.show.loudnessProfileEditor", { mode: "create", profileId: "profile-1" }, "profileId"],
      ["ui.show.loudnessProfileEditor", { mode: "edit" }, "profileId"],
    ])("rejects invalid authoring combination for %s %j", (method, params, field) => {
      expect(
        normalizeAgentControlRequest(
          request(method, { ...params, expectedRevision: 4, expectedUiGeneration: 7 })
        ).error
      ).toMatchObject({ reason: "invalidParams", path: `$.params.${field}` });
    });
  });

  describe("visual screenshot requests", () => {
    it.each([
      [{ kind: "main" }],
      [{ kind: "workspace" }],
      [{ kind: "hardwareDisplay" }],
      [{ kind: "panel", panelId: "spectrum-2" }],
      [{ kind: "dockHeader" }],
      [{ kind: "dockEditor" }],
    ])("normalizes semantic target %j", (target) => {
      expect(
        normalizeAgentControlRequest(
          request("visual.screenshot", {
            target,
            expectedRevision: 18,
            expectedUiGeneration: 5,
          })
        )
      ).toEqual({
        ok: true,
        request: {
          id: "req-1",
          method: "visual.screenshot",
          params: { target, expectedRevision: 18, expectedUiGeneration: 5 },
        },
      });
    });

    it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "5", null])(
      "rejects invalid optional UI generation %j",
      (expectedUiGeneration) => {
        expect(
          normalizeAgentControlRequest(
            request("visual.screenshot", {
              target: { kind: "main" },
              expectedUiGeneration,
            })
          ).error
        ).toMatchObject({
          reason: "invalidParams",
          path: "$.params.expectedUiGeneration",
        });
      }
    );

    it("allows the revision to be omitted", () => {
      expect(
        normalizeAgentControlRequest(
          request("visual.screenshot", { target: { kind: "workspace" } })
        )
      ).toEqual({
        ok: true,
        request: {
          id: "req-1",
          method: "visual.screenshot",
          params: { target: { kind: "workspace" } },
        },
      });
    });

    it.each([
      [{}, "$.params.target.kind"],
      ["#workspace", "$.params.target"],
      [{ kind: "panel" }, "$.params.target.panelId"],
      [{ kind: "main", panelId: "spectrum" }, "$.params.target.panelId"],
      [{ kind: "main", hwnd: 42 }, "$.params.target.hwnd"],
      [{ kind: "main", url: "https://example.com" }, "$.params.target.url"],
      [{ kind: "main", path: "capture.png" }, "$.params.target.path"],
    ])("rejects non-semantic target %j", (target, path) => {
      expect(
        normalizeAgentControlRequest(request("visual.screenshot", { target })).error
      ).toMatchObject({ reason: "invalidParams", path, code: -32602 });
    });

    it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "18", null])(
      "rejects invalid optional revision %j",
      (expectedRevision) => {
        expect(
          normalizeAgentControlRequest(
            request("visual.screenshot", {
              target: { kind: "main" },
              expectedRevision,
            })
          ).error
        ).toMatchObject({
          reason: "invalidParams",
          path: "$.params.expectedRevision",
          code: -32602,
        });
      }
    );

    it("rejects exact-allowlist violations", () => {
      expect(
        normalizeAgentControlRequest(request("visual.describe", { platform: "windows" })).error.path
      ).toBe("$.params.platform");
      expect(
        normalizeAgentControlRequest(
          request("visual.screenshot", { target: { kind: "main" }, out: "capture.png" })
        ).error.path
      ).toBe("$.params.out");
    });
  });

  describe("visual recording requests", () => {
    const recordingId = `rec-${"a".repeat(32)}`;

    it("leaves the source-dependent audio default to execution and accepts both targets", () => {
      for (const kind of ["main", "workspace"]) {
        expect(
          normalizeAgentControlRequest(request("visual.recording.start", { target: { kind } }))
        ).toEqual({
          ok: true,
          request: {
            id: "req-1",
            method: "visual.recording.start",
            params: {
              target: { kind },
              cursor: "none",
              indicator: "visible",
              fps: 30,
              maxDurationSeconds: 60,
            },
          },
        });
      }
    });

    it.each(["none", "measuredSource"])("preserves explicit %s audio", (audio) => {
      expect(
        normalizeAgentControlRequest(
          request("visual.recording.start", { target: { kind: "main" }, audio })
        ).request.params.audio
      ).toBe(audio);
    });

    it.each(["visible", "hidden"])("preserves explicit %s indicator mode", (indicator) => {
      expect(
        normalizeAgentControlRequest(
          request("visual.recording.start", { target: { kind: "main" }, indicator })
        ).request.params.indicator
      ).toBe(indicator);
    });

    it.each(["none", "visible"])("preserves explicit %s cursor mode", (cursor) => {
      expect(
        normalizeAgentControlRequest(
          request("visual.recording.start", { target: { kind: "main" }, cursor })
        ).request.params.cursor
      ).toBe(cursor);
    });

    it.each([
      [{ target: { kind: "panel", panelId: "peak-1" } }, "$.params.target.kind"],
      [{ target: { kind: "main" }, audio: "microphone" }, "$.params.audio"],
      [{ target: { kind: "main" }, cursor: "crosshair" }, "$.params.cursor"],
      [{ target: { kind: "main" }, indicator: "auto" }, "$.params.indicator"],
      [{ target: { kind: "main" }, fps: 24 }, "$.params.fps"],
      [{ target: { kind: "main" }, maxDurationSeconds: 0 }, "$.params.maxDurationSeconds"],
      [{ target: { kind: "main" }, out: "capture.mp4" }, "$.params.out"],
    ])("rejects invalid start params %#", (params, path) => {
      expect(
        normalizeAgentControlRequest(request("visual.recording.start", params)).error.path
      ).toBe(path);
    });

    it("normalizes inspect, wait, and stop with exact recording IDs", () => {
      expect(
        normalizeAgentControlRequest(request("visual.recording.inspect", { recordingId })).request
          .params
      ).toEqual({ recordingId });
      expect(
        normalizeAgentControlRequest(request("visual.recording.wait", { recordingId })).request
          .params
      ).toEqual({ recordingId, timeoutMs: 30000 });
      expect(
        normalizeAgentControlRequest(request("visual.recording.stop", { recordingId })).request
          .params
      ).toEqual({ recordingId });
    });

    it.each([
      ["visual.recording.inspect", { recordingId: "rec-nope" }, "$.params.recordingId"],
      ["visual.recording.wait", { recordingId, timeoutMs: 99 }, "$.params.timeoutMs"],
      ["visual.recording.stop", { recordingId, timeoutMs: 100 }, "$.params.timeoutMs"],
    ])("rejects malformed %s requests", (method, params, path) => {
      expect(normalizeAgentControlRequest(request(method, params)).error.path).toBe(path);
    });
  });

  it("normalizes Device selection and classifies every Device method", () => {
    const params = {
      deviceId: "cap-fedcba9876543210fedcba9876543210",
      expectedRevision: 7,
      expectedGeneration: 3,
      allowMeasurementRestart: true,
      dryRun: true,
    };
    expect(normalizeAgentControlRequest(request("device.select", params))).toEqual({
      ok: true,
      request: { id: "req-1", method: "device.select", params },
    });
    expect(DEVICE_CONTROL_METHODS.filter(isDeviceQuery)).toEqual(["device.list", "device.inspect"]);
    expect(DEVICE_CONTROL_METHODS.filter(isDeviceMutation)).toEqual(["device.select"]);
  });

  it.each([
    [{ deviceId: "", expectedRevision: 1, expectedGeneration: 1 }, "$.params.deviceId"],
    [
      { deviceId: "x".repeat(257), expectedRevision: 1, expectedGeneration: 1 },
      "$.params.deviceId",
    ],
    [{ deviceId: "default", expectedGeneration: 1 }, "$.params.expectedRevision"],
    [{ deviceId: "default", expectedRevision: 1 }, "$.params.expectedGeneration"],
    [
      { deviceId: "default", expectedRevision: 1, expectedGeneration: Number.MAX_SAFE_INTEGER + 1 },
      "$.params.expectedGeneration",
    ],
    [
      {
        deviceId: "default",
        expectedRevision: 1,
        expectedGeneration: 1,
        allowMeasurementRestart: 1,
      },
      "$.params.allowMeasurementRestart",
    ],
    [
      { deviceId: "default", expectedRevision: 1, expectedGeneration: 1, dryRun: "yes" },
      "$.params.dryRun",
    ],
    [
      { deviceId: "default", expectedRevision: 1, expectedGeneration: 1, label: "Speakers" },
      "$.params.label",
    ],
    [
      { deviceId: "default", expectedRevision: 1, expectedGeneration: 1, index: 0 },
      "$.params.index",
    ],
    [
      { deviceId: "default", expectedRevision: 1, expectedGeneration: 1, migrate: true },
      "$.params.migrate",
    ],
    [
      {
        deviceId: "default",
        expectedRevision: 1,
        expectedGeneration: 1,
        allowStopFileAnalysis: true,
      },
      "$.params.allowStopFileAnalysis",
    ],
  ])("rejects malformed or unrelated Device parameters %#", (params, path) => {
    expect(normalizeAgentControlRequest(request("device.select", params)).error.path).toBe(path);
  });

  it("normalizes configuration imports as revision-guarded mutations", () => {
    const configuration = {
      app: "PLVS",
      kind: "configuration-profile",
      version: 1,
    };
    expect(
      normalizeAgentControlRequest(
        request("config.import", { configuration, expectedRevision: 3, dryRun: true })
      )
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "config.import",
        params: { configuration, expectedRevision: 3, dryRun: true },
      },
    });
    expect(
      normalizeAgentControlRequest(request("config.import", { configuration })).error.path
    ).toBe("$.params.expectedRevision");
    expect(
      normalizeAgentControlRequest(
        request("config.import", { configuration: [], expectedRevision: 3 })
      ).error.path
    ).toBe("$.params.configuration");
  });

  it("normalizes Preset read commands", () => {
    expect(normalizeAgentControlRequest(request("preset.list"))).toEqual({
      ok: true,
      request: { id: "req-1", method: "preset.list", params: {} },
    });
    expect(
      normalizeAgentControlRequest(request("preset.describe", { presetId: "preset-1" }))
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "preset.describe",
        params: { presetId: "preset-1" },
      },
    });
  });

  it("normalizes Loudness Profile describe and every mutation shape", () => {
    const document = { name: "EBU R128", referenceLufs: -23, rules: [] };
    const cases = [
      ["loudnessProfile.describe", { profileId: "profile-1" }],
      ["loudnessProfile.select", { profileId: "off", expectedRevision: 2, dryRun: true }],
      ["loudnessProfile.create", { document, expectedRevision: 2, dryRun: true }],
      [
        "loudnessProfile.update",
        { profileId: "profile-1", document, expectedRevision: 2, dryRun: true },
      ],
      [
        "loudnessProfile.rename",
        { profileId: "profile-1", name: "Broadcast", expectedRevision: 2, dryRun: true },
      ],
      ["loudnessProfile.delete", { profileId: "profile-1", expectedRevision: 2, dryRun: true }],
      [
        "loudnessProfile.reorder",
        { profileIds: ["profile-2", "profile-1"], expectedRevision: 2, dryRun: true },
      ],
    ];

    for (const [method, params] of cases) {
      expect(normalizeAgentControlRequest(request(method, params))).toEqual({
        ok: true,
        request: { id: "req-1", method, params },
      });
    }
  });

  it("normalizes Theme queries and every mutation shape", () => {
    const document = { formatVersion: 2, semanticsVersion: 4, name: "Studio" };
    const cases = [
      ["theme.describe", { themeId: "plvs-dark" }],
      ["theme.select", { themeId: "plvs-light", expectedRevision: 2, dryRun: true }],
      ["theme.followSystem", { expectedRevision: 2, dryRun: true }],
      ["theme.create", { document, expectedRevision: 2, dryRun: true }],
      ["theme.update", { themeId: "custom-1", document, expectedRevision: 2, dryRun: true }],
      ["theme.rename", { themeId: "custom-1", name: "Studio", expectedRevision: 2, dryRun: true }],
      [
        "theme.duplicate",
        { themeId: "plvs-dark", name: "Copy", expectedRevision: 2, dryRun: true },
      ],
      ["theme.delete", { themeId: "custom-1", expectedRevision: 2, dryRun: true }],
      ["theme.reorder", { themeIds: ["custom-2", "custom-1"], expectedRevision: 2, dryRun: true }],
    ];
    for (const [method, params] of cases) {
      expect(normalizeAgentControlRequest(request(method, params))).toEqual({
        ok: true,
        request: { id: "req-1", method, params },
      });
    }
  });

  it("leaves Theme document semantics to the shared planner", () => {
    const document = { version: 99, unknown: true };
    expect(
      normalizeAgentControlRequest(request("theme.create", { document, expectedRevision: 0 }))
        .request.params.document
    ).toBe(document);
    expect(
      normalizeAgentControlRequest(request("theme.create", { document: [], expectedRevision: 0 }))
        .error.path
    ).toBe("$.params.document");
  });

  it("leaves authoring semantics to the shared planner but requires a plain document", () => {
    const semanticallyInvalid = { name: "", referenceLufs: 99, rules: "no" };
    expect(
      normalizeAgentControlRequest(
        request("loudnessProfile.create", {
          document: semanticallyInvalid,
          expectedRevision: 0,
        })
      ).request.params.document
    ).toBe(semanticallyInvalid);
    expect(
      normalizeAgentControlRequest(
        request("loudnessProfile.create", { document: [], expectedRevision: 0 })
      ).error.path
    ).toBe("$.params.document");
  });

  it.each([
    ["theme.describe", { themeId: "plvs-dark" }],
    ["theme.select", { themeId: "plvs-dark", expectedRevision: 0 }],
    ["theme.followSystem", { expectedRevision: 0 }],
    ["theme.create", { document: {}, expectedRevision: 0 }],
    ["theme.update", { themeId: "custom-1", document: {}, expectedRevision: 0 }],
    ["theme.rename", { themeId: "custom-1", name: "Name", expectedRevision: 0 }],
    ["theme.duplicate", { themeId: "plvs-dark", name: "Copy", expectedRevision: 0 }],
    ["theme.delete", { themeId: "custom-1", expectedRevision: 0 }],
    ["theme.reorder", { themeIds: [], expectedRevision: 0 }],
    ["loudnessProfile.describe", { profileId: "profile-1" }],
    ["loudnessProfile.select", { profileId: "off", expectedRevision: 0 }],
    ["loudnessProfile.create", { document: {}, expectedRevision: 0 }],
    ["loudnessProfile.update", { profileId: "profile-1", document: {}, expectedRevision: 0 }],
    ["loudnessProfile.rename", { profileId: "profile-1", name: "Name", expectedRevision: 0 }],
    ["loudnessProfile.delete", { profileId: "profile-1", expectedRevision: 0 }],
    ["loudnessProfile.reorder", { profileIds: [], expectedRevision: 0 }],
  ])("rejects an unknown field on %s at its own path", (method, params) => {
    expect(
      normalizeAgentControlRequest(request(method, { ...params, extra: true })).error
    ).toMatchObject({ reason: "invalidParams", path: "$.params.extra" });
  });

  it.each([
    [
      "preset.rename",
      { presetId: "preset-1", name: "New Name", expectedRevision: 2, dryRun: true },
    ],
    ["preset.delete", { presetId: "preset-1", expectedRevision: 2, dryRun: true }],
    ["preset.reorder", { presetIds: ["preset-2", "preset-1"], expectedRevision: 2, dryRun: true }],
  ])("normalizes %s library mutation", (method, params) => {
    expect(normalizeAgentControlRequest(request(method, params))).toEqual({
      ok: true,
      request: { id: "req-1", method, params },
    });
  });

  it.each([
    [
      "preset.save",
      {
        name: "New Mix",
        expectedRevision: 2,
        dryRun: true,
      },
    ],
    [
      "preset.update",
      {
        presetId: "preset-1",
        expectedRevision: 2,
        dryRun: true,
      },
    ],
    [
      "preset.apply",
      {
        presetId: "preset-1",
        expectedRevision: 2,
        dryRun: true,
      },
    ],
  ])("normalizes %s scene capture", (method, params) => {
    expect(normalizeAgentControlRequest(request(method, params))).toEqual({
      ok: true,
      request: { id: "req-1", method, params },
    });
  });

  it("normalizes workspace.applyLayout options", () => {
    const layout = { type: "panel", panelId: "spectrum" };
    expect(
      normalizeAgentControlRequest(
        request("workspace.applyLayout", {
          layout,
          expectedRevision: 42,
          dryRun: true,
        })
      )
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "workspace.applyLayout",
        params: { layout, expectedRevision: 42, dryRun: true },
      },
    });
  });

  it("normalizes Module queries", () => {
    expect(normalizeAgentControlRequest(request("module.list"))).toEqual({
      ok: true,
      request: { id: "req-1", method: "module.list", params: {} },
    });
    expect(
      normalizeAgentControlRequest(request("module.describe", { moduleId: "spectrum" }))
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "module.describe",
        params: { moduleId: "spectrum" },
      },
    });
  });

  it("normalizes settings.update options", () => {
    const params = {
      patch: { closeBehavior: "tray", interfaceSize: "large" },
      expectedRevision: 2,
      allowMeasurementRestart: true,
      dryRun: true,
    };
    expect(normalizeAgentControlRequest(request("settings.update", params))).toEqual({
      ok: true,
      request: { id: "req-1", method: "settings.update", params },
    });
  });

  it("normalizes app.wait baselines and timeout", () => {
    const params = { afterRevision: 2, timeoutMs: 5000 };
    expect(normalizeAgentControlRequest(request("app.wait", params))).toEqual({
      ok: true,
      request: { id: "req-1", method: "app.wait", params },
    });
  });

  it("normalizes View mutations", () => {
    expect(
      normalizeAgentControlRequest(
        request("view.update", {
          patch: { focusView: { compactPanels: true } },
          expectedRevision: 2,
          dryRun: true,
        })
      )
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "view.update",
        params: {
          patch: { focusView: { compactPanels: true } },
          expectedRevision: 2,
          dryRun: true,
        },
      },
    });
    expect(normalizeAgentControlRequest(request("view.reset", { expectedRevision: 3 }))).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "view.reset",
        params: { expectedRevision: 3 },
      },
    });
  });

  it("normalizes measurement.wait identity baselines and default timeout", () => {
    expect(
      normalizeAgentControlRequest(
        request("measurement.wait", { afterGeneration: 2, afterSequence: 19 })
      )
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "measurement.wait",
        params: { afterGeneration: 2, afterSequence: 19, timeoutMs: 30000 },
      },
    });
    expect(
      normalizeAgentControlRequest(request("measurement.wait", { afterGeneration: 0 }))
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "measurement.wait",
        params: { afterGeneration: 0, timeoutMs: 30000 },
      },
    });
  });

  it("normalizes bounded measurement predicates and their hold duration", () => {
    expect(
      normalizeAgentControlRequest(
        request("measurement.waitUntil", {
          predicate: {
            kind: "metricThreshold",
            metric: "loudness.integratedLufs",
            operator: "atOrAbove",
            value: -24,
            holdMs: 500,
          },
          timeoutMs: 1000,
        })
      )
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "measurement.waitUntil",
        params: {
          predicate: {
            kind: "metricThreshold",
            metric: "loudness.integratedLufs",
            operator: "atOrAbove",
            value: -24,
            holdMs: 500,
          },
          timeoutMs: 1000,
        },
      },
    });
    for (const [params, path] of [
      [{ predicate: { kind: "expression", value: "true" } }, "$.params.predicate.kind"],
      [
        { predicate: { kind: "metricAvailable", metric: "internal.secret" } },
        "$.params.predicate.metric",
      ],
      [
        {
          predicate: {
            kind: "metricThreshold",
            metric: "loudness.integratedLufs",
            operator: "above",
            value: -24,
            holdMs: 1001,
          },
          timeoutMs: 1000,
        },
        "$.params.predicate.holdMs",
      ],
    ]) {
      expect(normalizeAgentControlRequest(request("measurement.waitUntil", params))).toMatchObject({
        ok: false,
        error: { path },
      });
    }
  });

  it.each([
    ["transport.source.live", { expectedRevision: 1, allowStopFileAnalysis: true, dryRun: true }],
    ["transport.source.file", { expectedRevision: 1, dryRun: true }],
    ["transport.live.clear", { expectedRevision: 1, dryRun: true }],
    ["transport.snapshot.select", { offsetSec: 12.5, expectedRevision: 1, dryRun: true }],
    ["transport.snapshot.clear", { expectedRevision: 1, dryRun: true }],
    ["transport.file.select", { sessionId: "file-1", expectedRevision: 1, dryRun: true }],
    ["transport.file.remove", { sessionId: "file-1", expectedRevision: 1, dryRun: true }],
    ["transport.file.clear", { expectedRevision: 1, dryRun: true }],
  ])("normalizes %s mutation options", (method, params) => {
    expect(normalizeAgentControlRequest(request(method, params))).toEqual({
      ok: true,
      request: { id: "req-1", method, params },
    });
  });

  it.each([
    [{ expectedRevision: 1 }, "$.params.offsetSec"],
    [{ offsetSec: -0.1, expectedRevision: 1 }, "$.params.offsetSec"],
    [{ offsetSec: Number.NaN, expectedRevision: 1 }, "$.params.offsetSec"],
    [{ offsetSec: Number.POSITIVE_INFINITY, expectedRevision: 1 }, "$.params.offsetSec"],
  ])("rejects invalid snapshot selection params %o (case %#)", (params, path) => {
    expect(
      normalizeAgentControlRequest(request("transport.snapshot.select", params))
    ).toMatchObject({ ok: false, error: { reason: "invalidParams", path, code: -32602 } });
  });

  it.each([
    ["transport.live.start", { expectedRevision: 1, allowStopFileAnalysis: true }],
    ["transport.live.stop", { expectedRevision: 1 }],
    ["transport.file.analyze", { path: "C:\\audio\\mix.wav", expectedRevision: 1 }],
    ["transport.file.analyze", { path: "C:\\audio\\mix.mkv", trackIndex: 2, expectedRevision: 1 }],
    ["transport.file.reanalyze", { sessionId: "file-1", expectedRevision: 1 }],
    ["transport.file.restore", { sessionId: "file-1", expectedRevision: 1 }],
    ["transport.file.stop", { sessionId: "file-1", expectedRevision: 1 }],
  ])("normalizes %s action options %j without dry-run", (method, params) => {
    expect(normalizeAgentControlRequest(request(method, params))).toEqual({
      ok: true,
      request: { id: "req-1", method, params },
    });
  });

  it.each([
    [
      "dock.enter",
      {
        edge: "top",
        monitor: "monitor-1",
        reserveSpace: false,
        aboveFullScreen: false,
        height: 72,
        expectedRevision: 2,
        dryRun: true,
      },
    ],
    ["dock.exit", { expectedRevision: 2, dryRun: true }],
    ["dock.layout.apply", { layout: { panels: [] }, expectedRevision: 2, dryRun: true }],
    [
      "dock.panel.update",
      { panelId: "level", patch: { mode: "rms" }, expectedRevision: 2, dryRun: true },
    ],
    ["dock.panel.reset", { panelId: "level", expectedRevision: 2, dryRun: true }],
  ])("normalizes %s options", (method, params) => {
    expect(normalizeAgentControlRequest(request(method, params))).toEqual({
      ok: true,
      request: { id: "req-1", method, params },
    });
  });

  it("rejects a non-boolean dock.enter aboveFullScreen", () => {
    expect(
      normalizeAgentControlRequest(
        request("dock.enter", { aboveFullScreen: "no", expectedRevision: 2 })
      )
    ).toMatchObject({ ok: false, error: { path: "$.params.aboveFullScreen" } });
  });

  it("normalizes dock.panel.describe", () => {
    expect(
      normalizeAgentControlRequest(request("dock.panel.describe", { panelId: "level" }))
    ).toEqual({
      ok: true,
      request: { id: "req-1", method: "dock.panel.describe", params: { panelId: "level" } },
    });
  });

  it("normalizes panel.update params and options", () => {
    const patch = { mode: "rms", playbackMax: true };
    expect(
      normalizeAgentControlRequest(
        request("panel.update", {
          panelId: "levelMeter",
          patch,
          expectedRevision: 7,
          dryRun: true,
        })
      )
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "panel.update",
        params: { panelId: "levelMeter", patch, expectedRevision: 7, dryRun: true },
      },
    });
  });

  it("normalizes panel.reset params and options", () => {
    expect(
      normalizeAgentControlRequest(
        request("panel.reset", {
          panelId: "spectrum",
          expectedRevision: 7,
          dryRun: true,
        })
      )
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "panel.reset",
        params: { panelId: "spectrum", expectedRevision: 7, dryRun: true },
      },
    });
  });

  it("normalizes a panel.describe target", () => {
    expect(
      normalizeAgentControlRequest(request("panel.describe", { panelId: "spectrum" }))
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "panel.describe",
        params: { panelId: "spectrum" },
      },
    });
  });

  it.each([
    [
      "axis.shared.update",
      { kind: "frequency", range: { minHz: 200, maxHz: 5000 }, expectedRevision: 2, dryRun: true },
    ],
    ["axis.shared.reset", { kind: "time", expectedRevision: 2, dryRun: true }],
    [
      "axis.panel.update",
      {
        panelId: "spectrum",
        kind: "frequency",
        patch: { linked: false },
        expectedRevision: 2,
        dryRun: true,
      },
    ],
    [
      "axis.panel.reset",
      { panelId: "spectrum", kind: "frequency", expectedRevision: 2, dryRun: true },
    ],
  ])("normalizes %s mutation params", (method, params) => {
    expect(normalizeAgentControlRequest(request(method, params))).toEqual({
      ok: true,
      request: { id: "req-1", method, params },
    });
  });

  it.each([
    [request("unknown"), "methodNotFound", "$.method", -32601],
    [{ ...request("app.inspect"), extra: true }, "invalidRequest", "$.extra", -32600],
    [request("app.inspect", { extra: true }), "invalidParams", "$.params.extra", -32602],
    [request("axis.inspect", { extra: true }), "invalidParams", "$.params.extra", -32602],
    [request("preset.list", { extra: true }), "invalidParams", "$.params.extra", -32602],
    [request("preset.describe", {}), "invalidParams", "$.params.presetId", -32602],
    [request("preset.rename", { presetId: "preset-1" }), "invalidParams", "$.params.name", -32602],
    [request("preset.delete", {}), "invalidParams", "$.params.presetId", -32602],
    [request("preset.reorder", {}), "invalidParams", "$.params.presetIds", -32602],
    [request("preset.save", {}), "invalidParams", "$.params.name", -32602],
    [request("preset.update", {}), "invalidParams", "$.params.presetId", -32602],
    [request("theme.describe", {}), "invalidParams", "$.params.themeId", -32602],
    [request("theme.select", { themeId: " " }), "invalidParams", "$.params.themeId", -32602],
    [request("theme.create", {}), "invalidParams", "$.params.document", -32602],
    [
      request("theme.update", { themeId: "custom-1", document: [] }),
      "invalidParams",
      "$.params.document",
      -32602,
    ],
    [request("theme.rename", { themeId: "custom-1" }), "invalidParams", "$.params.name", -32602],
    [
      request("theme.duplicate", { themeId: "plvs-dark", name: " " }),
      "invalidParams",
      "$.params.name",
      -32602,
    ],
    [request("theme.delete", {}), "invalidParams", "$.params.themeId", -32602],
    [request("theme.reorder", {}), "invalidParams", "$.params.themeIds", -32602],
    [
      request("loudnessProfile.describe", { profileId: "off" }),
      "invalidParams",
      "$.params.profileId",
      -32602,
    ],
    [
      request("loudnessProfile.select", { profileId: " " }),
      "invalidParams",
      "$.params.profileId",
      -32602,
    ],
    [request("loudnessProfile.create", {}), "invalidParams", "$.params.document", -32602],
    [
      request("loudnessProfile.update", { profileId: "profile-1", document: [] }),
      "invalidParams",
      "$.params.document",
      -32602,
    ],
    [
      request("loudnessProfile.rename", { profileId: "profile-1" }),
      "invalidParams",
      "$.params.name",
      -32602,
    ],
    [
      request("loudnessProfile.delete", { profileId: "off" }),
      "invalidParams",
      "$.params.profileId",
      -32602,
    ],
    [request("loudnessProfile.reorder", {}), "invalidParams", "$.params.profileIds", -32602],
    [
      request("loudnessProfile.reorder", { profileIds: [], extra: true }),
      "invalidParams",
      "$.params.extra",
      -32602,
    ],
    [request("settings.update", {}), "invalidParams", "$.params.patch", -32602],
    [request("view.update", {}), "invalidParams", "$.params.patch", -32602],
    [request("view.reset", { patch: {} }), "invalidParams", "$.params.patch", -32602],
    [request("app.wait", {}), "invalidParams", "$.params.afterRevision", -32602],
    [request("measurement.wait", {}), "invalidParams", "$.params.afterGeneration", -32602],
    [
      request("measurement.wait", { afterGeneration: 0, afterSequence: -1 }),
      "invalidParams",
      "$.params.afterSequence",
      -32602,
    ],
    [request("transport.file.analyze", {}), "invalidParams", "$.params.path", -32602],
    [
      request("transport.file.analyze", { path: "C:/mix.mkv", trackIndex: -1 }),
      "invalidParams",
      "$.params.trackIndex",
      -32602,
    ],
    [
      request("transport.file.select", { sessionId: "file-1", trackIndex: 1 }),
      "invalidParams",
      "$.params.trackIndex",
      -32602,
    ],
    [request("transport.file.select", {}), "invalidParams", "$.params.sessionId", -32602],
    [request("dock.layout.apply", {}), "invalidParams", "$.params.layout", -32602],
    [request("dock.panel.update", { panelId: "level" }), "invalidParams", "$.params.patch", -32602],
    [request("dock.panel.reset", {}), "invalidParams", "$.params.panelId", -32602],
    [request("dock.enter", { height: 72.5 }), "invalidParams", "$.params.height", -32602],
    [
      request("transport.live.start", { allowStopFileAnalysis: "yes" }),
      "invalidParams",
      "$.params.allowStopFileAnalysis",
      -32602,
    ],
    [
      request("transport.live.stop", { expectedRevision: -1 }),
      "invalidParams",
      "$.params.expectedRevision",
      -32602,
    ],
    [
      request("transport.live.start", { expectedRevision: 0, dryRun: true }),
      "invalidParams",
      "$.params.dryRun",
      -32602,
    ],
    [
      request("app.wait", { afterRevision: 0, timeoutMs: 99 }),
      "invalidParams",
      "$.params.timeoutMs",
      -32602,
    ],
    [
      request("measurement.wait", { afterGeneration: 0, timeoutMs: 300001 }),
      "invalidParams",
      "$.params.timeoutMs",
      -32602,
    ],
    [
      request("preset.describe", { presetId: "preset-1", expectedRevision: -1 }),
      "invalidParams",
      "$.params.expectedRevision",
      -32602,
    ],
    [request("app.inspect", []), "invalidParams", "$.params", -32602],
    [request("module.list", { extra: true }), "invalidParams", "$.params.extra", -32602],
    [request("module.describe", {}), "invalidParams", "$.params.moduleId", -32602],
    [request("module.describe", { moduleId: "" }), "invalidParams", "$.params.moduleId", -32602],
    [request("workspace.applyLayout", {}), "invalidParams", "$.params.layout", -32602],
    [request("workspace.applyLayout", { layout: [] }), "invalidParams", "$.params.layout", -32602],
    [
      request("workspace.applyLayout", { layout: {}, expectedRevision: -1 }),
      "invalidParams",
      "$.params.expectedRevision",
      -32602,
    ],
    [
      request("workspace.applyLayout", {
        layout: {},
        expectedRevision: Number.MAX_SAFE_INTEGER + 1,
      }),
      "invalidParams",
      "$.params.expectedRevision",
      -32602,
    ],
    [
      request("workspace.applyLayout", { layout: {}, dryRun: "yes" }),
      "invalidParams",
      "$.params.dryRun",
      -32602,
    ],
    [request("panel.update", { patch: {} }), "invalidParams", "$.params.panelId", -32602],
    [request("panel.update", { panelId: "levelMeter" }), "invalidParams", "$.params.patch", -32602],
    [request("panel.reset", {}), "invalidParams", "$.params.panelId", -32602],
    [
      request("axis.shared.update", { kind: "frequency" }),
      "invalidParams",
      "$.params.range",
      -32602,
    ],
    [request("axis.shared.reset", {}), "invalidParams", "$.params.kind", -32602],
    [
      request("axis.panel.update", { panelId: "spectrum", kind: "frequency" }),
      "invalidParams",
      "$.params.patch",
      -32602,
    ],
    [
      request("axis.panel.reset", { panelId: "spectrum", kind: "frequency", dryRun: "yes" }),
      "invalidParams",
      "$.params.dryRun",
      -32602,
    ],
    [request("panel.describe", {}), "invalidParams", "$.params.panelId", -32602],
    [
      request("panel.describe", { panelId: "spectrum", extra: true }),
      "invalidParams",
      "$.params.extra",
      -32602,
    ],
    [
      request("panel.reset", { panelId: "spectrum", patch: {} }),
      "invalidParams",
      "$.params.patch",
      -32602,
    ],
    [
      request("panel.update", { panelId: "levelMeter", patch: {}, expectedRevision: -1 }),
      "invalidParams",
      "$.params.expectedRevision",
      -32602,
    ],
    [
      request("panel.update", { panelId: "levelMeter", patch: {}, extra: true }),
      "invalidParams",
      "$.params.extra",
      -32602,
    ],
  ])("returns a structured error for invalid input %#", (input, reason, path, code) => {
    expect(normalizeAgentControlRequest(input)).toEqual({
      ok: false,
      error: expect.objectContaining({ reason, path, code }),
    });
  });

  it.each([
    ["workspace.applyLayout", { layout: {} }],
    ["panel.reset", { panelId: "spectrum" }],
    ["axis.shared.reset", { kind: "frequency" }],
    ["preset.delete", { presetId: "preset-1" }],
    ["settings.update", { patch: {} }],
    ["transport.live.stop", {}],
    ["dock.exit", {}],
    ["preset.import", { pack: { app: "PLVS" } }],
    ["theme.import", { pack: { app: "PLVS" } }],
    ["theme.select", { themeId: "plvs-dark" }],
    ["theme.followSystem", {}],
    ["theme.create", { document: {} }],
    ["theme.update", { themeId: "custom-1", document: {} }],
    ["theme.rename", { themeId: "custom-1", name: "Name" }],
    ["theme.duplicate", { themeId: "plvs-dark", name: "Copy" }],
    ["theme.delete", { themeId: "custom-1" }],
    ["theme.reorder", { themeIds: [] }],
    ["loudnessProfile.import", { pack: { app: "PLVS" } }],
    ["loudnessProfile.select", { profileId: "off" }],
    ["loudnessProfile.create", { document: {} }],
    ["loudnessProfile.update", { profileId: "profile-1", document: {} }],
    ["loudnessProfile.rename", { profileId: "profile-1", name: "Name" }],
    ["loudnessProfile.delete", { profileId: "profile-1" }],
    ["loudnessProfile.reorder", { profileIds: [] }],
  ])("requires expectedRevision for %s", (method, params) => {
    expect(normalizeAgentControlRequest(request(method, params))).toEqual({
      ok: false,
      error: expect.objectContaining({
        reason: "revisionRequired",
        path: "$.params.expectedRevision",
        code: -32602,
      }),
    });
  });

  it("rejects prototype-bearing request and params objects", () => {
    const inherited = Object.create({ injected: true });
    Object.assign(inherited, request("app.inspect"));
    expect(normalizeAgentControlRequest(inherited)).toEqual({
      ok: false,
      error: expect.objectContaining({ reason: "invalidRequest", path: "$" }),
    });

    const params = Object.create({ injected: true });
    expect(normalizeAgentControlRequest(request("app.inspect", params))).toEqual({
      ok: false,
      error: expect.objectContaining({ reason: "invalidParams", path: "$.params" }),
    });
  });

  describe("library transfer requests", () => {
    const EXPORT_METHODS = ["preset.export", "theme.export", "loudnessProfile.export"];
    const IMPORT_METHODS = ["preset.import", "theme.import", "loudnessProfile.import"];

    it("accepts the theme and loudnessProfile list methods with no params", () => {
      for (const method of ["theme.list", "loudnessProfile.list"]) {
        const normalized = normalizeAgentControlRequest(request(method));
        expect(normalized.request.method).toBe(method);
        expect(normalized.request.params).toEqual({});
      }
    });

    it.each(EXPORT_METHODS)(
      "accepts an export with no ids as a whole-library export (%s)",
      (method) => {
        const normalized = normalizeAgentControlRequest(request(method, {}));
        expect(normalized.request.params.ids).toBeNull();
      }
    );

    it.each(EXPORT_METHODS)("accepts an export with a string id list (%s)", (method) => {
      const normalized = normalizeAgentControlRequest(request(method, { ids: ["t-1", "t-2"] }));
      expect(normalized.request.params.ids).toEqual(["t-1", "t-2"]);
    });

    it.each(EXPORT_METHODS)("rejects an export whose ids are not strings (%s)", (method) => {
      const normalized = normalizeAgentControlRequest(request(method, { ids: [1] }));
      expect(normalized.error).toBeTruthy();
    });

    it.each(EXPORT_METHODS)(
      "rejects an empty ids array as nothing-to-export, not the whole library (%s)",
      (method) => {
        const normalized = normalizeAgentControlRequest(request(method, { ids: [] }));
        expect(normalized).toEqual({
          ok: false,
          error: expect.objectContaining({
            reason: "invalidParams",
            path: "$.params.ids",
            code: -32602,
          }),
        });
      }
    );

    it.each(EXPORT_METHODS)("rejects a whitespace-only id (%s)", (method) => {
      const normalized = normalizeAgentControlRequest(request(method, { ids: ["   "] }));
      expect(normalized).toEqual({
        ok: false,
        error: expect.objectContaining({
          reason: "invalidParams",
          path: "$.params.ids",
          code: -32602,
        }),
      });
    });

    it.each(EXPORT_METHODS)("rejects an empty-string id (%s)", (method) => {
      const normalized = normalizeAgentControlRequest(request(method, { ids: [""] }));
      expect(normalized).toEqual({
        ok: false,
        error: expect.objectContaining({
          reason: "invalidParams",
          path: "$.params.ids",
          code: -32602,
        }),
      });
    });

    it.each(EXPORT_METHODS)("rejects an explicit null ids, unlike an absent one (%s)", (method) => {
      const normalized = normalizeAgentControlRequest(request(method, { ids: null }));
      expect(normalized).toEqual({
        ok: false,
        error: expect.objectContaining({
          reason: "invalidParams",
          path: "$.params.ids",
          code: -32602,
        }),
      });
    });

    it.each(IMPORT_METHODS)("accepts an import carrying a pack object (%s)", (method) => {
      const normalized = normalizeAgentControlRequest(
        request(method, { pack: { app: "PLVS" }, expectedRevision: 3, dryRun: true })
      );
      expect(normalized.request.params.pack).toEqual({ app: "PLVS" });
      expect(normalized.request.params.expectedRevision).toBe(3);
      expect(normalized.request.params.dryRun).toBe(true);
    });

    it.each(IMPORT_METHODS)("rejects an import with no pack (%s)", (method) => {
      const normalized = normalizeAgentControlRequest(request(method, { expectedRevision: 3 }));
      expect(normalized.error).toBeTruthy();
    });

    it.each(IMPORT_METHODS)("rejects a null pack (%s)", (method) => {
      const normalized = normalizeAgentControlRequest(
        request(method, { pack: null, expectedRevision: 3 })
      );
      expect(normalized).toEqual({
        ok: false,
        error: expect.objectContaining({
          reason: "invalidParams",
          path: "$.params.pack",
          code: -32602,
        }),
      });
    });

    it.each(IMPORT_METHODS)("rejects an array pack (%s)", (method) => {
      const normalized = normalizeAgentControlRequest(
        request(method, { pack: [], expectedRevision: 3 })
      );
      expect(normalized).toEqual({
        ok: false,
        error: expect.objectContaining({
          reason: "invalidParams",
          path: "$.params.pack",
          code: -32602,
        }),
      });
    });
  });

  it("normalizes transport.file.report to its session id", () => {
    expect(
      normalizeAgentControlRequest(request("transport.file.report", { sessionId: "file-1" }))
    ).toEqual({
      ok: true,
      request: {
        id: "req-1",
        method: "transport.file.report",
        params: { sessionId: "file-1" },
      },
    });
  });

  it.each(["json", "markdown"])(
    "keeps an explicit %s transport.file.report format",
    (reportFormat) => {
      expect(
        normalizeAgentControlRequest(
          request("transport.file.report", { sessionId: "file-1", reportFormat })
        )
      ).toEqual({
        ok: true,
        request: {
          id: "req-1",
          method: "transport.file.report",
          params: { sessionId: "file-1", reportFormat },
        },
      });
    }
  );

  it.each([
    [{}, "$.params.sessionId"],
    [{ sessionId: "" }, "$.params.sessionId"],
    [{ sessionId: "  " }, "$.params.sessionId"],
    [{ sessionId: 7 }, "$.params.sessionId"],
    [{ sessionId: "file-1", expectedRevision: 0 }, "$.params.expectedRevision"],
    [{ sessionId: "file-1", dryRun: true }, "$.params.dryRun"],
    [{ sessionId: "file-1", reportFormat: "pdf" }, "$.params.reportFormat"],
    [{ sessionId: "file-1", reportFormat: 1 }, "$.params.reportFormat"],
  ])("rejects transport.file.report params %j", (params, path) => {
    expect(normalizeAgentControlRequest(request("transport.file.report", params))).toMatchObject({
      ok: false,
      error: { reason: "invalidParams", path, code: -32602 },
    });
  });
});
