import { describe, expect, it } from "vitest";
import {
  DEFAULT_HARDWARE_DISPLAY,
  drivesHardwareDisplay,
  hardwareDisplayOverview,
  hardwareDisplayWorkbenchChoices,
  patchHardwareDisplay,
  describeHardwareDisplayStatus,
  hardwareDisplayChoices,
  normalizeHardwareDisplay,
} from "./hardwareDisplay.js";

const HELLO = {
  deviceId: "94:A9:90:F3:F7:78",
  model: "guition-jc1060p470c-i-w-y-lcd2",
  firmware: "0.6.0",
  resolution: [1024, 600],
};
const running = (status) => ({ running: true, displayId: null, status });

describe("Hardware Display setting", () => {
  it("is off with no display until set, and forgets a model without a display", () => {
    expect(normalizeHardwareDisplay(undefined)).toEqual(DEFAULT_HARDWARE_DISPLAY);
    expect(
      normalizeHardwareDisplay({
        enabled: "yes",
        displayId: " ",
        displayModel: "m",
        workbenchName: "w",
      })
    ).toEqual({
      enabled: false,
      displayId: null,
      displayModel: null,
      workbenchId: null,
      workbenchName: null,
    });
    expect(
      normalizeHardwareDisplay({ enabled: true, displayId: "94:A9", displayModel: "m" })
    ).toEqual({
      ...DEFAULT_HARDWARE_DISPLAY,
      enabled: true,
      displayId: "94:A9",
      displayModel: "m",
    });
  });

  it("offers each display plugged in, and the remembered one when it is not", () => {
    const setting = {
      ...DEFAULT_HARDWARE_DISPLAY,
      enabled: true,
      displayId: HELLO.deviceId,
      displayModel: HELLO.model,
    };
    expect(
      hardwareDisplayChoices(setting, [
        { id: HELLO.deviceId, port: "/dev/cu.usbmodem1" },
        { id: "12:34:56:78:9A:BC", port: "/dev/cu.usbmodem2" },
        { id: null, port: "/dev/cu.usbmodem3" },
        {
          id: "12:34:56:78:9A:BD",
          port: "/dev/cu.usbmodem4",
          model: "guition-jc8012p4a1c-i-w-y-lcd2",
        },
        {
          id: "12:34:56:78:9A:BE",
          port: "/dev/cu.usbmodem5",
          model: "guition-jc8012p4a1c-i-w-y-lcd2",
        },
        {
          id: "12:34:56:78:9A:BF",
          port: "/dev/cu.usbmodem6",
          model: "guition-jc1060p470c-i-w-y-lcd2",
        },
      ])
    ).toMatchObject([
      { id: HELLO.deviceId, label: 'Guition ESP32-P4 7" · F7:78', present: true },
      { id: "12:34:56:78:9A:BC", label: "Hardware Display", present: true },
      { id: "12:34:56:78:9A:BD", label: 'Guition ESP32-P4 10.1" · 9A:BD', present: true },
      { id: "12:34:56:78:9A:BE", label: 'Guition ESP32-P4 10.1" · 9A:BE', present: true },
      { id: "12:34:56:78:9A:BF", label: 'Guition ESP32-P4 7" · 9A:BF', present: true },
    ]);
    expect(hardwareDisplayChoices(setting, [])).toMatchObject([
      {
        id: HELLO.deviceId,
        label: 'Guition ESP32-P4 7" (Not Connected)',
        present: false,
      },
    ]);
  });
});

describe("Hardware Display identities", () => {
  it("uses model names alone for different displays and full serials for colliding tails", () => {
    const first = { id: HELLO.deviceId, model: HELLO.model, port: "a" };
    const second = { id: "11:22:33:44:F7:78", model: "guition-jc8012p4a1c-i-w-y-lcd2", port: "b" };
    const labels = (boards) =>
      hardwareDisplayChoices(DEFAULT_HARDWARE_DISPLAY, boards).map(({ label }) => label);
    expect(labels([first, second, first])).toEqual([
      'Guition ESP32-P4 7"',
      'Guition ESP32-P4 10.1"',
    ]);
    expect(labels([first, { ...second, model: first.model }])).toEqual([
      `Guition ESP32-P4 7" · ${first.id}`,
      `Guition ESP32-P4 7" · ${second.id}`,
    ]);
  });
});

