import { readFileSync } from "node:fs";
import { parse } from "@babel/parser";
import { describe, expect, it } from "vitest";
import { buildAppStatusItems } from "../lib/appStatus.js";
import {
  UI_NAVIGATION_ERROR_CODES,
  UI_SETTINGS_SECTIONS,
  UI_STATUS_IDS,
  UI_SURFACE_ACTIONS,
  UI_SURFACE_KINDS,
  UI_SURFACE_ORIGINS,
  createUiNavigationError,
  createUiSurfaceId,
  createUiNavigationState,
  mountUiSurface,
  projectUiInspection,
  projectUiStatus,
  unmountUiSurface,
} from "./uiNavigationModel.js";

describe("UI Navigation state", () => {
  it("publishes the stable semantic vocabulary", () => {
    expect(UI_SETTINGS_SECTIONS).toEqual([
      "behavior",
      "shortcuts",
      "appearance",
      "analysis",
      "transfer",
      "agent-control",
      "hardware-display",
      "about",
    ]);
    expect(UI_SURFACE_ORIGINS).toEqual(["navigable", "event", "nested"]);
    expect(UI_SURFACE_ACTIONS).toEqual(["close", "cancel"]);
    expect(UI_SURFACE_KINDS).toEqual(
      expect.arrayContaining(["settings", "panelSettings", "update", "crashReport"])
    );
    expect(UI_NAVIGATION_ERROR_CODES).toEqual([
      "uiGenerationConflict",
      "uiSurfaceNotFound",
      "uiTargetNotFound",
      "uiTargetNotVisible",
      "surfaceUnavailable",
      "uiActionUnavailable",
      "uiConflict",
      "uiBusy",
      "editorActive",
      "uiNotSettled",
    ]);
  });

  it("creates bounded opaque IDs without accepting semantic target input", () => {
    const entropy = [
      "0199f00d-1111-7000-8000-000000000001",
      "0199f00d-1111-7000-8000-000000000002",
    ];

    const first = createUiSurfaceId(() => entropy.shift());
    const second = createUiSurfaceId(() => entropy.shift());

    expect(first).toMatch(/^ui-[a-z0-9-]+$/);
    expect(first.length).toBeLessThanOrEqual(64);
    expect(second).not.toBe(first);
  });

  it("creates stable errors without copying private or unbounded details", () => {
    const error = createUiNavigationError("uiGenerationConflict", {
      expectedUiGeneration: 4,
      currentUiGeneration: 5,
      feedbackText: "do not expose this",
      candidates: Array.from({ length: 30 }, (_, index) => `surface-${index}`),
    });

    expect(error).toMatchObject({
      reason: "uiGenerationConflict",
      message: "The visible UI changed after it was inspected.",
      details: { expectedUiGeneration: 4, currentUiGeneration: 5 },
    });
    expect(JSON.stringify(error)).not.toContain("do not expose this");
  });

  it("reports bounded blocking editor identities without draft content", () => {
    const error = createUiNavigationError("editorActive", {
      editors: ["theme", "loudnessProfile"],
      document: { name: "private" },
    });
    expect(error).toMatchObject({
      reason: "editorActive",
      details: { editors: ["theme", "loudnessProfile"] },
    });
    expect(JSON.stringify(error)).not.toContain("private");
  });

  it("publishes the first mounted surface at generation one", () => {
    const initial = createUiNavigationState();
    const state = mountUiSurface(initial, {
      surfaceId: "ui-opaque-lifetime-1",
      kind: "settings",
      origin: "navigable",
      blocking: false,
      dirty: false,
      dismissible: true,
      supportedActions: ["close"],
      target: { section: "appearance" },
    });

    expect(
      projectUiInspection(state, {
        workbench: {
          instanceId: "instance-1",
          workspaceId: "workspace-1",
          displayName: "Studio",
        },
        window: { form: "normal", visible: true },
        activeBlockingEditors: [],
      })
    ).toEqual({
      uiGeneration: 1,
      workbench: {
        instanceId: "instance-1",
        workspaceId: "workspace-1",
        displayName: "Studio",
      },
      window: { form: "normal", visible: true },
      activeBlockingEditors: [],
      status: [],
      topSurfaceId: "ui-opaque-lifetime-1",
      surfaces: [
        {
          surfaceId: "ui-opaque-lifetime-1",
          kind: "settings",
          origin: "navigable",
          blocking: false,
          dirty: false,
          dismissible: true,
          supportedActions: ["close"],
          target: { section: "appearance" },
        },
      ],
    });
  });

  it("does not advance generation for an identical repeated observation", () => {
    const surface = {
      surfaceId: "ui-opaque-lifetime-1",
      kind: "settings",
      origin: "navigable",
      blocking: false,
      dirty: false,
      dismissible: true,
      supportedActions: ["close"],
      target: { section: "appearance" },
    };
    const mounted = mountUiSurface(createUiNavigationState(), surface);

    const repeated = mountUiSurface(mounted, {
      ...surface,
      supportedActions: [...surface.supportedActions],
      target: { ...surface.target },
    });

    expect(repeated).toBe(mounted);
    expect(repeated.uiGeneration).toBe(1);
  });

  it("advances once when the exact surface lifetime unmounts", () => {
    const mounted = mountUiSurface(createUiNavigationState(), {
      surfaceId: "ui-opaque-lifetime-1",
      kind: "settings",
      origin: "navigable",
      blocking: false,
      dirty: false,
      dismissible: true,
      supportedActions: ["close"],
      target: { section: "appearance" },
    });

    const unmounted = unmountUiSurface(mounted, "ui-opaque-lifetime-1");
    const repeated = unmountUiSurface(unmounted, "ui-opaque-lifetime-1");

    expect(unmounted).toEqual({ uiGeneration: 2, surfaces: [] });
    expect(repeated).toBe(unmounted);
  });

  it("ignores volatile observations but advances for a semantic target change", () => {
    const initial = createUiNavigationState();
    const mounted = mountUiSurface(initial, {
      surfaceId: "ui-opaque-lifetime-1",
      kind: "settings",
      origin: "navigable",
      blocking: false,
      dirty: false,
      dismissible: true,
      supportedActions: ["close"],
      pointer: { x: 10, y: 20 },
      progress: 0.1,
      target: { section: "appearance", scrollTop: 120, typedValue: "private" },
    });
    const noisyRepeat = mountUiSurface(mounted, {
      surfaceId: "ui-opaque-lifetime-1",
      kind: "settings",
      origin: "navigable",
      blocking: false,
      dirty: false,
      dismissible: true,
      supportedActions: ["close"],
      pointer: { x: 90, y: 70 },
      progress: 0.8,
      target: { section: "appearance", scrollTop: 400, typedValue: "changed" },
    });
    const retargeted = mountUiSurface(noisyRepeat, {
      surfaceId: "ui-opaque-lifetime-1",
      kind: "settings",
      origin: "navigable",
      blocking: false,
      dirty: false,
      dismissible: true,
      supportedActions: ["close"],
      target: { section: "analysis" },
    });

    expect(noisyRepeat).toBe(mounted);
    expect(retargeted.uiGeneration).toBe(2);
    expect(retargeted.surfaces[0]).toEqual({
      surfaceId: "ui-opaque-lifetime-1",
      kind: "settings",
      origin: "navigable",
      blocking: false,
      dirty: false,
      dismissible: true,
      supportedActions: ["close"],
      target: { section: "analysis" },
    });
  });

  it("projects real event decisions without exposing content or unsafe actions", () => {
    const state = mountUiSurface(createUiNavigationState(), {
      surfaceId: "ui-event-lifetime-1",
      kind: "crashReport",
      origin: "event",
      blocking: true,
      dirty: true,
      dismissible: true,
      supportedActions: ["cancel", "confirm", "send"],
      target: {
        phase: "review",
        reportBody: "private crash report",
        email: "person@example.com",
      },
    });

    expect(state.surfaces[0]).toEqual({
      surfaceId: "ui-event-lifetime-1",
      kind: "crashReport",
      origin: "event",
      blocking: true,
      dirty: true,
      dismissible: true,
      supportedActions: ["cancel"],
      target: { phase: "review" },
    });
    expect(JSON.stringify(state)).not.toContain("private crash report");
    expect(JSON.stringify(state)).not.toContain("person@example.com");
  });

  it("rejects descriptors outside the stable semantic vocabulary", () => {
    expect(() =>
      mountUiSurface(createUiNavigationState(), {
        surfaceId: "ui-opaque-lifetime-1",
        kind: "domDialog",
        origin: "selector",
        supportedActions: ["click"],
      })
    ).toThrow("UI surface kind is invalid.");
  });

  it("keeps published state immutable so generation cannot be bypassed", () => {
    const state = mountUiSurface(createUiNavigationState(), {
      surfaceId: "ui-opaque-lifetime-1",
      kind: "settings",
      origin: "navigable",
      blocking: false,
      dismissible: true,
      supportedActions: ["close"],
      target: { section: "appearance" },
    });

    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state.surfaces)).toBe(true);
    expect(Object.isFrozen(state.surfaces[0])).toBe(true);
    expect(Object.isFrozen(state.surfaces[0].target)).toBe(true);
  });
});

