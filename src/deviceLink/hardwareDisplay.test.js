import { describe, expect, it } from "vitest";
import {
  DEFAULT_HARDWARE_DISPLAY,
  describeHardwareDisplayStatus,
  hardwareDisplayChoices,
  normalizeHardwareDisplay,
} from "./hardwareDisplay.js";

const HELLO = {
  deviceId: "94:A9:90:F3:F7:78",
  model: "waveshare-esp32-s3-touch-lcd-5",
  firmware: "0.6.0",
  resolution: [800, 480],
};
const running = (status) => ({ running: true, displayId: null, status });

describe("Hardware Display setting", () => {
  it("is off with no display until set, and forgets a model without a display", () => {
    expect(normalizeHardwareDisplay(undefined)).toEqual(DEFAULT_HARDWARE_DISPLAY);
    expect(normalizeHardwareDisplay({ enabled: "yes", displayId: " ", displayModel: "m" })).toEqual(
      { enabled: false, displayId: null, displayModel: null }
    );
    expect(
      normalizeHardwareDisplay({ enabled: true, displayId: "94:A9", displayModel: "m" })
    ).toEqual({ enabled: true, displayId: "94:A9", displayModel: "m" });
  });

  it("offers each display plugged in, and the remembered one when it is not", () => {
    const setting = {
      enabled: true,
      displayId: HELLO.deviceId,
      displayModel: HELLO.model,
    };
    expect(
      hardwareDisplayChoices(setting, [
        { id: HELLO.deviceId, port: "/dev/cu.usbmodem1" },
        { id: "12:34:56:78:9A:BC", port: "/dev/cu.usbmodem2" },
        { id: null, port: "/dev/cu.usbmodem3" },
      ])
    ).toEqual([
      { id: HELLO.deviceId, label: 'Waveshare ESP32-S3 5" · F7:78', present: true },
      { id: "12:34:56:78:9A:BC", label: "ESP32-S3 Board · 9A:BC", present: true },
    ]);
    expect(hardwareDisplayChoices(setting, [])).toEqual([
      {
        id: HELLO.deviceId,
        label: 'Waveshare ESP32-S3 5" · F7:78 (Not Connected)',
        present: false,
      },
    ]);
  });
});

describe("Hardware Display status", () => {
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
    expect(searching("several")).toBe("chooseDisplay");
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

  it("describes the connected display and which side an incompatible one must update", () => {
    expect(
      describeHardwareDisplayStatus(true, running({ state: "connected", hello: HELLO }))
    ).toEqual({
      id: "connected",
      label: "Connected",
      detail: "Firmware 0.6.0 · 800×480",
      display: {
        id: HELLO.deviceId,
        model: HELLO.model,
        firmware: "0.6.0",
        resolution: [800, 480],
      },
    });
    const incompatible = (update) =>
      describeHardwareDisplayStatus(true, running({ state: "incompatible", hello: HELLO, update }))
        .label;
    expect(incompatible("device")).toBe("Update Display Firmware");
    expect(incompatible("host")).toBe("Update PLVS");
  });
});
