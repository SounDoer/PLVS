/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it } from "vitest";
import { settingsStore } from "../persistence/index.js";
import {
  readHardwareDisplay,
  rememberDisplayModel,
  updateHardwareDisplay,
} from "./hardwareDisplayStore.js";

describe("Hardware Display store", () => {
  beforeEach(() => {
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

  it("binds an automatic handshake only while enabled with no chosen display", () => {
    const board = { deviceId: "94:A9", model: "waveshare-esp32-s3-touch-lcd-5" };
    expect(rememberDisplayModel(board, true)).toBe(false);
    updateHardwareDisplay({ enabled: true, workbenchId: "another-workbench" });
    expect(rememberDisplayModel(board, true)).toBe(false);
    updateHardwareDisplay({ workbenchId: null });
    expect(rememberDisplayModel(board, true)).toBe(true);
    expect(readHardwareDisplay()).toMatchObject({
      displayId: board.deviceId,
      displayModel: board.model,
    });
    expect(rememberDisplayModel({ deviceId: "12:34", model: "other" }, true)).toBe(false);
    expect(readHardwareDisplay().displayId).toBe(board.deviceId);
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
