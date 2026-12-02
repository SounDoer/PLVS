/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it } from "vitest";
import { settingsStore } from "../persistence/index.js";
import {
  readHardwareDisplay,
  rememberConnectedDisplay,
  updateHardwareDisplay,
} from "./hardwareDisplayStore.js";

describe("Hardware Display store", () => {
  beforeEach(() => {
    settingsStore.reset();
  });

  it("remembers the only display present once it connects, and no other after", () => {
    updateHardwareDisplay({ enabled: true });
    rememberConnectedDisplay({ deviceId: "94:A9", model: "waveshare-esp32-s3-touch-lcd-5" });
    expect(readHardwareDisplay()).toMatchObject({
      enabled: true,
      displayId: "94:A9",
      displayModel: "waveshare-esp32-s3-touch-lcd-5",
    });
    rememberConnectedDisplay({ deviceId: "12:34", model: "other" });
    expect(readHardwareDisplay().displayId).toBe("94:A9");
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
