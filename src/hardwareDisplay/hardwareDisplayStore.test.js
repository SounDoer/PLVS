/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as persistence from "../persistence/index.js";
import {
  mainWorkspaceId,
  readHardwareDisplay,
  rememberDisplayModel,
  rememberDisplayTrial,
  startHardwareDisplayTrial,
  updateHardwareDisplay,
} from "./hardwareDisplayStore.js";

import { adoptHardwareDisplayTrial, startHardwareDisplay } from "../ipc/hardwareDisplay.js";

vi.mock("../ipc/hardwareDisplay.js", () => ({
  adoptHardwareDisplayTrial: vi.fn(),
  startHardwareDisplay: vi.fn(),
}));

describe("Hardware Display store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistence.settingsStore.reset();
  });

  it("remembers the model only after the selected display connects", () => {
    updateHardwareDisplay({ enabled: true });
    rememberDisplayModel({ deviceId: "94:A9", model: "guition-jc1060p470c-i-w-y-lcd2" });
    expect(readHardwareDisplay().displayId).toBeNull();
    updateHardwareDisplay({ displayId: "94:A9" });
    rememberDisplayModel({ deviceId: "94:A9", model: "guition-jc1060p470c-i-w-y-lcd2" });
    expect(readHardwareDisplay()).toMatchObject({
      enabled: true,
      displayId: "94:A9",
      displayModel: "guition-jc1060p470c-i-w-y-lcd2",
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
    expect(adoptHardwareDisplayTrial).not.toHaveBeenCalled();
    vi.mocked(adoptHardwareDisplayTrial).mockResolvedValue(true);
    expect(await rememberDisplayTrial("new", 72)).toBe(true);
    expect(adoptHardwareDisplayTrial).toHaveBeenCalledExactlyOnceWith("new", 72);
  });

  it("lets native verification arbitrate after an unrelated flush conflict", async () => {
    const flush = vi
      .spyOn(persistence, "flushPersistence")
      .mockRejectedValue(new Error("Unrelated Library conflict"));
    try {
      updateHardwareDisplay({ enabled: true }, "new");
      await startHardwareDisplayTrial("new");
      expect(startHardwareDisplay).toHaveBeenCalledExactlyOnceWith(null, "new");
      vi.mocked(adoptHardwareDisplayTrial).mockResolvedValue(false);
      expect(await rememberDisplayTrial("new", 73)).toBe(false);
      expect(adoptHardwareDisplayTrial).toHaveBeenCalledExactlyOnceWith("new", 73);
      expect(readHardwareDisplay().displayId).toBeNull();
    } finally {
      flush.mockRestore();
    }
  });

  it("invalidates a pending Hello when the device or driving Workbench changes", async () => {
    updateHardwareDisplay({ enabled: true }, "first");
    updateHardwareDisplay({ displayId: "manual" });
    expect(await rememberDisplayTrial("first", 71)).toBe(false);
    updateHardwareDisplay({ enabled: false, displayId: null });
    updateHardwareDisplay({ enabled: true }, "second");
    updateHardwareDisplay({ workbenchId: "elsewhere" });
    expect(await rememberDisplayTrial("second", 72)).toBe(false);
    expect(adoptHardwareDisplayTrial).not.toHaveBeenCalled();
  });

  it("forgets the model when another display is chosen, and tells subscribers", () => {
    updateHardwareDisplay({ enabled: true, displayId: "94:A9", displayModel: "m" });
    let heard = 0;
    const stop = persistence.settingsStore.subscribe(() => {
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

it("uses Main for the first connection from a secondary Workbench and rejects its stale Hello", () => {
  window.__PLVS_INITIAL_STATE__ = { workspaceId: "secondary", isCoordinator: false };
  try {
    persistence.settingsStore.reset();
    const main = mainWorkspaceId([
      { workspaceId: "secondary", trayState: { isCoordinator: false } },
      { workspaceId: "main", trayState: { isCoordinator: true } },
    ]);
    expect(main).toBe("main");
    updateHardwareDisplay({ enabled: true, displayId: "board", workbenchId: main });
    expect(rememberDisplayModel({ deviceId: "board", model: "old" })).toBe(false);
    expect(readHardwareDisplay()).toMatchObject({ workbenchId: "main", displayModel: null });
  } finally {
    delete window.__PLVS_INITIAL_STATE__;
    persistence.settingsStore.reset();
  }
});
