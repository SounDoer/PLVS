/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import {
  hideAppWindow,
  showAppWindow,
  toggleAppWindow,
  trayClickRaises,
} from "./windowVisibility.js";

function fakeWindow(visible) {
  return {
    isVisible: vi.fn(async () => visible),
    hide: vi.fn(async () => {}),
    show: vi.fn(async () => {}),
    setSkipTaskbar: vi.fn(async () => {}),
    setFocus: vi.fn(async () => {}),
    unminimize: vi.fn(async () => {}),
  };
}

describe("window visibility", () => {
  it.each([
    ["raises a covered window", { visible: true, docked: false, covered: true }, true],
    ["hides a window nothing covers", { visible: true, docked: false, covered: false }, false],
    ["shows a hidden window", { visible: false, docked: false, covered: true }, false],
    ["suspends a Dock strip", { visible: true, docked: true, covered: true }, false],
  ])("a tray click %s", async (_name, { visible, docked, covered }, raises) => {
    const window = fakeWindow(visible);

    expect(await trayClickRaises({ docked, window, isCovered: async () => covered })).toBe(raises);
  });

  it("still toggles from the tray when the cover check fails", async () => {
    const isCovered = vi.fn(async () => {
      throw new Error("Window list unavailable");
    });
    vi.spyOn(console, "warn").mockImplementationOnce(() => {});

    expect(await trayClickRaises({ docked: false, window: fakeWindow(true), isCovered })).toBe(
      false
    );
  });

  it("suspends the complete Dock instead of hiding only main", async () => {
    const window = fakeWindow(true);
    const suspendDock = vi.fn(async () => {});

    await hideAppWindow({ docked: true, window, suspendDock });

    expect(suspendDock).toHaveBeenCalledOnce();
    expect(window.hide).not.toHaveBeenCalled();
  });

  it("resumes the complete Dock from tray without normal-window mutations", async () => {
    const window = fakeWindow(false);
    const resumeDock = vi.fn(async () => {});

    await toggleAppWindow({ docked: true, window, resumeDock, suspendDock: vi.fn() });

    expect(resumeDock).toHaveBeenCalledOnce();
    expect(window.show).not.toHaveBeenCalled();
    expect(window.setSkipTaskbar).not.toHaveBeenCalled();
  });

  it("raises an already visible workbench instead of leaving it behind other windows", async () => {
    const window = fakeWindow(true);

    await showAppWindow({ docked: false, window, resumeDock: vi.fn() });

    expect(window.unminimize).toHaveBeenCalledOnce();
    expect(window.setFocus).toHaveBeenCalledOnce();
    expect(window.hide).not.toHaveBeenCalled();
  });

  it("leaves a visible Dock strip in place when asked to show it", async () => {
    const window = fakeWindow(true);
    const resumeDock = vi.fn(async () => {});

    await showAppWindow({ docked: true, window, resumeDock });

    expect(resumeDock).not.toHaveBeenCalled();
    expect(window.setFocus).not.toHaveBeenCalled();
  });

  it("shows a hidden workbench from the tray", async () => {
    const window = fakeWindow(false);

    await showAppWindow({ docked: false, window, resumeDock: vi.fn() });

    expect(window.show).toHaveBeenCalledOnce();
    expect(window.setSkipTaskbar).toHaveBeenCalledWith(false);
    expect(window.setFocus).toHaveBeenCalledOnce();
  });

  it("restores taskbar presence when retrying an already visible window", async () => {
    const window = fakeWindow(true);
    window.setSkipTaskbar.mockRejectedValueOnce(new Error("Taskbar unavailable"));
    const options = { docked: false, window, resumeDock: vi.fn() };

    await expect(showAppWindow(options)).rejects.toThrow("Taskbar unavailable");
    await showAppWindow(options);

    expect(window.setSkipTaskbar.mock.calls).toEqual([[false], [false]]);
    expect(window.setFocus).toHaveBeenCalledOnce();
  });

  it("keeps a hidden window hidden if the tray cannot restore taskbar presence", async () => {
    const window = fakeWindow(false);
    window.setSkipTaskbar.mockRejectedValueOnce(new Error("Taskbar unavailable"));
    const options = { docked: false, window, suspendDock: vi.fn(), resumeDock: vi.fn() };

    await expect(toggleAppWindow(options)).rejects.toThrow("Taskbar unavailable");
    expect(window.show).not.toHaveBeenCalled();
    await toggleAppWindow(options);

    expect(window.show).toHaveBeenCalledOnce();
    expect(window.hide).not.toHaveBeenCalled();
  });
});
