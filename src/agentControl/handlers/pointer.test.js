/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import { createRevisionClock } from "../bridge/revisionClock.js";
import { pointerHandlers } from "./pointer.js";

function context(params, pointerControl) {
  const state = { pointerControl };
  return /** @type {any} */ ({
    requestId: "request-1",
    request: { method: "pointer.move", params },
    clock: createRevisionClock({ onWake: () => {} }),
    snap: state,
    live: () => state,
  });
}

/** @returns {any} */
function control(overrides = {}) {
  return {
    available: true,
    windowVisible: true,
    scale: () => 1.5,
    move: vi.fn(async () => {}),
    ...overrides,
  };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("pointer move", () => {
  it("aims at the intersection of the viewport and nested scrolling areas", async () => {
    document.body.innerHTML = `<div style="overflow-x:auto"><section style="overflow-y:auto">
      <button data-ui-target="dock-panel:stats"></button></section></div>`;
    const strip = document.querySelector("div");
    const list = document.querySelector("section");
    const button = document.querySelector("button");
    Object.defineProperties(strip, { clientWidth: { value: 110 }, scrollWidth: { value: 500 } });
    Object.defineProperties(list, { clientHeight: { value: 90 }, scrollHeight: { value: 300 } });
    strip.getBoundingClientRect = () => new DOMRect(10, 0, 110, 100);
    list.getBoundingClientRect = () => new DOMRect(90, -10, 100, 90);
    button.getBoundingClientRect = () => new DOMRect(100, -100, 100, 120);
    const pointerControl = control();
    const move = () =>
      pointerHandlers["pointer.move"].run(
        context({ target: "dock-panel:stats", expectedRevision: 0 }, pointerControl)
      );
    expect((await move()).result).toMatchObject({
      rect: { x: 100, y: 0, width: 20, height: 20 },
      point: { x: 110, y: 10 },
    });
    expect(pointerControl.move).toHaveBeenCalledWith(expect.objectContaining({ x: 110, y: 10 }));
    button.getBoundingClientRect = () => new DOMRect(120, 0, 100, 20);
    await expect(move()).rejects.toMatchObject({ reason: "uiTargetNotVisible" });
    expect(pointerControl.move).toHaveBeenCalledOnce();
  });
  it("moves to the centre of a declared target and presses nothing", async () => {
    document.body.innerHTML = `<button data-ui-target="toolbar:presets"></button>`;
    document.querySelector("button").getBoundingClientRect = () => new DOMRect(700, 10, 28, 28);
    const pointerControl = control();

    const response = await pointerHandlers["pointer.move"].run(
      context({ target: "toolbar:presets", durationMs: 400, expectedRevision: 0 }, pointerControl)
    );

    expect(pointerControl.move).toHaveBeenCalledWith({
      x: 714,
      y: 24,
      durationMs: 400,
      webviewScale: 1.5,
      windowLabel: "main",
    });
    expect(response.result).toMatchObject({ target: "toolbar:presets", point: { x: 714, y: 24 } });
  });

  it("moves into a Dock toolbar WebView by the position that window reported", async () => {
    const pointerControl = control({
      accessoryTargets: () => [
        {
          id: "dock-toolbar:presets",
          rect: { x: 1800, y: 4, width: 28, height: 28 },
          surface: "dock-header",
        },
      ],
    });

    const response = await pointerHandlers["pointer.move"].run(
      context({ target: "dock-toolbar:presets", expectedRevision: 0 }, pointerControl)
    );

    expect(pointerControl.move).toHaveBeenCalledWith({
      x: 1814,
      y: 18,
      durationMs: 600,
      webviewScale: 1.5,
      windowLabel: "dock-header",
    });
    expect(response.result.surface).toBe("dock-header");
  });

  it("reveals an auto-hidden toolbar before moving onto its button", async () => {
    const pointerControl = control({
      revealToolbar: vi.fn(() => {
        document.body.innerHTML = `<button data-ui-target="toolbar:views"></button>`;
        document.querySelector("button").getBoundingClientRect = () => new DOMRect(650, 8, 28, 28);
      }),
    });

    const response = await pointerHandlers["pointer.move"].run(
      context({ target: "toolbar:views", expectedRevision: 0 }, pointerControl)
    );

    expect(pointerControl.revealToolbar).toHaveBeenCalledOnce();
    expect(response.result.point).toEqual({ x: 664, y: 22 });
  });

  it("uses the default duration and refuses undeclared or hidden targets", async () => {
    document.body.innerHTML = `<button data-ui-target="toolbar:clear"></button>`;
    document.querySelector("button").getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    const pointerControl = control();

    await expect(
      pointerHandlers["pointer.move"].run(
        context({ target: "toolbar:missing", expectedRevision: 0 }, pointerControl)
      )
    ).rejects.toMatchObject({ reason: "uiTargetNotFound" });
    await expect(
      pointerHandlers["pointer.move"].run(
        context({ target: "toolbar:clear", expectedRevision: 0 }, pointerControl)
      )
    ).rejects.toMatchObject({ reason: "uiTargetNotVisible" });
    expect(pointerControl.move).not.toHaveBeenCalled();
  });

  it("is unavailable where the platform cannot move the pointer", async () => {
    await expect(
      pointerHandlers["pointer.move"].run(
        context({ target: "toolbar:presets", expectedRevision: 0 }, control({ available: false }))
      )
    ).rejects.toMatchObject({ reason: "controlUnavailable" });
  });
});
