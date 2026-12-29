import { describe, it, expect, vi } from "vitest";
import { createFirmwareController, targetId } from "./controller.js";
import { firmwareStatus, firmwareSummary } from "./useFirmwareUpdates.js";
import { buildAppStatusItems } from "../../lib/appStatus.js";

const device = {
  displayId: "A",
  connectionId: 3,
  model: "guition-jc1060p470c-i-w-y-lcd2",
  firmware: "0.1.0",
};
const offer = {
  id: "signed",
  status: "available",
  version: "0.1.2",
  model: device.model,
  ready: false,
};
const auto = { choiceMade: true, autoCheck: true, autoDownload: true };
const details = { action: "details", ...device, id: offer.id };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function setup() {
  const api = {
    installDisplayFirmware: vi.fn(async () => {}),
    cachedDisplayFirmware: vi.fn(async () => null),
    checkDisplayFirmware: vi.fn().mockResolvedValue(offer),
    stageDisplayFirmware: vi.fn(async () => {}),
    cancelBackgroundFirmware: vi.fn(async () => {}),
  };
  const controller = createFirmwareController(api);
  return { api, controller };
}

describe("driving Workbench firmware updates", () => {
  it("waits for consent and an eligible device, stages once and never installs automatically", async () => {
    const { api, controller: c } = setup();
    c.configure({ ...auto, choiceMade: false }, true);
    c.connect(device);
    await settle();
    expect(api.checkDisplayFirmware).not.toHaveBeenCalled();
    c.configure(auto, true);
    await settle();
    c.connect({ ...device });
    expect(api.checkDisplayFirmware).toHaveBeenCalledTimes(1);
    expect(api.stageDisplayFirmware).toHaveBeenCalledExactlyOnceWith({
      displayId: "A",
      connectionId: 3,
      id: "signed",
      automatic: true,
    });
    expect(c.read().offer.ready).toBe(true);
    expect(c.read().details).toBe(false);
    expect(api.installDisplayFirmware).not.toHaveBeenCalled();
    api.cachedDisplayFirmware.mockResolvedValueOnce(offer);
    c.configure({ ...auto, autoCheck: false }, true);
    expect(c.request(details)).toBe(false);
    await settle();
    expect(api.cancelBackgroundFirmware).toHaveBeenCalledWith(true);
    expect(c.read().offer.ready).toBe(false);
    c.connect(null);
    c.configure(auto, true);
    expect(api.checkDisplayFirmware).toHaveBeenCalledTimes(1);
  });
  it("keeps staging off on unsupported hosts and preserves both status actions", async () => {
    const { api, controller: c } = setup();
    c.configure(auto, false);
    c.connect(device);
    await settle();
    expect(api.stageDisplayFirmware).not.toHaveBeenCalled();
    const items = buildAppStatusItems({
      update: { text: "Desktop", phase: "ready" },
      firmware: firmwareStatus(c.read()),
    });
    expect(items.map((item) => item.action)).toEqual(["update", "firmware"]);
  });
  it("discards stale answers and rejects a stale confirmation even when the same model reconnects", async () => {
    const { api, controller: c } = setup();
    const stale = deferred();
    api.checkDisplayFirmware.mockImplementationOnce(() => stale.promise);
    c.connect(device);
    const pending = c.check();
    c.connect({ ...device, connectionId: 4 });
    stale.resolve(offer);
    await pending;
    expect(c.read().offer).toBeNull();
    expect(c.request(details)).toBe(false);
    await c.check();
    expect(c.request({ ...details, connectionId: 4 })).toBe(true);
    const old = targetId(c.read());
    c.connect({ ...device, connectionId: 5 });
    await c.check();
    c.request({ ...details, connectionId: 5 });
    expect(await c.confirm(old)).toBe(false);
    expect(api.installDisplayFirmware).not.toHaveBeenCalled();
  });
  it("restores verified bytes offline, defers the reminder and keeps a signed withdrawal authoritative", async () => {
    const { api, controller: c } = setup();
    api.cachedDisplayFirmware.mockResolvedValue({ ...offer, ready: true });
    api.checkDisplayFirmware.mockRejectedValueOnce(new Error("offline"));
    c.configure(auto, true);
    c.connect(device);
    await settle();
    expect(c.read()).toMatchObject({
      details: false,
      offer: { ready: true },
      error: "Error: offline",
    });
    c.eligible(true);
    expect(c.read().details).toBe(true);
    c.dismiss();
    expect(firmwareSummary(c.read()).message).toBe("Check Failed · Saved Update Ready");
    expect(firmwareStatus(c.read())).toMatchObject({
      text: "Firmware Check Failed · Saved Update Ready",
      action: "firmware",
    });
    c.eligible(true);
    expect(c.read().details).toBe(false);
    api.checkDisplayFirmware.mockResolvedValueOnce({ status: "noRelease" });
    await c.check();
    expect(c.request(details)).toBe(false);
    expect(c.read().offer).toEqual({ status: "noRelease" });
  });
  it.each([
    [false, "download", "Download Failed"],
    [true, "download", "Download Failed"],
    [false, "cache", "Cache Error"],
    [false, "check", "Check Failed"],
  ])(
    "recovers a verified fallback after a staging failure without retargeting open details (open %s, stage %s)",
    async (open, stage, label) => {
      const { api, controller: c } = setup();
      const saved = { ...offer, id: "previous", version: "0.1.1", ready: true };
      const pending = deferred();
      api.cachedDisplayFirmware.mockResolvedValue(saved);
      api.stageDisplayFirmware.mockImplementationOnce(() => pending.promise);
      c.configure(auto, true);
      c.connect(device);
      await settle();
      expect(c.read().phase).toBe("download");
      if (open) expect(c.request(details)).toBe(true);
      pending.reject(
        stage === "download" ? new Error("offline") : { stage, message: "staging failed" }
      );
      await settle();
      expect(c.read()).toMatchObject({
        offer: open ? offer : saved,
        phase: "idle",
        details: open,
        error: stage === "download" ? "Error: offline" : "staging failed",
      });
      expect(firmwareSummary(c.read()).message).toBe(
        open ? label : `${label} · Saved Update Ready`
      );
      expect(firmwareStatus(c.read())).toMatchObject({
        text: open ? `Firmware ${label}` : `Firmware ${label} · Saved Update Ready`,
        action: "firmware",
      });
      expect(api.installDisplayFirmware).not.toHaveBeenCalled();
    }
  );
  it("suspends actions during offline fallback and revokes the retained offer after preference cleanup", async () => {
    const { api, controller: c } = setup();
    const pending = deferred();
    const saved = { ...offer, id: "older", version: "0.1.1", ready: true };
    api.cachedDisplayFirmware
      .mockResolvedValueOnce(saved)
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce(offer);
    api.stageDisplayFirmware.mockRejectedValueOnce(new Error("offline"));
    c.configure(auto, true);
    c.connect(device);
    await settle();
    expect(c.request(details)).toBe(false);
    expect(firmwareStatus(c.read())).toBeNull();
    pending.resolve(saved);
    await settle();
    expect(c.read().offer).toEqual(saved);
    c.configure({ ...auto, autoDownload: false }, true);
    expect(c.read().offer).toBeNull();
    await settle();
    expect(c.request({ ...details, id: saved.id })).toBe(false);
    expect(c.read().offer).toEqual(offer);
    expect(api.checkDisplayFirmware).toHaveBeenCalledTimes(1);
  });
  it.each(["requiresPlvs", "noRelease", "upToDate"])(
    "retains %s after switching off automatic checks",
    async (status) => {
      const { api, controller: c } = setup();
      const result = { status, minimumPlvs: "0.31.0" };
      api.checkDisplayFirmware.mockResolvedValueOnce(result);
      c.configure(auto, true);
      c.connect(device);
      await settle();
      c.configure({ ...auto, autoCheck: false }, true);
      await settle();
      expect(c.read().offer).toEqual(result);
      expect(api.checkDisplayFirmware).toHaveBeenCalledTimes(1);
    }
  );
  it("restores the saved offer only after the failed replacement dialog closes", async () => {
    const { api, controller: c } = setup();
    const pending = deferred();
    const saved = { ...offer, id: "saved", version: "0.1.1", ready: true };
    api.cachedDisplayFirmware.mockResolvedValue(saved);
    api.stageDisplayFirmware.mockImplementationOnce(() => pending.promise);
    c.configure(auto, true);
    c.connect(device);
    await settle();
    expect(c.request(details)).toBe(true);
    pending.reject(new Error("offline"));
    await settle();
    expect(c.read().offer).toEqual(offer);
    c.dismiss();
    expect(c.request(details)).toBe(false);
    await settle();
    expect(c.read().offer).toEqual(saved);
    expect(api.checkDisplayFirmware).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["download", true],
    ["download", false],
    ["cache", true],
    ["cache", false],
    ["check", true],
    ["install", false],
    ["reboot", false],
  ])(
    "rechecks a saved package after a failed manual replacement (%s, eligible: %s)",
    async (stage, eligible) => {
      const { api, controller: c } = setup();
      const saved = { ...offer, id: "saved", version: "0.1.1", ready: true };
      api.cachedDisplayFirmware
        .mockResolvedValueOnce(saved)
        .mockResolvedValueOnce(
          eligible ? saved : { ...offer, ready: stage === "install" || stage === "reboot" }
        );
      api.installDisplayFirmware.mockRejectedValueOnce({ stage, message: "offline" });
      c.configure({ ...auto, autoDownload: false }, true);
      c.connect(device);
      await settle();
      expect(c.request(details)).toBe(true);
      const failedTarget = targetId(c.read());
      expect(await c.confirm(failedTarget)).toBe(false);
      expect(c.read().offer).toEqual(offer);
      c.dismiss();
      expect(c.request(details)).toBe(false);
      await settle();
      api.checkDisplayFirmware.mockRejectedValueOnce(new Error("offline"));
      expect(await c.check()).toBe(false);
      expect(c.read().offer).toEqual(eligible ? saved : null);
      expect(c.request({ ...details, id: saved.id })).toBe(eligible);
      expect(await c.confirm(failedTarget)).toBe(false);
      expect(api.installDisplayFirmware).toHaveBeenCalledTimes(1);
      if (eligible) {
        expect(await c.confirm(targetId(c.read()))).toBe(true);
        expect(api.installDisplayFirmware).toHaveBeenLastCalledWith({
          displayId: "A",
          connectionId: 3,
          id: saved.id,
        });
      }
    }
  );
  it.each([true, false])(
    "drops an offer revoked during replacement resolution (details open: %s)",
    async (open) => {
      const { api, controller: c } = setup();
      const pending = deferred();
      api.stageDisplayFirmware.mockImplementationOnce(() => pending.promise);
      c.configure(auto, true);
      c.connect(device);
      await settle();
      if (open) expect(c.request(details)).toBe(true);
      pending.reject(new Error("network unavailable"));
      await settle();
      if (open) c.dismiss();
      await settle();
      expect(c.read().offer).toBeNull();
      expect(firmwareStatus(c.read())).toEqual({
        phase: "error",
        text: "Firmware Download Failed",
        action: "check-firmware",
      });
      expect(c.request(details)).toBe(false);
      expect(api.installDisplayFirmware).not.toHaveBeenCalled();
    }
  );
  it("never redirects a confirmed install on disconnect or cancels it when preferences change", async () => {
    const { api, controller: c } = setup();
    const pending = deferred();
    api.installDisplayFirmware.mockImplementation(() => pending.promise);
    c.configure(auto, true);
    c.connect(device);
    await settle();
    c.request(details);
    const installing = c.confirm(targetId(c.read()));
    c.progress({ id: "wrong", connectionId: 3, phase: "reboot", progress: 100 });
    c.dismiss();
    c.connect(null);
    c.configure(null, true);
    expect(c.read()).toMatchObject({ busy: true, details: true, phase: "install" });
    expect(await c.confirm(targetId(c.read()))).toBe(false);
    c.connect({ ...device, displayId: "B", connectionId: 4 });
    pending.reject(new Error("Unexpected display"));
    expect(await installing).toBe(false);
    expect(api.installDisplayFirmware).toHaveBeenCalledExactlyOnceWith({
      displayId: "A",
      connectionId: 3,
      id: "signed",
    });
    expect(c.read()).toMatchObject({ busy: false, device: { displayId: "B" }, installed: null });
  });
  it.each([
    ["install", "install", "Update Failed"],
    ["reboot", "reboot", "Update Failed"],
    ["install", "download", "Download Failed"],
    ["reboot", "cache", "Cache Error"],
    ["download", "install", "Update Failed"],
    ["download", "reboot", "Update Failed"],
  ])(
    "uses the final rejection after %s progress (native stage=%s)",
    async (phase, stage, label) => {
      const { api, controller: c } = setup();
      const pending = deferred();
      api.installDisplayFirmware.mockImplementationOnce(() => pending.promise);
      c.configure(auto, true);
      c.connect(device);
      await settle();
      expect(c.read().offer.ready).toBe(true);
      expect(c.request(details)).toBe(true);
      const installing = c.confirm(targetId(c.read()));
      c.progress({ connectionId: 3, id: offer.id, phase, progress: 100 });
      pending.reject({ stage, message: "Native failure" });
      expect(await installing).toBe(false);
      c.progress({ connectionId: 3, id: offer.id, phase, progress: 100 });
      expect(c.read().error).toBe("Native failure");
      expect(firmwareSummary(c.read()).message).toBe(label);
      expect(firmwareStatus(c.read())).toEqual({
        phase: "error",
        text: `Firmware ${label}`,
        action: "firmware",
      });
    }
  );
  it("distinguishes cleanup failures from installation and clears the error after a successful check", async () => {
    const { api, controller: c } = setup();
    c.configure(auto, true);
    c.connect(device);
    await settle();
    api.cancelBackgroundFirmware.mockRejectedValueOnce(new Error("Storage unavailable"));
    c.configure(null, true);
    await settle();
    expect(firmwareStatus(c.read())).toEqual({
      phase: "error",
      text: "Firmware Cache Error",
      action: "check-firmware",
    });
    expect(await c.check()).toBe(true);
    expect(firmwareStatus(c.read()).phase).toBe("available");
    expect(api.installDisplayFirmware).not.toHaveBeenCalled();
  });
  it("retries a failed cleanup request after the confirmed install without interrupting it", async () => {
    const { api, controller: c } = setup();
    const pending = deferred();
    api.installDisplayFirmware.mockImplementationOnce(() => pending.promise);
    api.cancelBackgroundFirmware.mockRejectedValueOnce(new Error("Storage unavailable"));
    c.configure(auto, true);
    c.connect(device);
    await settle();
    expect(c.request(details)).toBe(true);
    const installing = c.confirm(targetId(c.read()));
    c.configure(null, true);
    await settle();
    expect(api.cancelBackgroundFirmware).toHaveBeenCalledExactlyOnceWith(true);
    expect(c.read().busy).toBe(true);
    pending.resolve();
    expect(await installing).toBe(true);
    await settle();
    expect(api.cancelBackgroundFirmware.mock.calls).toEqual([[true], [true]]);
    expect(api.installDisplayFirmware).toHaveBeenCalledTimes(1);
    expect(c.read()).toMatchObject({ busy: false, installed: offer.version });
  });
  it("keeps a restart failure visible while checking the new connection and refuses stale installs", async () => {
    const { api, controller: c } = setup();
    const attempt = deferred();
    api.installDisplayFirmware.mockImplementation(() => attempt.promise);
    c.configure(auto, true);
    c.connect(device);
    await settle();
    c.request(details);
    const id = targetId(c.read());
    const pending = c.confirm(id);
    c.progress({ id: offer.id, connectionId: 3, phase: "reboot", progress: 100 });
    c.connect(null);
    attempt.reject(new Error("The display restarted with the previous firmware."));
    await pending;
    api.checkDisplayFirmware.mockRejectedValueOnce(new Error("offline"));
    c.connect({ ...device, connectionId: 8 });
    await settle();
    expect(c.read().failure).toMatchObject({
      error: expect.stringContaining("previous firmware"),
      errorStage: "install",
      device,
    });
    expect(firmwareStatus(c.read())).toBeNull();
    expect(await c.confirm(id)).toBe(false);
    expect(api.checkDisplayFirmware).toHaveBeenCalledTimes(2);
    c.dismiss();
    expect(c.read().failure).toBeNull();
    expect(firmwareStatus(c.read())).toMatchObject({
      text: "Firmware Check Failed",
      action: "check-firmware",
    });
    const checking = c.check();
    expect(firmwareStatus(c.read())).toBeNull();
    await checking;
    expect(firmwareStatus(c.read()).action).toBe("firmware");
  });
});

