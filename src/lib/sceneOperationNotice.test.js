import { describe, expect, it, vi } from "vitest";
import { errorDetails } from "./errorDetails.js";
import { reportSceneOperationError } from "./sceneOperationNotice.js";
import {
  SCENE_OPERATIONS,
  SceneOperationBlockedError,
  SceneOperationUnavailableError,
} from "./sceneOperations.js";

describe("errorDetails", () => {
  it("joins a prefix with the error message", () => {
    expect(errorDetails("Dock failed", new Error("no monitor"))).toBe("Dock failed: no monitor");
    expect(errorDetails("Dock failed", "plain")).toBe("Dock failed: plain");
  });
});

describe("reportSceneOperationError", () => {
  it("keeps the editor instruction in the details", () => {
    const raiseNotice = vi.fn();
    const refusal = new SceneOperationBlockedError(SCENE_OPERATIONS.presetApply, ["theme"]);

    reportSceneOperationError(
      raiseNotice,
      refusal,
      "Preset Apply Failed",
      "Some settings may already be in effect. Check the panel layout, window position and Dock mode before applying the preset again."
    );

    expect(raiseNotice).toHaveBeenCalledWith("error", "Editor Open", refusal.message);
  });

  it.each([
    [
      "fileMode",
      "Dock Unavailable in File Mode",
      "This preset uses Dock. Switch to Live mode, then apply it again.",
    ],
    [
      "alreadyApplying",
      "Preset Apply in Progress",
      "Wait for the current preset to finish, then try again.",
    ],
  ])("retains the reason and partial-apply details for %s", (reason, title, nextStep) => {
    const raiseNotice = vi.fn();
    const error = Object.assign(
      new SceneOperationUnavailableError(SCENE_OPERATIONS.presetApply, reason),
      { stage: "scene" }
    );
    reportSceneOperationError(
      raiseNotice,
      error,
      "Preset Apply Failed",
      "Some settings may already be in effect. Check the panel layout, window position and Dock mode before applying the preset again.",
      "preset"
    );
    expect(raiseNotice).toHaveBeenCalledWith(
      "error",
      title,
      "The panel layouts were preserved. Window placement or Dock mode may already have changed. " +
        nextStep
    );
  });

  it("shows the fallback line with detail for a genuine failure", () => {
    const raiseNotice = vi.fn();

    reportSceneOperationError(
      raiseNotice,
      new Error("ipc"),
      "Preset Apply Failed",
      "Some settings may already be in effect. Check the panel layout, window position and Dock mode before applying the preset again."
    );

    expect(raiseNotice).toHaveBeenCalledWith(
      "error",
      "Preset Apply Failed",
      "Some settings may already be in effect. Check the panel layout, window position and Dock mode before applying the preset again.\nError: ipc"
    );
  });
});
