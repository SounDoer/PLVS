/** @vitest-environment jsdom */
import * as clipboard from "../../ipc/clipboard.js";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { buildAgentControlCapabilities } from "../appSnapshot.js";
import { normalizeAgentControlRequest } from "../protocol.js";
import { commandEntriesForFamily } from "../commandManifest.js";
import { displayHandlers } from "./display.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
afterEach(() => {
  delete window.__PLVS_INITIAL_STATE__;
  vi.resetAllMocks();
});

function fixture(platform = "macos", dev = true) {
  window.__PLVS_INITIAL_STATE__ = { developmentEventFixtures: dev };
  const runtime = { platform, appVersion: "0.30.0" };
  const settingsContext = {
    workspaceId: "test",
    hardwareDisplayAvailable: true,
    hardwareDisplayStatus: {
      id: "connected",
      display: { id: "screen" },
      firmwareUpdate: { connectionId: 3 },
    },
    firmwareSummary: {
      connectionId: 3,
      displayId: "screen",
      id: "private",
      busy: true,
      phase: "download",
      progress: 37,
      downloading: true,
      message: "private",
    },
  };
  const state = { runtime, settingsContext, desktopActions: null, uiNavigation: null };
  const run = (method, params = {}) =>
    displayHandlers[method].run(
      /** @type {any} */ ({
        request: { method, params },
        snap: state,
        live: () => state,
        clock: { current: () => 8 },
        requestId: "one",
      })
    );
  return {
    run,
    state,
    settingsContext,
    methods: buildAgentControlCapabilities(runtime, 8).methods,
  };
}

it.each([
  ["linux", false],
  ["linux", true],
  ["unknown", false],
])("omits and refuses Remote on unsupported platforms (%s, %s)", async (platform, dev) => {
  const { run, methods } = fixture(platform, dev);
  expect(methods.filter((id) => id.startsWith("display."))).toEqual([
    "display.inspect",
    "display.startWeb",
    "display.stopWeb",
    "display.screenPower",
    "display.webLink",
    "display.copyWebLink",
    "display.rotateWeb",
    "display.showWebQr",
    "display.closeWebQr",
  ]);
  await expect(run("display.startRemote", { expectedRevision: 8 })).rejects.toMatchObject({
    reason: "controlUnavailable",
  });
  for (const method of ["display.allow", "display.deny"]) {
    await expect(run(method, { expectedRevision: 8, request: "pending" })).rejects.toMatchObject({
      reason: "controlUnavailable",
    });
  }
  expect(invoke).not.toHaveBeenCalled();
});

it.each([
  ["windows", false],
  ["macos", false],
  ["windows", true],
  ["macos", true],
])(
  "offers wireless Remote and request-bound USB decisions on %s (dev %s)",
  async (platform, dev) => {
    const { run, methods } = fixture(platform, dev);
    expect(methods).toContain("display.startRemote");
    expect(methods).toContain("display.issueRemote");
    for (const action of ["assign", "unassign", "rename", "resetName", "forget"])
      expect(methods).toContain("display." + action);
    for (const action of ["allow", "deny"]) {
      const method = "display." + action;
      expect(methods).toContain(method);
      vi.mocked(invoke).mockResolvedValueOnce({ session: "current" });
      await run(method, { expectedRevision: 8, request: "pending" });
      expect(invoke).toHaveBeenLastCalledWith("remote_display", { action, token: "pending" });
    }
  }
);

it("reports only current display status and never returns invitations or peer contents", async () => {
  const { run, settingsContext, methods } = fixture();
  expect(methods).toContain("display.allow");
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "web_display_sharing"
      ? { available: true, running: true, session: "web", url: "private" }
      : {
          session: "remote",
          devices: [
            {
              selector: "one",
              name: "Tablet",
              assigned: true,
              elsewhere: false,
              id: "private",
              display: { path: "USB", controls: "private" },
            },
            {
              selector: "two",
              name: "Phone",
              assigned: false,
              elsewhere: true,
              alias: "private",
            },
          ],
          approval: "active",
          wireless: true,
          controls: { pending: "private" },
          request: "private",
          invitation: "private",
        }
  );
  const { result } = await run("display.inspect");
  expect(result).toMatchObject({
    revision: 8,
    workspaceId: "test",
    web: { running: true, session: "web" },
    remote: {
      session: "remote",
      request: "active",
      devices: [
        { device: "one", name: "Tablet", assigned: true, elsewhere: false, route: "USB" },
        { device: "two", name: "Phone", assigned: false, elsewhere: true, route: null },
      ],
    },
    hardware: {
      firmware: { offered: true, phase: "download", progress: 37, downloading: true, busy: true },
    },
  });
  expect(JSON.stringify(result)).not.toContain("private");
  settingsContext.firmwareSummary.connectionId++;
  expect((await run("display.inspect")).result.hardware.firmware).toBeNull();
});