describe("Agent Control firmware delegation", () => {
  async function fixture() {
    const { controller, api } = setup();
    controller.connect(device);
    await settle();
    const { firmwareHandlers } = await import("../../agentControl/handlers/firmware.js");
    let visible = true;
    let covered = false;
    let generation = 1;
    let presentation = 1;
    const live = () => ({
      desktopActions: { firmware: controller },
      uiNavigation: {
        inspectUi: () => ({
          window: { form: "normal", visible },
          uiGeneration: generation,
          surfaces: [{ kind: "update" }, ...(covered ? [{ kind: "confirmation" }] : [])],
        }),
        activeControl: () => ({
          form: "normal",
          id: presentation,
          target: targetId(controller.read().failure ?? controller.read()),
        }),
      },
    });
    async function run(action, params = {}) {
      const method = "firmware." + action;
      return (
        await firmwareHandlers[method].run(
          /** @type {any} */ ({
            live,
            clock: { current: () => 3 },
            requestId: "test",
            request: { method, params: { expectedRevision: 3, ...params } },
          })
        )
      ).result;
    }
    const inspect = () => run("inspect");
    const { connection } = await inspect();
    return {
      controller,
      api,
      inspect,
      run,
      connection,
      cover: (next) => {
        covered = next;
        generation++;
      },
      show: (next) => {
        visible = next;
        presentation++;
      },
    };
  }
  it("checks and verifies manually, binds each confirmation to its review and rejects stale retries", async () => {
    const { api, controller, inspect, run, connection } = await fixture();
    const refused = { reason: "controlUnavailable" };
    await expect(run("check", { connection: "wrong" })).rejects.toMatchObject(refused);
    expect(api.checkDisplayFirmware).not.toHaveBeenCalled();
    await run("check", { connection });
    await settle();
    const first = await inspect();
    expect(first.offer).toMatchObject({ version: offer.version, ready: false });
    expect(JSON.stringify(first)).not.toContain(offer.id);
    await run("stage", { target: first.target });
    await settle();
    expect(api.stageDisplayFirmware).toHaveBeenCalledWith({
      connectionId: 3,
      displayId: "A",
      id: offer.id,
      automatic: false,
    });
    const staged = await inspect();
    expect(staged.offer.ready).toBe(true);
    await expect(
      run("install", { target: staged.target, version: offer.version })
    ).rejects.toMatchObject(refused);
    await run("review", { target: staged.target });
    const reviewed = await inspect();
    const confirm = { target: reviewed.target, version: offer.version };
    await expect(run("install", { ...confirm, version: "0.1.1" })).rejects.toMatchObject(refused);
    await expect(run("install", { ...confirm, target: staged.target })).rejects.toMatchObject(
      refused
    );
    await expect(run("retry", confirm)).rejects.toMatchObject(refused);
    expect(api.installDisplayFirmware).not.toHaveBeenCalled();
    const pending = deferred();
    api.installDisplayFirmware.mockReturnValueOnce(pending.promise);
    expect(await run("install", confirm)).toMatchObject({ accepted: true });
    controller.progress({ connectionId: 3, id: offer.id, phase: "reboot", progress: 88 });
    expect(await inspect()).toMatchObject({ phase: "reboot", progress: 88, busy: true });
    await expect(run("install", confirm)).rejects.toMatchObject(refused);
    pending.reject(new Error("private path"));
    await settle();
    const failed = await inspect();
    expect(failed.errorStage).toBe("install");
    expect(JSON.stringify(failed)).not.toContain("private");
    await expect(run("retry", confirm)).rejects.toMatchObject(refused);
    await run("retry", { target: failed.target, version: offer.version });
    await settle();
    expect(api.installDisplayFirmware).toHaveBeenCalledTimes(2);
    expect(await inspect()).toMatchObject({ installed: offer.version, busy: false, target: null });
  });
  it("refuses a covered review and invalidates all old targets on reconnect", async () => {
    const { controller, inspect, api, run, connection, cover, show } = await fixture();
    await run("check", { connection });
    await settle();
    await run("review", { target: (await inspect()).target });
    await run("dismiss", { target: (await inspect()).target });
    await run("review", { target: (await inspect()).target });
    const { target } = await inspect();
    const refused = { reason: "controlUnavailable" };
    cover(true);
    expect(await inspect()).toMatchObject({ reviewing: false, target: null });
    cover(false);
    await expect(run("install", { target, version: offer.version })).rejects.toMatchObject(refused);
    const beforeHide = await inspect();
    expect(beforeHide.reviewing).toBe(true);
    show(false);
    expect(await inspect()).toMatchObject({ reviewing: false, target: null });
    await expect(
      run("install", { target: beforeHide.target, version: offer.version })
    ).rejects.toMatchObject(refused);
    show(true);
    const reopened = await inspect();
    expect(reopened.target).not.toBe(beforeHide.target);
    expect(reopened.reviewing).toBe(true);
    cover(true);
    cover(false);
    await expect(
      run("install", { target: reopened.target, version: offer.version })
    ).rejects.toMatchObject(refused);
    await expect(run("install", { target, version: offer.version })).rejects.toMatchObject({
      reason: "controlUnavailable",
    });
    controller.connect({ ...device, connectionId: 4 });
    await settle();
    expect((await inspect()).connection).not.toBe(connection);
    await expect(run("check", { connection })).rejects.toMatchObject({
      reason: "controlUnavailable",
    });
    await expect(run("install", { target, version: offer.version })).rejects.toMatchObject({
      reason: "controlUnavailable",
    });
    expect(api.installDisplayFirmware).not.toHaveBeenCalled();
  });
});
