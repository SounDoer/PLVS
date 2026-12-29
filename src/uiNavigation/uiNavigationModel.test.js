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
function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  visit(node);
  for (const child of Object.values(node)) walk(child, visit);
}

const program = (source) => parse(source, { sourceType: "module", plugins: ["jsx"] }).program;
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

// Keep each decision attached to its parent. A known action on a new item
// also needs review. Placement has its own target and must not get a generic one.
const statusRoutes = new Map([
  ["configuration-restart:restart-configuration", "ui.action"],
  ["channel-layout:channels", "ui.action"],
  ["channel-layout-inferred:channels", "ui.action"],
  ["firmware:firmware", "ui.action"],
  ["firmware:check-firmware", "ui.action"],
  ["update:update", "ui.action"],
  ["update:check-update", "ui.action"],
  ["panel-placement:unpin-add", "panel.confirmPlacement"],
]);

function statusInventory(sources, dynamic) {
  const ids = new Set();
  const routes = new Set();
  const dispatched = new Set();
  function action(id, value, allowForward) {
    if (value.type === "ConditionalExpression") {
      action(id, value.consequent, allowForward);
      action(id, value.alternate, allowForward);
    } else if (value.type === "LogicalExpression" && value.operator === "??") {
      action(id, value.left, allowForward);
      action(id, value.right, allowForward);
    } else if (
      allowForward &&
      value.type === "MemberExpression" &&
      value.object.name === id &&
      value.property.name === "action" &&
      dynamic.has(id)
    ) {
      const producer = dynamic.get(id);
      if (!producer) throw new Error("Missing Status producer for " + id);
      collect(id, producer, false);
    } else if (value.type === "StringLiteral") {
      const key = id + ":" + value.value;
      if (!statusRoutes.has(key)) throw new Error("Unknown Status decision " + key);
      routes.add(key);
    } else throw new Error("Unclassified Status decision for " + id);
  }
  function collect(id, root, allowForward = true) {
    walk(root, (node) => {
      if (node.type !== "ObjectProperty" || (node.key.name ?? node.key.value) !== "action") return;
      action(id, node.value, allowForward);
    });
  }
  for (const source of sources)
    walk(program(source), (node) => {
      if (node.type === "VariableDeclarator" && node.id.name === "runStatusAction") {
        walk(node.init, (branch) => {
          if (
            branch.type === "BinaryExpression" &&
            branch.operator === "===" &&
            branch.left.name === "action" &&
            branch.right.type === "StringLiteral"
          )
            dispatched.add(branch.right.value);
        });
      }
      if (
        node.type !== "CallExpression" ||
        node.callee.object?.name !== "items" ||
        !["push", "unshift"].includes(node.callee.property?.name)
      )
        return;
      for (const item of node.arguments) {
        const id = item.properties?.find((field) => field.key?.name === "id")?.value;
        if (id?.type !== "StringLiteral") throw new Error("Unclassified status producer");
        if (!UI_STATUS_IDS.includes(id.value)) throw new Error("Unknown status: " + id.value);
        ids.add(id.value);
        collect(id.value, item);
      }
    });
  return { ids, routes, dispatched };
}

it("rejects new Status decisions even with a known parent and unchanged shared button", () => {
  const check = (source) => statusInventory([source], new Map());
  expect(() => check('items.push({id:"unregistered"})')).toThrow("Unknown status: unregistered");
  expect(() => check('items.push({id:"notice",...(enabled && {action:"channels"})})')).toThrow(
    "Unknown Status decision notice:channels"
  );
  expect(() => check('items.push({id:"notice",action:calculateAction()})')).toThrow(
    "Unclassified Status decision"
  );
  const next = program('const offer={action:ready?"firmware":"flash"}');
  expect(() =>
    statusInventory(
      ['items.push({id:"firmware",action:firmware.action})'],
      new Map([["firmware", next]])
    )
  ).toThrow("Unknown Status decision firmware:flash");
});

it("classifies both Status producers, dynamic offers, dispatch branches and public targets", async () => {
  function fn(path, name) {
    for (const node of program(read(path)).body) {
      if (node.type !== "ExportNamedDeclaration") continue;
      const declaration = node.declaration;
      if (declaration?.type === "FunctionDeclaration" && declaration.id?.name === name)
        return declaration;
    }
    throw new Error("Missing Status producer " + name);
  }
  const { ids, routes, dispatched } = statusInventory(
    [read("../lib/appStatus.js"), read("../dock/DockAccessoriesContext.jsx")],
    new Map([
      ["firmware", fn("../hardwareDisplay/firmware/useFirmwareUpdates.js", "firmwareStatus")],
      ["update", fn("../dock/dockUpdateStatus.js", "dockUpdateStatus")],
    ])
  );
  expect(ids).toEqual(new Set(UI_STATUS_IDS));
  expect(routes).toEqual(new Set(statusRoutes.keys()));
  const { commandEntryById } = await import("../agentControl/commandManifest.js");
  const { METHOD_TABLE } = await import("../agentControl/handlers/index.js");
  for (const [key, route] of statusRoutes) {
    const [id, action] = key.split(":");
    expect(dispatched.has(action), key).toBe(true);
    expect(typeof METHOD_TABLE[commandEntryById.get(route).wireMethod]?.run).toBe("function");
    const [result] = projectUiStatus([{ id, action }]);
    expect(result.actionTarget).toBe(route === "ui.action" ? "status-action:" + key : undefined);
  }
});
