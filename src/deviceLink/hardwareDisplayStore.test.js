/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { settingsStore } from "../persistence/index.js";
import {
  readHardwareDisplay,
  rememberDisplayModel,
  rememberDisplayTrial,
  updateHardwareDisplay,
} from "./hardwareDisplayStore.js";

import { adoptDeviceLinkTrial } from "../ipc/deviceLink.js";

vi.mock("../ipc/deviceLink.js", () => ({
  adoptDeviceLinkTrial: vi.fn(),
  startDeviceLink: vi.fn(),
}));

describe("Hardware Display store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settingsStore.reset();
  });

  it("remembers the model only after the selected display connects", () => {
    updateHardwareDisplay({ enabled: true });
    rememberDisplayModel({ deviceId: "94:A9", model: "waveshare-esp32-s3-touch-lcd-5" });
    expect(readHardwareDisplay().displayId).toBeNull();
    updateHardwareDisplay({ displayId: "94:A9" });
    rememberDisplayModel({ deviceId: "94:A9", model: "waveshare-esp32-s3-touch-lcd-5" });
    expect(readHardwareDisplay()).toMatchObject({
      enabled: true,
      displayId: "94:A9",
      displayModel: "waveshare-esp32-s3-touch-lcd-5",
    });
    rememberDisplayModel({ deviceId: "12:34", model: "other" });
    expect(readHardwareDisplay().displayId).toBe("94:A9");
  });

  it("rejects a queued Hello after off/on or a different explicit enable", async () => {
    updateHardwareDisplay({ enabled: true }, "old");
    expect(readHardwareDisplay().trialId).toBe("old");
    updateHardwareDisplay({ enabled: false });
    updateHardwareDisplay({ enabled: true });
    expect(readHardwareDisplay().trialId).toBeUndefined();
    expect(await rememberDisplayTrial("old", 71)).toBe(false);
    updateHardwareDisplay({ enabled: false });
    updateHardwareDisplay({ enabled: true }, "new");
    expect(await rememberDisplayTrial("old", 71)).toBe(false);
    expect(adoptDeviceLinkTrial).not.toHaveBeenCalled();
    vi.mocked(adoptDeviceLinkTrial).mockResolvedValue(true);
    expect(await rememberDisplayTrial("new", 72)).toBe(true);
    expect(adoptDeviceLinkTrial).toHaveBeenCalledExactlyOnceWith("new", 72);
  });

  it("invalidates a pending Hello when the device or driving Workbench changes", async () => {
    updateHardwareDisplay({ enabled: true }, "first");
    updateHardwareDisplay({ displayId: "manual" });
    expect(await rememberDisplayTrial("first", 71)).toBe(false);
    updateHardwareDisplay({ enabled: false, displayId: null });
    updateHardwareDisplay({ enabled: true }, "second");
    updateHardwareDisplay({ workbenchId: "elsewhere" });
    expect(await rememberDisplayTrial("second", 72)).toBe(false);
    expect(adoptDeviceLinkTrial).not.toHaveBeenCalled();
  });

  it("forgets the model when another display is chosen, and tells subscribers", () => {
    updateHardwareDisplay({ enabled: true, displayId: "94:A9", displayModel: "m" });
    let heard = 0;
    const stop = settingsStore.subscribe(() => {
      heard += 1;
    });
    updateHardwareDisplay({ displayId: "12:34" });
    stop();
    expect(readHardwareDisplay()).toMatchObject({
      enabled: true,
      displayId: "12:34",
      displayModel: null,
    });
    expect(heard).toBeGreaterThan(0);
  });
});
