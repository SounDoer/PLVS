/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestDockScroll } from "../ipc/dockScroll.js";
import { dockScrollTargets, scrollDockTarget } from "./dockScroll.js";
import { uiHandlers } from "./handlers/ui.js";

vi.mock("../ipc/dockScroll.js", () => ({ requestDockScroll: vi.fn() }));

const geometry = {
  dockHeader: { visible: true },
  dockEditor: { visible: false },
  dockSettings: { visible: true, windowLabel: "dock-authoring" },
  dockUpdate: { visible: true },
  dockImport: { visible: true },
};
const live = () => ({
  visual: { getRuntime: () => ({ windowForm: "dock", accessoryGeometry: geometry }) },
});
const params = { target: "scroll:theme-editor", by: 30 };
describe("Dock scroll routing", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  it("discovers only visible windows and preserves the authoring window label", async () => {
    vi.mocked(requestDockScroll).mockResolvedValue([{ id: "scroll:example" }]);
    expect((await dockScrollTargets(live)).map((item) => item.surface)).toEqual([
      "dock-authoring",
      "dock-header",
      "dock-update",
      "dock-import",
    ]);
    expect(await dockScrollTargets(() => ({}))).toEqual([]);
  });
  it("probes by name then mutates only the owner after checking tokens", async () => {
    const check = vi.fn();
    vi.mocked(requestDockScroll).mockImplementation(async (surface, method) => {
      if (method === "ui.locate") return surface === "dock-authoring" ? { visible: false } : null;
      expect(check).toHaveBeenCalledOnce();
      return { changed: true };
    });
    expect(await scrollDockTarget(live, "ui.scroll", params, check)).toMatchObject({
      changed: true,
      surface: "dock-authoring",
    });
    expect(
      vi.mocked(requestDockScroll).mock.calls.filter(([, method]) => method === "ui.scroll")
    ).toEqual([["dock-authoring", "ui.scroll", params, expect.any(Function)]]);
  });
  it("honors a live miss even when the pointer cache still lists the target", async () => {
    vi.mocked(requestDockScroll).mockResolvedValue(null);
    const ctx = /** @type {any} */ ({
      request: { params },
      clock: { current: () => 1 },
      live: () => ({
        ...live(),
        pointerControl: {
          accessoryTargets: () => [{ id: params.target, surface: "dock-header" }],
        },
      }),
    });
    await expect(uiHandlers["ui.locate"].run(ctx)).rejects.toMatchObject({
      reason: "uiTargetNotFound",
    });
    expect(requestDockScroll).toHaveBeenCalledWith("dock-header", "ui.locate", {
      target: params.target,
    });
  });
  it("does not move after ambiguous, stale or incomplete probes", async () => {
    const go = () =>
      scrollDockTarget(live, "ui.reveal", params, () => {
        throw new Error("stale");
      });
    vi.mocked(requestDockScroll).mockResolvedValue({ visible: true });
    await expect(go()).rejects.toMatchObject({ reason: "uiConflict" });
    vi.mocked(requestDockScroll)
      .mockResolvedValue(null)
      .mockRejectedValueOnce(new Error("timeout"));
    await expect(go()).rejects.toMatchObject({ reason: "uiNotSettled" });
    vi.mocked(requestDockScroll).mockResolvedValueOnce({ visible: false });
    await expect(go()).rejects.toThrow("stale");
    expect(
      vi.mocked(requestDockScroll).mock.calls.every(([, method]) => method === "ui.locate")
    ).toBe(true);
  });
});