describe("Status projection", () => {
  it("projects firmware actions without exposing messages or adding install", () => {
    for (const action of ["check-firmware", "firmware"]) {
      const items = buildAppStatusItems({ firmware: { action, phase: "error", text: "private" } });
      expect(projectUiStatus(items)).toEqual([
        {
          id: "firmware",
          kind: "error",
          phase: "error",
          action,
          actionTarget: `status-action:firmware:${action}`,
        },
      ]);
    }
  });
  it("changes dismiss targets for a new warning and never offers dismissal for active outages", () => {
    const current = (version) =>
      projectUiStatus(buildAppStatusItems({ audioDrop: { chunks: 5, since: 0, version } }))[0]
        .dismissTarget;
    expect(current(5)).toBe("status-dismiss:audio-drop:5");
    expect(current(6)).not.toBe(current(5));
    const incomplete = projectUiStatus(
      buildAppStatusItems({
        mixCapture: { unavailable: [], total: 2, incomplete: true, episode: 9 },
      })
    );
    expect(incomplete[0].dismissTarget).toBe("status-dismiss:mix-capture:9");
  });
  it("reports every status condition the toolbar can show, by identity only", () => {
    const items = buildAppStatusItems({
      layoutInferred: { name: "7.1", channelCount: 8 },
      audioDrop: { chunks: 1, since: 0 },
      interruption: { count: 1, measurementId: 2 },
      mixCapture: { unavailable: ["Player"], total: 2, incomplete: false },
    });
    expect(
      projectUiStatus([{ id: "panel-placement", kind: "warning", action: "unpin-add" }])
    ).toEqual([{ id: "panel-placement", kind: "warning" }]);
    expect(projectUiStatus(items)).toEqual([
      expect.objectContaining({ id: "audio-drop", kind: "warning" }),
      {
        id: "audio-interruption",
        kind: "warning",
        dismissTarget: "status-dismiss:audio-interruption:2:1",
      },
      { id: "mix-capture", kind: "warning" },
      {
        id: "channel-layout-inferred",
        kind: "info",
        helpTopic: "channel-layout-inferred",
        helpTarget: "status-help:channel-layout-inferred:channel-layout-inferred",
        action: "channels",
        actionTarget: "status-action:channel-layout-inferred:channels",
      },
    ]);
  });
});