describe("Hardware Display status", () => {
  it("keeps a verified but unsaved trial in Connecting without usable controls", () => {
    expect(
      describeHardwareDisplayStatus(true, {
        running: true,
        screenOn: true,
        status: {
          state: "connected",
          trialId: "pending",
          connectionId: 71,
          hello: { deviceId: "94:A9", firmwareChunkBytes: 1024 },
        },
      })
    ).toEqual({ display: null, detail: null, id: "connecting", label: "Connecting" });
  });

  it("is Off whatever the link last said once the setting is off", () => {
    expect(
      describeHardwareDisplayStatus(false, running({ state: "connected", hello: HELLO })).id
    ).toBe("off");
  });

  it("names why the link is still looking", () => {
    const searching = (code) =>
      describeHardwareDisplayStatus(true, running({ state: "searching", code, reason: "r" })).id;
    expect(searching("noDisplay")).toBe("searching");
    expect(searching("notFound")).toBe("notFound");
    expect(searching("chooseDisplay")).toBe("chooseDisplay");
    expect(searching("inUse")).toBe("inUse");
    expect(searching("openFailed")).toBe("unavailable");
    expect(describeHardwareDisplayStatus(true, { running: false, status: null }).id).toBe(
      "starting"
    );
    expect(describeHardwareDisplayStatus(true, running({ state: "opened" })).id).toBe("connecting");
    expect(
      describeHardwareDisplayStatus(true, running({ state: "disconnected", reason: "r" })).id
    ).toBe("reconnecting");
  });

  it.each([
    ["stable/normal", "Firmware 0.6.0"],
    ["dev/normal", "Firmware Dev 0.6.0"],
    ["dev/performance", "Firmware Dev 0.6.0"],
  ])("labels %s without changing the update version", (firmwareBuild, label) => {
    const hello = { ...HELLO, firmwareBuild };
    const status = describeHardwareDisplayStatus(true, running({ state: "connected", hello }));
    expect(status.detail).toBe(label + " \u00b7 1024\u00d7600");
    expect(status.display).toMatchObject({ firmware: "0.6.0", firmwareBuild });
  });

  it("describes the connected display and which side an incompatible one must update", () => {
    expect(
      describeHardwareDisplayStatus(true, running({ state: "connected", hello: HELLO }))
    ).toEqual({
      id: "connected",
      label: "Connected",
      detail: "Firmware 0.6.0 · 1024×600",
      display: {
        id: HELLO.deviceId,
        model: HELLO.model,
        firmware: "0.6.0",
        resolution: [1024, 600],
      },
    });
    const incompatible = (update) =>
      describeHardwareDisplayStatus(true, running({ state: "incompatible", hello: HELLO, update }))
        .label;
    expect(incompatible("device")).toBe("Update Display Firmware");
    expect(incompatible("host")).toBe("Update PLVS");
  });
});

describe("Which Workbench shows on the Hardware Display", () => {
  const on = { ...DEFAULT_HARDWARE_DISPLAY, enabled: true, workbenchId: "a", workbenchName: "A" };

  it("defaults to Main once and preserves the chosen Workbench across re-enables", () => {
    const turnedOn = patchHardwareDisplay(DEFAULT_HARDWARE_DISPLAY, { enabled: true }, "b");
    expect(turnedOn).toMatchObject({ enabled: true, workbenchId: "b", workbenchName: null });
    expect(patchHardwareDisplay(on, { workbenchId: "c", workbenchName: "C" }, "b")).toMatchObject({
      workbenchId: "c",
      workbenchName: "C",
    });
    // Choosing again keeps the name; a single-instance boot chooses nothing.
    expect(patchHardwareDisplay(on, { workbenchId: "a" }, "b").workbenchName).toBe("A");
    expect(
      patchHardwareDisplay(DEFAULT_HARDWARE_DISPLAY, { enabled: true }, null).workbenchId
    ).toBeNull();
  });

  it("waits for the chosen Workbench through role changes and missing inventories", () => {
    const drives = (setting, ownWorkspaceId, isMain) =>
      drivesHardwareDisplay(setting, { ownWorkspaceId, isMain });
    expect(drives(on, "a", false)).toBe(true);
    expect(drives(on, "main", true)).toBe(false);
    expect(drives(on, "b", false)).toBe(false);
    expect(drives({ ...on, workbenchId: null }, "main", true)).toBe(true);
    expect(drives({ ...on, workbenchId: null }, "b", false)).toBe(false);
    expect(drives({ ...on, enabled: false }, "a", true)).toBe(false);
    expect(drives(on, null, true)).toBe(false);
    const off = patchHardwareDisplay(on, { enabled: false }, "b");
    expect(patchHardwareDisplay(off, { enabled: true }, "b")).toEqual(on);
  });

  it("reports the driving Workbench's published status and lists the choices", () => {
    const connected = { id: "connected", label: "Connected", detail: "d", display: null };
    const instances = [
      { workspaceId: "main", displayName: "Speakers", trayState: { hardwareDisplay: connected } },
      { workspaceId: "b", displayName: "Spotify", trayState: { hardwareDisplay: null } },
    ];
    expect(hardwareDisplayOverview(on, instances)).toMatchObject({
      status: { id: "unavailable", display: null },
      drivingWorkbench: null,
      chosenRunning: false,
    });
    expect(hardwareDisplayOverview({ ...on, workbenchId: "b" }, instances).status.id).toBe(
      "starting"
    );
    expect(hardwareDisplayOverview({ ...on, workbenchId: "main" }, instances)).toEqual({
      status: connected,
      drivingWorkbench: { workspaceId: "main", displayName: "Speakers" },
      chosenRunning: true,
    });
    expect(hardwareDisplayOverview({ ...on, enabled: false }, instances).status.id).toBe("off");
    expect(hardwareDisplayWorkbenchChoices(on, instances)).toEqual([
      { id: "a", label: "A (Not Running)", running: false },
      { id: "main", label: "Speakers", running: true },
      { id: "b", label: "Spotify", running: true },
    ]);
  });
});
