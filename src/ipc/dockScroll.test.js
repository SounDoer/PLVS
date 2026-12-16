import { describe, expect, it, vi } from "vitest";
import { emitTo, listen } from "@tauri-apps/api/event";
import { scrollDockTarget } from "../agentControl/dockScroll.js";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emitTo: vi.fn() }));

describe("Dock scroll dispatch", () => {
  it.each(["revisionConflict", "uiGenerationConflict", "surfaceUnavailable"])(
    "rejects %s during listener registration without sending a mutation",
    async (reason) => {
      vi.resetAllMocks();
      const dockHeader = { visible: true };
      const live = () => ({
        visual: { getRuntime: () => ({ windowForm: "dock", accessoryGeometry: { dockHeader } }) },
      });
      let stale = false;
      const check = () => {
        if (stale) throw Object.assign(new Error(reason), { reason });
      };
      const stop = vi.fn();
      vi.mocked(listen)
        .mockImplementationOnce(async (_, reply) => {
          vi.mocked(emitTo).mockImplementationOnce(async (_, __, payload) => {
            reply({
              event: "reply",
              id: 1,
              payload: Object.assign({}, payload, { result: { visible: true } }),
            });
          });
          return stop;
        })
        .mockImplementationOnce(async () => {
          if (reason === "surfaceUnavailable") dockHeader.visible = false;
          else stale = true;
          return stop;
        });
      await expect(
        scrollDockTarget(live, "ui.reveal", { target: "scroll:header" }, check)
      ).rejects.toMatchObject({ reason });
      expect(emitTo).toHaveBeenCalledOnce();
      expect(stop).toHaveBeenCalledTimes(2);
    }
  );
});