it("requires revision and the right selector for each risky action before dispatch", async () => {
  const { run } = fixture();
  /** @type {Array<[string,string,Record<string,string>]>} */
  const cases = [
    ["display.startRemote", "start", {}],
    ["display.stopRemote", "stop", { session: "first" }],
    ["display.remoteConnection", "usbOnly", { session: "first", mode: "usbOnly" }],
    ["display.allow", "allow", { request: "pending" }],
    ["display.deny", "deny", { request: "pending" }],
    ["display.assign", "assign", { session: "first", device: "two" }],
    ["display.unassign", "unassign", { session: "first", device: "two" }],
    ["display.rename", "rename", { session: "first", device: "two", name: "Desk" }],
    ["display.resetName", "rename", { session: "first", device: "two" }],
    ["display.forget", "forget", { session: "first", device: "two" }],
    ["display.startWeb", "start", {}],
    ["display.stopWeb", "stopSession", { session: "first" }],
    ["display.rotateWeb", "rotate", { session: "first" }],
    ["display.revokeRemote", "revoke", { invitationId: "first" }],
  ];
  expect(
    commandEntriesForFamily("display")
      .filter((entry) => entry.risk === "risky")
      .map((entry) => entry.id)
      .sort()
  ).toEqual(
    [
      ...cases.map((row) => row[0]),
      "display.issueRemote",
      "display.webLink",
      "display.copyWebLink",
      "display.showWebQr",
      "display.closeWebQr",
      "display.showRemoteQr",
      "display.closeRemoteQr",
    ].sort()
  );
  for (const [method, action, fields] of cases) {
    vi.mocked(invoke)
      .mockReset()
      .mockResolvedValue({ session: "first", invitation: "private", url: "private" });
    const params = { ...fields, expectedRevision: 8 };
    const normalize = (params) =>
      normalizeAgentControlRequest({ jsonrpc: "2.0", id: "test", method, params });
    expect(normalize(params).ok).toBe(true);
    if (fields.device) expect(normalize({ session: "first", expectedRevision: 8 }).ok).toBe(false);
    expect(normalize(fields).ok).toBe(false);
    expect(normalize({ ...params, invite: "x" }).ok).toBe(false);
    for (const key of Object.keys(fields))
      expect(normalize({ ...params, [key]: " " }).ok).toBe(false);
    await expect(run(method, { ...params, expectedRevision: 7 })).rejects.toMatchObject({
      reason: "revisionConflict",
    });
    expect(invoke).not.toHaveBeenCalled();
    const response = await run(method, params);
    expect(JSON.stringify(response)).not.toContain("private");
    expect(invoke).toHaveBeenCalledOnce();
    if (String(method).endsWith("Web"))
      expect(invoke).toHaveBeenCalledWith("web_display_sharing", { action, ...fields });
    else
      expect(invoke).toHaveBeenCalledWith("remote_display", {
        action,
        token: fields.device
          ? JSON.stringify({
              session: "first",
              selector: "two",
              alias: action === "rename" ? (fields.name ?? "") : undefined,
            })
          : (Object.values(fields)[0] ?? null),
      });
  }
});

it("preserves busy ownership and suppresses raw errors", async () => {
  const { run } = fixture();
  vi.mocked(invoke)
    .mockRejectedValueOnce("Remote Display is in use in another Workbench")
    .mockRejectedValue("private");
  await expect(run("display.startRemote", { expectedRevision: 8 })).rejects.toMatchObject({
    message: "Another Workbench owns Remote Display.",
  });
  await expect(run("display.allow", { expectedRevision: 8, request: "old" })).rejects.toMatchObject(
    { reason: "controlUnavailable", message: expect.not.stringContaining("private") }
  );
  const { result } = await run("display.inspect");
  expect(result.remote.available).toBe(false);
  expect(result.web.available).toBe(false);
  expect(JSON.stringify(result)).not.toContain("private");
});