// Check the producer independently of which conditional branches fixtures happen to exercise.
function statusIds(source) {
  const ids = new Set();
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (
      node?.type === "CallExpression" &&
      node.callee.object?.name === "items" &&
      ["push", "unshift"].includes(node.callee.property?.name)
    ) {
      for (const item of node.arguments) {
        const id = item.properties?.find((field) => field.key?.name === "id")?.value;
        if (id?.type !== "StringLiteral") throw new Error("Unclassified status producer");
        ids.add(id.value);
      }
    }
    for (const child of Object.values(node)) visit(child);
  }
  visit(parse(source, { sourceType: "module", plugins: ["jsx"] }).program);
  return ids;
}

it("rejects unknown Status producers and stale public entries", () => {
  const declared = new Set(UI_STATUS_IDS);
  const check = (source) => {
    const ids = statusIds(source);
    for (const id of ids) if (!declared.has(id)) throw new Error("Unknown status: " + id);
    return ids;
  };
  expect(() => check('items.push({id:"unregistered"})')).toThrow("Unknown status: unregistered");
  const found = new Set();
  for (const path of ["../lib/appStatus.js", "../dock/DockAccessoriesContext.jsx"]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    for (const id of check(source)) found.add(id);
  }
  expect(found).toEqual(declared);
});
