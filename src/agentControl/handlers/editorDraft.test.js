import { describe, expect, it, vi, afterEach } from "vitest";
import { settleEditorDraftObservation } from "./editorDraft.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("Editor Draft settlement", () => {
  it("allows the shared React settlement budget on a slower desktop renderer", async () => {
    const surfaceId = "ui-theme-editor";
    vi.useFakeTimers();
    const startedAt = Date.now();
    const editorDraft = {
      inspect: () => ({ dirty: true, stale: false }),
    };
    const uiNavigation = {
      inspectUi: () => ({
        surfaces: [
          {
            surfaceId,
            dirty: Date.now() - startedAt >= 600,
            stale: false,
          },
        ],
      }),
    };

    const task = settleEditorDraftObservation({
      editorDraft,
      uiNavigation,
      kind: "theme",
      surfaceId,
    });
    await vi.advanceTimersByTimeAsync(610);
    await expect(task).resolves.toMatchObject({
      snapshot: { dirty: true },
      ui: { surfaces: [{ dirty: true }] },
    });
  });
});