it("returns credentials only on explicit requests, keeps copies private and binds screen power", async () => {
  const { run, state } = fixture();
  const params = { session: "test", expectedRevision: 8 };
  const write = vi.spyOn(clipboard, "writeClipboardText").mockResolvedValue(undefined);
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "web_display_sharing"
      ? { session: "test", url: "private-url", viewers: 3 }
      : name === "remote_display"
        ? {
            session: "test",
            invitationId: "handle",
            expiresInSeconds: 120,
            invitation: { invite: "private-code" },
          }
        : undefined
  );
  try {
    const { result } = await run("display.inspect");
    expect(result.web.viewers).toBe(3);
    expect(result.remote.expiresInSeconds).toBe(120);
    expect(JSON.stringify(result)).not.toContain("private");
    expect((await run("display.webLink", params)).result.url).toBe("private-url");
    expect((await run("display.issueRemote", params)).result.invitation.invite).toBe(
      "private-code"
    );
    expect(JSON.stringify(await run("display.copyWebLink", params))).not.toContain("private");
    expect(write).toHaveBeenCalledWith("private-url");
    await expect(run("display.webLink", { ...params, session: "wrong" })).rejects.toMatchObject({
      reason: "controlUnavailable",
    });
    state.desktopActions = {
      screenConnection: "current",
      screen: { display: { id: "unit" }, screen: { connectionId: 7 } },
    };
    const power = { connection: "old", power: "off", expectedRevision: 8 };
    await expect(run("display.screenPower", power)).rejects.toMatchObject({
      reason: "controlUnavailable",
    });
    await run("display.screenPower", { ...power, connection: "current" });
    expect(invoke).toHaveBeenLastCalledWith("hardware_display_set_screen_on", {
      displayId: "unit",
      connectionId: 7,
      on: false,
    });
  } finally {
    write.mockRestore();
  }
});

it.each(["Web", "Remote"])("opens and closes only the current %s Settings code", async (kind) => {
  const { run, state } = fixture();
  const control = {
    session: "test",
    open: false,
    setOpen: vi.fn((show) => {
      control.open = show;
    }),
    setQr: ({ show }) => control.setOpen(show),
  };
  let top = "settings";
  const inspectUi = () => ({ uiGeneration: top === "settings" ? 5 : 6, surfaces: [{ kind: top }] });
  state.uiNavigation = { inspectUi, activeControl: () => control };
  vi.mocked(invoke).mockResolvedValue({ session: "test" });
  const params = { session: "test", expectedRevision: 8, expectedUiGeneration: 5 };
  const show = "display.show" + kind + "Qr";
  await expect(run(show, { ...params, expectedUiGeneration: 4 })).rejects.toMatchObject({
    reason: "uiGenerationConflict",
  });
  await expect(run(show, { ...params, session: "stale" })).rejects.toMatchObject({
    reason: "controlUnavailable",
  });
  expect(control.setOpen).not.toHaveBeenCalled();
  await run(show, params);
  if (kind === "Remote") {
    control.inDialog = true;
    top = "remoteDisplay";
    await expect(run("display.closeRemoteQr", params)).rejects.toMatchObject({
      reason: "uiGenerationConflict",
    });
    await expect(
      run("display.showWebQr", { ...params, expectedUiGeneration: 6 })
    ).rejects.toMatchObject({ reason: "controlUnavailable" });
  }
  await run("display.close" + kind + "Qr", {
    ...params,
    expectedUiGeneration: inspectUi().uiGeneration,
  });
  expect(control.setOpen.mock.calls).toEqual([[true], [false]]);
});

it("warns that a temporary stop may not survive a restart", async () => {
  const { run } = fixture();
  const message = "Sharing stopped. Could not save the setting. Sharing may resume on restart.";
  vi.mocked(invoke).mockRejectedValueOnce(message);
  await expect(
    run("display.stopRemote", { session: "first", expectedRevision: 8 })
  ).rejects.toMatchObject({ message });
});

it("exposes and revokes saved consent even if Remote cannot start", async () => {
  const { run } = fixture();
  const blocked = {
    session: "blocked",
    enabled: true,
    running: false,
    unavailable: true,
    usbOnly: true,
  };
  vi.mocked(invoke).mockImplementation(async (name, params) => {
    if (name === "web_display_sharing") return {};
    return params && "action" in params && params.action === "stop"
      ? { ...blocked, enabled: false, session: "off" }
      : blocked;
  });
  const { result } = await run("display.inspect");
  expect(result.remote).toMatchObject({
    session: "blocked",
    enabled: true,
    running: false,
    available: false,
    connection: "usbOnly",
  });
  const stopped = await run("display.stopRemote", {
    expectedRevision: 8,
    session: result.remote.session,
  });
  expect(stopped.result.remote).toMatchObject({ enabled: false, running: false, session: "off" });
  expect(invoke).toHaveBeenCalledWith("remote_display", { action: "stop", token: "blocked" });
});
