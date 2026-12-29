/** @vitest-environment jsdom */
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
  const state = { runtime, settingsContext };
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
  return { run, settingsContext, methods: buildAgentControlCapabilities(runtime, 8).methods };
}

it.each([
  ["windows", true],
  ["linux", true],
  ["macos", false],
])("omits and refuses Remote outside macOS dev (%s, %s)", async (platform, dev) => {
  const { run, methods } = fixture(platform, dev);
  expect(methods.filter((id) => id.startsWith("display."))).toEqual([
    "display.inspect",
    "display.startWeb",
    "display.stopWeb",
  ]);
  await expect(run("display.startRemote", { expectedRevision: 8 })).rejects.toMatchObject({
    reason: "controlUnavailable",
  });
  expect(invoke).not.toHaveBeenCalled();
});

it("reports only current display status and never returns invitations or peer contents", async () => {
  const { run, settingsContext, methods } = fixture();
  expect(methods).toContain("display.allow");
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === "web_display_sharing"
      ? { available: true, running: true, session: "web", url: "private" }
      : {
          session: "remote",
          paired: false,
          approval: "active",
          wireless: true,
          path: "USB",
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
    remote: { session: "remote", route: "USB", request: "active", paired: false },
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
    ["display.allow", "allow", { request: "pending" }],
    ["display.deny", "deny", { request: "pending" }],
    ["display.forget", "forget", { session: "first" }],
    ["display.startWeb", "start", {}],
    ["display.stopWeb", "stopSession", { session: "first" }],
  ];
  expect(
    commandEntriesForFamily("display")
      .filter((entry) => entry.risk === "risky")
      .map((entry) => entry.id)
      .sort()
  ).toEqual(cases.map((row) => row[0]).sort());
  for (const [method, action, fields] of cases) {
    vi.mocked(invoke)
      .mockReset()
      .mockResolvedValue({ session: "first", invitation: "private", url: "private" });
    const params = { ...fields, expectedRevision: 8 };
    const normalize = (params) =>
      normalizeAgentControlRequest({ jsonrpc: "2.0", id: "test", method, params });
    expect(normalize(params).ok).toBe(true);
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
        token: Object.values(fields)[0] ?? null,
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
