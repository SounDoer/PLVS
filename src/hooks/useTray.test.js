/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { act, useState } from "react";

const { invoke, listen, emitTo } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  emitTo: vi.fn(),
}));
const coordination = vi.hoisted(() => ({
  issue: vi.fn(),
  quitAll: vi.fn(),
}));
const { nativeHandle } = vi.hoisted(() => ({
  nativeHandle: (options) =>
    Object.assign(options, {
      setText: vi.fn(async (text) => {
        options.text = text;
      }),
      setEnabled: vi.fn(async (enabled) => {
        options.enabled = enabled;
      }),
      setChecked: vi.fn(async (checked) => {
        options.checked = checked;
      }),
      close: vi.fn(),
      insert: vi.fn(async (item, position) => {
        options.items.splice(position, 0, item);
      }),
      remove: vi.fn(async (item) => {
        options.items.splice(options.items.indexOf(item), 1);
      }),
    }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen, emitTo }));
vi.mock("../runtime/coordination.js", () => ({
  issueInstanceCommand: (...args) => coordination.issue(...args),
  quitAllInstances: (...args) => coordination.quitAll(...args),
}));

vi.mock("@tauri-apps/api/tray", () => ({
  TrayIcon: {
    getById: vi.fn().mockResolvedValue(null),
    removeById: vi.fn().mockResolvedValue(undefined),
    new: vi.fn().mockResolvedValue({ setMenu: vi.fn(), close: vi.fn() }),
  },
}));
vi.mock("@tauri-apps/api/menu", () => ({
  Menu: { new: vi.fn(async (options) => nativeHandle(options)) },
  Submenu: {
    new: vi.fn(async (options) => nativeHandle(options)),
  },
  MenuItem: { new: vi.fn(async (options) => nativeHandle(options)) },
  CheckMenuItem: {
    new: vi.fn(async (options) => nativeHandle(options)),
  },
  PredefinedMenuItem: { new: vi.fn(async (options) => nativeHandle(options)) },
}));
vi.mock("@tauri-apps/api/window", () => ({
  Window: { getByLabel: vi.fn().mockResolvedValue(null) },
  getCurrentWindow: () => ({ isVisible: vi.fn().mockResolvedValue(true) }),
}));
vi.mock("@tauri-apps/api/image", () => ({
  Image: { fromPath: vi.fn().mockResolvedValue({ __type: "MockImage" }) },
}));
vi.mock("@tauri-apps/api/path", () => ({
  resolveResource: vi.fn().mockResolvedValue("/fake/tray.png"),
}));
vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));
vi.mock("../lib/platform.js", () => ({
  isMacOS: vi.fn(() => false),
  isWindows: vi.fn(() => false),
}));
vi.mock("./useTaskbarColorScheme.js", () => ({ useTaskbarColorScheme: vi.fn(() => null) }));
// Intentionally NOT mocked: formatAudioDeviceLabel returns an object
// ({ primary, secondary, full }), and the real function must run so a test
// catches any attempt to use that object as a menu item's text.

import { closeTrayIcon, PLVS_TRAY_ID } from "../lib/trayIconLifecycle.js";
import { useTray } from "./useTray.js";
import {
  readHardwareDisplay,
  updateHardwareDisplay,
} from "../hardwareDisplay/hardwareDisplayStore.js";
import { TrayIcon } from "@tauri-apps/api/tray";
import { Image } from "@tauri-apps/api/image";
import { Menu, MenuItem, CheckMenuItem, Submenu } from "@tauri-apps/api/menu";
import { resolveResource } from "@tauri-apps/api/path";
import { isMacOS, isWindows } from "../lib/platform.js";
import { setCoordinatorRole } from "../lib/runtimeRole.js";
import { useTaskbarColorScheme } from "./useTaskbarColorScheme.js";

import { standIn } from "../testing/standIn.js";
const defaultProps = {
  running: false,
  windowVisible: true,
  onStartClick: vi.fn(),
  onToggleWindow: vi.fn(),
  onTrayClick: vi.fn(),
  onQuit: vi.fn(),
  colorScheme: "dark",
  updateBusy: false,
  audioOutputs: [],
  audioInputs: [],
  captureApplications: [],
  safeAudioDeviceId: "default",
  defaultOutputLabel: "",
  onSelectSource: vi.fn(),
  presets: { list: [], activeId: null, dirty: false, apply: vi.fn() },
};

// Collects the options object passed to every top-level MenuItem.new call.
const menuItemOptions = () => vi.mocked(MenuItem.new).mock.calls.map(([o]) => o);
const checkItemOptions = () => vi.mocked(CheckMenuItem.new).mock.calls.map(([o]) => o);
const submenuOptions = () => vi.mocked(Submenu.new).mock.calls.map(([o]) => o);
const findText = (options, text) => options.find((o) => o.text === text);
const createdHandleForText = (factory, text) => {
  const index = factory.mock.calls.findIndex(([options]) => options.text === text);
  return index < 0 ? null : factory.mock.results[index].value;
};

function deferred() {
  /** @type {(value?: any) => void} */
  let resolve;
  const promise = new Promise((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe("useTray", () => {
  beforeEach(() => {
    delete window.__PLVS_INITIAL_STATE__;
    vi.mocked(isWindows).mockReturnValue(false);
    setCoordinatorRole(undefined);
    vi.clearAllMocks();
    invoke.mockResolvedValue([]);
    listen.mockResolvedValue(vi.fn());
    emitTo.mockResolvedValue(undefined);
    coordination.issue.mockResolvedValue(undefined);
    coordination.quitAll.mockResolvedValue(undefined);
    vi.mocked(isMacOS).mockReturnValue(false);
    vi.mocked(useTaskbarColorScheme).mockReturnValue(null);
    vi.mocked(resolveResource).mockImplementation(async (name) => `/fake/${name}`);
    vi.mocked(TrayIcon.getById).mockResolvedValue(null);
    vi.mocked(TrayIcon.removeById).mockResolvedValue(undefined);
    vi.mocked(TrayIcon.new).mockResolvedValue(standIn({ setMenu: vi.fn(), close: vi.fn() }));
  });

  afterEach(() => vi.clearAllMocks());

  it("routes macOS application Quit through coordinated quit even in a peer workbench", async () => {
    vi.mocked(isMacOS).mockReturnValue(true);
    setCoordinatorRole(false);
    const unlisten = vi.fn();
    listen.mockResolvedValue(unlisten);
    const { rerender, unmount } = renderHook(
      ({ updateBusy }) => useTray({ ...defaultProps, updateBusy }),
      { initialProps: { updateBusy: true } }
    );
    const [event, quit] = listen.mock.calls[0];
    expect(event).toBe("app-quit-requested");
    await act(async () => quit());
    expect(coordination.quitAll).not.toHaveBeenCalled();

    rerender({ updateBusy: false });
    const pendingQuit = deferred();
    coordination.quitAll.mockReturnValueOnce(pendingQuit.promise);
    await act(async () => {
      void quit();
      await quit();
    });
    expect(coordination.quitAll).toHaveBeenCalledTimes(1);
    pendingQuit.resolve();
    await act(async () => unmount());
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it("creates TrayIcon with the loaded icon (dark theme)", async () => {
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    expect(resolveResource).toHaveBeenCalledWith("icons/tray-dark.png");
    expect(Image.fromPath).toHaveBeenCalledWith("/fake/icons/tray-dark.png");
    expect(TrayIcon.new).toHaveBeenCalledWith(
      expect.objectContaining({ id: PLVS_TRAY_ID, icon: { __type: "MockImage" } })
    );
  });

  it("does not create or remove the singleton Tray in a participant instance", async () => {
    window.__PLVS_INITIAL_STATE__ = { isCoordinator: false };
    renderHook(() => useTray(defaultProps));

    await act(async () => {});
    expect(TrayIcon.new).not.toHaveBeenCalled();
    expect(TrayIcon.removeById).not.toHaveBeenCalled();
  });

  it("creates the singleton Tray when a running participant becomes coordinator", async () => {
    window.__PLVS_INITIAL_STATE__ = { isCoordinator: false };
    const { unmount } = renderHook(() => useTray(defaultProps));
    await act(async () => {});
    expect(TrayIcon.new).not.toHaveBeenCalled();

    await act(async () => setCoordinatorRole(true));

    expect(TrayIcon.new).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("creates TrayIcon with the light theme icon", async () => {
    renderHook(() => useTray({ ...defaultProps, colorScheme: "light" }));
    await act(async () => {});
    expect(resolveResource).toHaveBeenCalledWith("icons/tray-light.png");
    expect(TrayIcon.new).toHaveBeenCalledWith(
      expect.objectContaining({ icon: { __type: "MockImage" } })
    );
  });

  it("chooses the icon from the Windows taskbar mode, not the PLVS theme", async () => {
    vi.mocked(useTaskbarColorScheme).mockReturnValue("light");
    renderHook(() => useTray({ ...defaultProps, colorScheme: "dark" }));
    await act(async () => {});
    expect(useTaskbarColorScheme).toHaveBeenLastCalledWith(true);
    expect(resolveResource).toHaveBeenCalledWith("icons/tray-light.png");
    expect(resolveResource).not.toHaveBeenCalledWith("icons/tray-dark.png");
  });

  it("does not follow the taskbar on macOS, where the icon is a template image", async () => {
    vi.mocked(isMacOS).mockReturnValue(true);
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    expect(useTaskbarColorScheme).toHaveBeenLastCalledWith(false);
    // 32px theme icons are enlarged and blurred on Retina menu bars.
    expect(resolveResource).toHaveBeenCalledWith("icons/tray.png");
    for (const config of ["tauri.conf.json", "tauri.preview.conf.json"]) {
      const { resources } = JSON.parse(readFileSync(`src-tauri/${config}`, "utf8")).bundle;
      expect(resources["icons/tray.png"]).toBe("icons/tray.png");
    }
  });

  // On macOS a plain setIcon drops the template flag, leaving a fixed white or black glyph that
  // disappears against a menu bar of the same shade.
  it("swaps the icon when the taskbar mode changes", async () => {
    const setIconTemplated = vi.fn();
    vi.mocked(TrayIcon.new).mockResolvedValue(
      standIn({
        setMenu: vi.fn(),
        setIconTemplated,
        close: vi.fn(),
      })
    );
    vi.mocked(useTaskbarColorScheme).mockReturnValue("dark");
    const { rerender } = renderHook(() => useTray(defaultProps));
    await act(async () => {});
    expect(setIconTemplated).not.toHaveBeenCalled();

    vi.mocked(useTaskbarColorScheme).mockReturnValue("light");
    await act(async () => rerender());

    expect(Image.fromPath).toHaveBeenLastCalledWith("/fake/icons/tray-light.png");
    expect(setIconTemplated).toHaveBeenCalledTimes(1);
  });

  it("applies a taskbar mode that arrives while the tray is being created", async () => {
    const setIconTemplated = vi.fn();
    const pending = deferred();
    vi.mocked(TrayIcon.new).mockReturnValue(pending.promise);
    const { rerender } = renderHook(() => useTray(defaultProps));
    await act(async () => {});
    expect(resolveResource).toHaveBeenCalledWith("icons/tray-dark.png");

    vi.mocked(useTaskbarColorScheme).mockReturnValue("light");
    await act(async () => rerender());
    await act(async () => pending.resolve({ setMenu: vi.fn(), setIconTemplated, close: vi.fn() }));

    expect(Image.fromPath).toHaveBeenLastCalledWith("/fake/icons/tray-light.png");
    expect(setIconTemplated).toHaveBeenCalledTimes(1);
  });

  it("lists Source-named workbenches and routes Start or Stop to the selected instance", async () => {
    invoke.mockImplementation((command) => {
      if (command === "runtime_list_instances") {
        return Promise.resolve([
          { instanceId: "one", displayName: "Spotify", captureStatus: "running" },
          { instanceId: "two", displayName: "VLC", captureStatus: "stopped" },
        ]);
      }
      return Promise.resolve(true);
    });
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    await act(async () => {});

    menuItemOptions()
      .filter((item) => item.text === "Start")
      .at(-1)
      .action("start");

    expect(invoke).toHaveBeenCalledWith("runtime_route_instance_transport", {
      instanceId: "two",
      action: "start",
    });
  });

  it("shows or quits an explicit Source-named workbench and can quit the whole app", async () => {
    invoke.mockImplementation((command) => {
      if (command === "runtime_list_instances") {
        return Promise.resolve([
          { instanceId: "one", displayName: "Spotify", captureStatus: "running" },
          { instanceId: "two", displayName: "VLC", captureStatus: "stopped" },
        ]);
      }
      return Promise.resolve(true);
    });
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    await act(async () => {});

    menuItemOptions()
      .find((item) => item.text === "Show")
      .action("show");
    menuItemOptions()
      .find((item) => item.text === "Quit Workbench")
      .action("quit");
    findText(menuItemOptions(), "Quit PLVS").action();

    expect(coordination.issue).toHaveBeenNthCalledWith(1, "one", "show", null);
    expect(coordination.issue).toHaveBeenNthCalledWith(2, "one", "quitInstance");
    expect(coordination.quitAll).toHaveBeenCalledTimes(1);
  });

  it("keeps a peer during confirmation and removes it only after exit", async () => {
    vi.useFakeTimers();
    try {
      window.__PLVS_INITIAL_STATE__ = { instanceId: "owner" };
      const owner = {
        instanceId: "owner",
        displayName: "Owner",
        captureStatus: "stopped",
        visible: true,
      };
      const peer = {
        instanceId: "peer",
        displayName: "Peer",
        captureStatus: "stopped",
        visible: true,
      };
      invoke.mockResolvedValue([owner, peer]);
      const { unmount } = renderHook(() => useTray(defaultProps));
      await act(async () => {});
      const trayAction = vi.mocked(TrayIcon.new).mock.calls[0][0].action;
      const stale = deferred();
      invoke.mockReturnValueOnce(stale.promise);
      trayAction(/** @type {Parameters<typeof trayAction>[0]} */ ({ type: "Enter" }));

      await act(async () => {
        findText(submenuOptions(), "Peer")
          .items.find((item) => item.text === "Quit Workbench")
          .action();
      });
      const rootTexts = () =>
        vi
          .mocked(Menu.new)
          .mock.calls.at(-1)[0]
          .items.map((item) => item.text)
          .filter(Boolean);
      expect(rootTexts()).toContain("Peer");
      expect(rootTexts()).toContain("Quit PLVS");

      await act(async () => {
        stale.resolve([owner, peer]);
      });
      expect(rootTexts()).toContain("Peer");
      // Acknowledgement means the confirmation opened. Cancel leaves the peer available.
      await act(async () => {
        trayAction(
          /** @type {Parameters<typeof trayAction>[0]} */ ({
            type: "Click",
            button: "Right",
            buttonState: "Down",
          })
        );
      });
      expect(rootTexts()).toContain("Peer");
      invoke.mockResolvedValue([owner]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(rootTexts()).not.toContain("Peer");
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a peer in the menu when quit is refused", async () => {
    window.__PLVS_INITIAL_STATE__ = { instanceId: "owner" };
    invoke.mockResolvedValue([
      { instanceId: "owner", displayName: "Owner", captureStatus: "stopped" },
      { instanceId: "peer", displayName: "Peer", captureStatus: "stopped" },
    ]);
    coordination.issue.mockRejectedValueOnce(new Error("An editor is open."));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      renderHook(() => useTray(defaultProps));
      await act(async () => {});
      await act(async () => {
        findText(submenuOptions(), "Peer")
          .items.find((item) => item.text === "Quit Workbench")
          .action();
      });
      const root = vi.mocked(Menu.new).mock.calls.at(-1)[0].items;
      expect(root.map((item) => item.text)).toContain("Peer");
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("refreshes external exits when the tray is entered without waiting for the heartbeat", async () => {
    window.__PLVS_INITIAL_STATE__ = { instanceId: "owner" };
    const owner = { instanceId: "owner", displayName: "Owner", captureStatus: "stopped" };
    invoke.mockResolvedValue([
      owner,
      { instanceId: "peer", displayName: "Peer", captureStatus: "stopped" },
    ]);
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    invoke.mockResolvedValue([owner]);
    const trayAction = vi.mocked(TrayIcon.new).mock.calls[0][0].action;
    await act(async () => {
      trayAction(/** @type {Parameters<typeof trayAction>[0]} */ ({ type: "Enter" }));
    });
    const root = vi.mocked(Menu.new).mock.calls.at(-1)[0].items;
    expect(root.map((item) => item.text)).not.toContain("Peer");
    expect(root.map((item) => item.text)).toContain("Quit");
  });

  it("creates TrayIcon with iconAsTemplate true", async () => {
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    expect(TrayIcon.new).toHaveBeenCalledWith(expect.objectContaining({ iconAsTemplate: true }));
  });

  it("removes any existing singleton tray before creating a new one", async () => {
    const existingClose = vi.fn();
    vi.mocked(TrayIcon.getById).mockResolvedValue(standIn({ close: existingClose }));
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    expect(TrayIcon.getById).toHaveBeenCalledWith(PLVS_TRAY_ID);
    expect(existingClose).toHaveBeenCalledTimes(1);
    expect(TrayIcon.removeById).toHaveBeenCalledWith(PLVS_TRAY_ID);
    expect(TrayIcon.new).toHaveBeenCalledWith(expect.objectContaining({ id: PLVS_TRAY_ID }));
  });

  it("reports a tray click only when a macOS left click is released", async () => {
    vi.mocked(isMacOS).mockReturnValue(true);
    const onTrayClick = vi.fn();
    const onToggleWindow = vi.fn();
    renderHook(() => useTray({ ...defaultProps, onTrayClick, onToggleWindow }));
    await act(async () => {});
    const trayOptions = vi.mocked(TrayIcon.new).mock.calls[0][0];

    expect(trayOptions.showMenuOnLeftClick).toBe(false);
    trayOptions.action(
      /** @type {Parameters<typeof trayOptions.action>[0]} */ ({
        type: "Click",
        button: "Left",
        buttonState: "Down",
      })
    );
    expect(onTrayClick).not.toHaveBeenCalled();

    trayOptions.action(
      /** @type {Parameters<typeof trayOptions.action>[0]} */ ({
        type: "Click",
        button: "Left",
        buttonState: "Up",
      })
    );
    expect(onTrayClick).toHaveBeenCalledOnce();
    // The menu's Show and Hide keep their own action.
    expect(onToggleWindow).not.toHaveBeenCalled();
  });

  it("reports a tray click only when a Windows left click is released", async () => {
    const onTrayClick = vi.fn();
    const onToggleWindow = vi.fn();
    renderHook(() => useTray({ ...defaultProps, onTrayClick, onToggleWindow }));
    await act(async () => {});
    const trayOptions = vi.mocked(TrayIcon.new).mock.calls[0][0];

    expect(trayOptions.showMenuOnLeftClick).toBe(false);
    trayOptions.action(
      /** @type {Parameters<typeof trayOptions.action>[0]} */ ({
        type: "Click",
        button: "Left",
        buttonState: "Down",
      })
    );
    expect(onTrayClick).not.toHaveBeenCalled();

    trayOptions.action(
      /** @type {Parameters<typeof trayOptions.action>[0]} */ ({
        type: "Click",
        button: "Left",
        buttonState: "Up",
      })
    );
    expect(onTrayClick).toHaveBeenCalledOnce();
    // The menu's Show and Hide keep their own action.
    expect(onToggleWindow).not.toHaveBeenCalled();
  });

  it("keeps the native Show/Hide action wired to the latest window callback", async () => {
    const firstToggleWindow = vi.fn();
    const secondToggleWindow = vi.fn();
    const { rerender } = renderHook(
      ({ onToggleWindow }) => useTray({ ...defaultProps, onToggleWindow }),
      { initialProps: { onToggleWindow: firstToggleWindow } }
    );
    await act(async () => {});
    const windowAction = findText(menuItemOptions(), "Hide").action;

    rerender({ onToggleWindow: secondToggleWindow });
    await act(async () => {});
    windowAction();

    expect(firstToggleWindow).not.toHaveBeenCalled();
    expect(secondToggleWindow).toHaveBeenCalledOnce();
  });

  it("includes Show/Hide in the Linux native menu without adding Pin items", async () => {
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    const texts = menuItemOptions().map((o) => o.text);
    expect(texts).toContain("Hide");
    expect(texts).not.toContain("Show");
    expect(texts).not.toContain("Pin Window");
    expect(texts).not.toContain("Unpin Window");
  });

  it("keeps Show/Hide current in the Linux native menu", async () => {
    const setMenu = vi.fn();
    vi.mocked(TrayIcon.new).mockResolvedValue(standIn({ setMenu, close: vi.fn() }));
    const { rerender } = renderHook(
      ({ windowVisible }) => useTray({ ...defaultProps, windowVisible }),
      { initialProps: { windowVisible: true } }
    );
    await act(async () => {});
    expect(findText(menuItemOptions(), "Hide")).toBeTruthy();

    rerender({ windowVisible: false });
    await act(async () => {});
    expect(findText(menuItemOptions(), "Show")).toBeTruthy();
    expect(setMenu).not.toHaveBeenCalled();
  });

  it("delegates Quit to the app close workflow", async () => {
    const onQuit = vi.fn();
    renderHook(() => useTray({ ...defaultProps, onQuit }));
    await act(async () => {});

    findText(menuItemOptions(), "Quit").action();

    expect(onQuit).toHaveBeenCalledOnce();
  });

  it("keeps the same native Show/Hide action live through its own state changes", async () => {
    const toggle = vi.fn();
    const tray = { setMenu: vi.fn(), close: vi.fn() };
    vi.mocked(TrayIcon.new).mockResolvedValue(standIn(tray));
    renderHook(() => {
      const [visible, setVisible] = useState(true);
      useTray({
        ...defaultProps,
        windowVisible: visible,
        onToggleWindow: () => {
          toggle();
          setVisible((value) => !value);
        },
      });
    });
    await act(async () => {});
    const windowItem = findText(menuItemOptions(), "Hide");
    const attachedMenu = vi.mocked(TrayIcon.new).mock.calls[0][0].menu;
    await act(async () => windowItem.action());
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(windowItem.text).toBe("Show");
    await act(async () => windowItem.action());
    expect(toggle).toHaveBeenCalledTimes(2);
    expect(windowItem.text).toBe("Hide");
    expect(windowItem.close).not.toHaveBeenCalled();
    expect(Menu.new).toHaveBeenCalledTimes(1);
    expect(attachedMenu).toBe(await vi.mocked(Menu.new).mock.results[0].value);
    expect(tray.setMenu).not.toHaveBeenCalled();
  });

  it("preserves the native Quit action when inventories and update labels change", async () => {
    const onQuit = vi.fn();
    const setMenu = vi.fn();
    vi.mocked(TrayIcon.new).mockResolvedValue(standIn({ setMenu, close: vi.fn() }));
    const { rerender } = renderHook((props) => useTray({ ...defaultProps, onQuit, ...props }), {
      initialProps: { running: false, audioOutputs: [], updateMenu: null },
    });
    await act(async () => {});
    const quit = findText(menuItemOptions(), "Quit");
    rerender({
      running: true,
      audioOutputs: [{ id: "new-output", label: "New Output" }],
      updateMenu: { text: "Update Ready: v1.2.3…", enabled: true, action: vi.fn() },
    });
    await act(async () => {});
    await act(async () => quit.action());
    expect(onQuit).toHaveBeenCalledOnce();
    expect(quit.close).not.toHaveBeenCalled();
    expect(Menu.new).toHaveBeenCalledTimes(1);
    expect(setMenu).not.toHaveBeenCalled();
  });

  it("keeps a peer's first Show click live when its visibility changes during an open menu", async () => {
    window.__PLVS_INITIAL_STATE__ = { instanceId: "owner" };
    const owner = {
      instanceId: "owner",
      displayName: "Owner",
      captureStatus: "stopped",
      visible: true,
    };
    const peer = {
      instanceId: "peer",
      displayName: "Peer",
      captureStatus: "stopped",
      visible: true,
    };
    invoke.mockResolvedValue([owner, peer]);
    const setMenu = vi.fn();
    vi.mocked(TrayIcon.new).mockResolvedValue(standIn({ setMenu, close: vi.fn() }));
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    const windowItem = findText(submenuOptions(), "Peer").items.find(
      (item) => item.text === "Hide"
    );
    const trayAction = vi.mocked(TrayIcon.new).mock.calls[0][0].action;
    invoke.mockResolvedValue([owner, { ...peer, visible: false }]);
    await act(async () => {
      trayAction(/** @type {Parameters<typeof trayAction>[0]} */ ({ type: "Enter" }));
    });
    expect(windowItem.text).toBe("Show");
    await act(async () => windowItem.action());
    expect(coordination.issue).toHaveBeenCalledExactlyOnceWith("peer", "show", null);
    expect(windowItem.close).not.toHaveBeenCalled();
    expect(Menu.new).toHaveBeenCalledTimes(1);
    expect(setMenu).not.toHaveBeenCalled();
  });

  it("puts each workbench directly at the root with its complete controls one level below", async () => {
    window.__PLVS_INITIAL_STATE__ = { instanceId: "two" };
    invoke.mockResolvedValue([
      { instanceId: "one", displayName: "Spotify", captureStatus: "running", visible: false },
      { instanceId: "two", displayName: "VLC", captureStatus: "stopped", visible: true },
    ]);
    renderHook(() =>
      useTray({
        ...defaultProps,
        updateMenu: { text: "Check for Updates…", enabled: true, action: vi.fn() },
      })
    );
    await act(async () => {});
    const root = vi.mocked(Menu.new).mock.calls.at(-1)[0].items;
    expect(root.map((item) => item.text).filter(Boolean)).toEqual([
      "Spotify",
      "VLC",
      "Hardware Display",
      "New Workbench",
      "Check for Updates…",
      "Quit PLVS",
    ]);
    expect(findText(submenuOptions(), "Workbenches")).toBeUndefined();
    const peer = findText(submenuOptions(), "Spotify");
    const owner = findText(submenuOptions(), "VLC");
    expect(peer.items.map((item) => item.text).filter(Boolean)).toEqual([
      "Locate",
      "Show",
      "Stop",
      "Source: Output · Automatic",
      "Preset: Editing…",
      "Settings…",
      "Quit Workbench",
    ]);
    expect(owner.items.map((item) => item.text).filter(Boolean)).toEqual([
      "Locate",
      "Hide",
      "Start",
      "Source: Output · Automatic",
      "Preset: None",
      "Settings…",
      "Quit Workbench",
    ]);
    expect(menuItemOptions().some((item) => item.text.startsWith("Workbench:"))).toBe(false);
  });

  it("leaves Hardware Display out of a build that does not offer it", async () => {
    window.__PLVS_INITIAL_STATE__ = { instanceId: "two", hardwareDisplayAvailable: false };
    invoke.mockResolvedValue([
      { instanceId: "two", displayName: "VLC", captureStatus: "stopped", visible: true },
    ]);
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    const root = vi.mocked(Menu.new).mock.calls.at(-1)[0].items;
    expect(root.map((item) => item.text)).not.toContain("Hardware Display");
    expect(findText(submenuOptions(), "Hardware Display")).toBeUndefined();
  });

  it("groups screen power and Workbench selection under Hardware Display", async () => {
    const previous = readHardwareDisplay();
    window.__PLVS_INITIAL_STATE__ = { instanceId: "owner", workspaceId: "owner-space" };
    updateHardwareDisplay({ enabled: true, workbenchId: "peer-space" });
    const peer = {
      instanceId: "peer",
      workspaceId: "peer-space",
      displayName: "Peer",
      trayState: {
        hardwareDisplay: {
          id: "connected",
          label: "Connected",
          display: { id: "board" },
          screen: { on: true, connectionId: 42 },
        },
      },
    };
    let installing = true;
    invoke.mockImplementation(async (command) =>
      command === "hardware_display_firmware_busy"
        ? installing
        : [{ instanceId: "owner", workspaceId: "owner-space", displayName: "Owner" }, peer]
    );
    const { unmount } = renderHook(() => useTray(defaultProps));
    try {
      await act(async () => {});
      const menu = findText(submenuOptions(), "Hardware Display");
      expect(menu.items.map(({ text }) => text).filter(Boolean)).toEqual([
        "Disable",
        "Turn Display Off",
        "Owner",
        "Peer",
      ]);
      expect(findText(menu.items, "Disable").checked).toBeUndefined();
      expect(findText(menu.items, "Owner").checked).toBe(false);
      expect(findText(menu.items, "Peer").checked).toBe(true);
      // The owner can start an install after the OS has opened this Tray menu.
      const snapshot = readHardwareDisplay();
      await act(async () => findText(menu.items, "Owner").action());
      await act(async () => findText(menu.items, "Disable").action());
      expect(readHardwareDisplay()).toEqual(snapshot);
      installing = false;
      await act(async () => findText(menu.items, "Turn Display Off").action());
      expect(coordination.issue).toHaveBeenCalledWith(
        "peer",
        "setDeviceScreenOn",
        '{"displayId":"board","connectionId":42,"on":false}'
      );
      await act(async () => findText(menu.items, "Owner").action());
      expect(readHardwareDisplay().workbenchId).toBe("owner-space");
      await act(async () => findText(menu.items, "Disable").action());
      expect(menu.items.map(({ text }) => text)).toEqual(["Enable"]);
      expect(findText(menu.items, "Enable").checked).toBeUndefined();
    } finally {
      unmount();
      updateHardwareDisplay(previous);
    }
  });

  it("locates the selected workbench independently of its Show or Hide action", async () => {
    const onLocateWindow = vi.fn().mockResolvedValue(undefined);
    window.__PLVS_INITIAL_STATE__ = { instanceId: "owner" };
    invoke.mockResolvedValue([
      { instanceId: "owner", displayName: "Speakers", visible: true },
      { instanceId: "peer", displayName: "Speakers (2)", visible: false },
    ]);
    renderHook(() => useTray({ ...defaultProps, onLocateWindow }));
    await act(async () => {});

    await act(async () =>
      findText(findText(submenuOptions(), "Speakers").items, "Locate").action()
    );
    expect(onLocateWindow).toHaveBeenCalledOnce();
    expect(coordination.issue).not.toHaveBeenCalled();

    await act(async () => {
      findText(findText(submenuOptions(), "Speakers (2)").items, "Locate").action();
    });
    expect(coordination.issue).toHaveBeenCalledExactlyOnceWith("peer", "locate", null);
    expect(defaultProps.onToggleWindow).not.toHaveBeenCalled();
  });

  it.each(["win", "mac"])("%s tray panel stays open during Locate", async (platform) => {
    vi.mocked(isWindows).mockReturnValue(platform === "win");
    vi.mocked(isMacOS).mockReturnValue(platform === "mac");
    window.__PLVS_INITIAL_STATE__ = { instanceId: "owner" };
    const instances = [
      { instanceId: "owner", displayName: "Speakers", visible: true, captureStatus: "stopped" },
      {
        instanceId: "peer",
        displayName: "Speakers (2)",
        visible: true,
        captureStatus: "running",
        trayState: {
          sourceBusy: false,
          audioOutputs: [{ id: "speakers", label: "Speakers (Interface)" }],
          captureApplications: [{ id: "app:chrome", label: "Chrome" }],
        },
      },
    ];
    invoke.mockImplementation(async (command) =>
      command === "runtime_list_instances" ? instances : true
    );
    const initialTheme = {
      id: "plvs-dark",
      revision: 1,
      colorScheme: "dark",
      css: { "--popover": "#252525" },
    };
    const { result, rerender } = renderHook(
      ({ resolvedTheme, interfaceSize }) =>
        useTray({ ...defaultProps, resolvedTheme, interfaceSize }),
      {
        initialProps: { resolvedTheme: initialTheme, interfaceSize: "default" },
      }
    );
    await act(async () => {});

    const trayOptions = vi.mocked(TrayIcon.new).mock.calls[0][0];
    expect(trayOptions.menu).toBeUndefined();
    const rightClick = /** @type {Parameters<typeof trayOptions.action>[0]} */ ({
      type: "Click",
      button: "Right",
      buttonState: "Up",
      rect: { position: { x: 1200, y: 0 }, size: { width: 64, height: 48 } },
    });
    await act(async () => trayOptions.action(rightClick));
    if (platform === "mac") {
      expect(invoke).toHaveBeenCalledWith("open_tray_workbench_panel", {
        clickedIcon: { x: 1200, y: 0, width: 64, height: 48 },
      });
    } else {
      expect(invoke).toHaveBeenCalledWith("open_tray_workbench_panel");
    }
    const onAction = listen.mock.calls.find(([name]) => name === "tray-workbench://action")[1];
    await act(async () => onAction({ payload: { kind: "ready" } }));
    const lastPanel = () =>
      emitTo.mock.calls.filter(([, name]) => name === "tray-workbench://state").at(-1)[2];
    const { items: panelItems, presentation } = lastPanel();
    expect(lastPanel()).toMatchObject({ theme: initialTheme, interfaceSize: "default" });
    expect(presentation).toBeGreaterThan(0);
    expect(panelItems.map(({ text }) => text).filter(Boolean)).toEqual([
      "Speakers",
      "Speakers (2)",
      "Hardware Display",
      "New Workbench",
      "Quit PLVS",
    ]);
    const peer = panelItems.find(({ key }) => key === "workbench:peer");
    expect(peer.items.map(({ text }) => text).filter(Boolean)).toEqual([
      "Locate",
      "Hide",
      "Stop",
      "Source: Output · Automatic",
      "Preset: Editing…",
      "Settings…",
      "Quit Workbench",
    ]);
    const source = peer.items.find(({ key }) => key === "workbench:peer:source");
    expect(source).toMatchObject({
      pageTitle: "Source",
      items: [
        { kind: "check", text: "Automatic", checked: true },
        {
          kind: "group",
          text: "Output",
          items: [
            {
              kind: "check",
              text: "Speakers (Interface)",
              display: { primary: "Speakers", secondary: "Interface" },
            },
          ],
        },
        { kind: "group", text: "Applications", items: [{ kind: "check", text: "Chrome" }] },
      ],
    });
    const publicPeer = (await result.current.read()).items.find(
      ({ key }) => key === "workbench:peer"
    );
    const publicOutput = publicPeer.items.find(({ pageTitle }) => pageTitle === "Source").items[1];
    expect(publicOutput.items[0]).not.toHaveProperty("display");
    expect(peer.items.find(({ key }) => key === "workbench:peer:preset").pageTitle).toBe("Preset");
    expect(peer.items.find(({ key }) => key.endsWith(":settings")).dismiss).toBe(true);
    for (const action of ["locate", "window", "transport", "quit"]) {
      expect(peer.items.find(({ key }) => key.endsWith(":" + action)).dismiss).toBe(false);
    }
    const owner = panelItems.find(({ key }) => key === "workbench:owner");
    expect(owner.items.find(({ key }) => key.endsWith(":quit")).dismiss).toBe(true);
    expect(panelItems.find(({ key }) => key === "app:new-workbench").dismiss).toBe(true);
    const nextTheme = { ...initialTheme, id: "plvs-light", revision: 2, colorScheme: "light" };
    rerender({ resolvedTheme: nextTheme, interfaceSize: "large" });
    await act(async () => {});
    expect(lastPanel()).toMatchObject({ theme: nextTheme, interfaceSize: "large", presentation });
    const acknowledgement = deferred();
    coordination.issue.mockReturnValueOnce(acknowledgement.promise);
    await act(async () => {
      void onAction({ payload: { kind: "activate", key: "workbench:peer:locate" } });
    });
    expect(invoke).toHaveBeenCalledWith("set_tray_workbench_focus_hold", { active: true });
    expect(coordination.issue).toHaveBeenCalledExactlyOnceWith("peer", "locate", null);
    expect(invoke).not.toHaveBeenCalledWith("set_tray_workbench_focus_hold", { active: false });
    await act(async () => acknowledgement.resolve());
    expect(invoke).toHaveBeenCalledWith("set_tray_workbench_focus_hold", { active: false });

    await act(async () =>
      onAction({ payload: { kind: "activate", key: "workbench:peer:transport" } })
    );
    expect(invoke).toHaveBeenCalledWith("runtime_route_instance_transport", {
      instanceId: "peer",
      action: "stop",
    });
    expect(defaultProps.onStartClick).not.toHaveBeenCalled();

    coordination.issue.mockClear();
    const selectingSource = deferred();
    coordination.issue.mockReturnValueOnce(selectingSource.promise);
    await act(async () => {
      void onAction({ payload: { kind: "activate", key: "workbench:peer:source:default" } });
      void onAction({ payload: { kind: "activate", key: "workbench:peer:window" } });
    });
    expect(coordination.issue).toHaveBeenCalledExactlyOnceWith("peer", "selectSource", "default");
    await act(async () => selectingSource.resolve());
    expect(coordination.issue).toHaveBeenNthCalledWith(2, "peer", "hide", null);
  });

  it("shows Loudness Profile between Source and Preset and selects it in the owning Workbench", async () => {
    vi.mocked(isWindows).mockReturnValue(true);
    window.__PLVS_INITIAL_STATE__ = { instanceId: "owner" };
    const list = [{ id: "reference", name: "Reference" }];
    const select = vi.fn().mockReturnValue(true);
    const instances = [
      { instanceId: "owner", displayName: "Owner" },
      {
        instanceId: "peer",
        displayName: "Peer",
        trayState: { loudnessProfile: { list, active: "profile:reference", blocked: false } },
      },
    ];
    invoke.mockImplementation(async (command) =>
      command === "runtime_list_instances" ? instances : true
    );
    const { result, rerender } = renderHook(
      ({ blocked }) =>
        useTray({ ...defaultProps, loudnessProfile: { list, active: "off", blocked, select } }),
      { initialProps: { blocked: false } }
    );
    await act(async () => {});
    const { items } = await result.current.read();
    for (const branch of items.slice(0, 2)) {
      expect(branch.items.map((item) => item.pageTitle).filter(Boolean)).toEqual([
        "Source",
        "Loudness Profile",
        "Preset",
      ]);
    }
    const local = items[0].items.find(({ pageTitle }) => pageTitle === "Loudness Profile");
    const peer = items[1].items.find(({ pageTitle }) => pageTitle === "Loudness Profile");
    expect(local.items.map(({ text, checked }) => [text, checked])).toEqual([
      ["Off", true],
      ["Reference", false],
    ]);
    expect(peer.items[1].checked).toBe(true);
    await act(async () => result.current.activate(local.items[1].key));
    expect(select).toHaveBeenCalledExactlyOnceWith("reference");
    await act(async () => result.current.activate(peer.items[0].key));
    expect(coordination.issue).toHaveBeenCalledExactlyOnceWith(
      "peer",
      "selectLoudnessProfile",
      "off"
    );

    rerender({ blocked: true });
    await expect(result.current.activate(local.items[0].key)).rejects.toThrow(
      /no longer available/
    );
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("uses the refreshed peer visibility for successive panel clicks", async () => {
    vi.mocked(isMacOS).mockReturnValue(true);
    window.__PLVS_INITIAL_STATE__ = { instanceId: "owner" };
    const owner = { instanceId: "owner", displayName: "Speakers", visible: true };
    const peer = { instanceId: "peer", displayName: "Speakers (2)", visible: true };
    const hiddenInventory = deferred();
    const hide = deferred();
    const show = deferred();
    let inventory = [owner, peer];
    invoke.mockImplementation(async (command) =>
      command === "runtime_list_instances" ? inventory : true
    );
    coordination.issue.mockReturnValueOnce(hide.promise).mockReturnValueOnce(show.promise);
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    const onAction = listen.mock.calls.find(([name]) => name === "tray-workbench://action")[1];
    await act(async () => onAction({ payload: { kind: "ready" } }));
    const click = () => onAction({ payload: { kind: "activate", key: "workbench:peer:window" } });

    await act(async () => {
      void click();
      void click();
    });
    expect(coordination.issue).toHaveBeenCalledExactlyOnceWith("peer", "hide", null);
    invoke.mockImplementation(async (command) =>
      command === "runtime_list_instances" ? hiddenInventory.promise : true
    );
    await act(async () => hide.resolve());
    expect(coordination.issue).toHaveBeenCalledTimes(1);

    await act(async () => hiddenInventory.resolve([owner, { ...peer, visible: false }]));
    expect(coordination.issue).toHaveBeenNthCalledWith(2, "peer", "show", null);
    const windowButton = () =>
      emitTo.mock.calls
        .filter(([, name]) => name === "tray-workbench://state")
        .at(-1)[2]
        .items.find(({ key }) => key === "workbench:peer")
        .items.find(({ key }) => key === "workbench:peer:window").text;
    expect(windowButton()).toBe("Show");

    inventory = [owner, peer];
    invoke.mockImplementation(async (command) =>
      command === "runtime_list_instances" ? inventory : true
    );
    await act(async () => show.resolve());
    expect(windowButton()).toBe("Hide");
  });

  it("opens a new workbench from the single-workbench tray and respects the update guard", async () => {
    const { rerender } = renderHook((props) => useTray(props), { initialProps: defaultProps });
    await act(async () => {});
    const root = vi.mocked(Menu.new).mock.calls[0][0].items;
    const entry = findText(root, "New Workbench");
    expect(entry.enabled).toBe(true);
    expect(findText(root, "Locate")).toBeUndefined();

    await act(async () => entry.action());
    expect(invoke.mock.calls.filter(([command]) => command === "runtime_open_workbench")).toEqual([
      ["runtime_open_workbench"],
    ]);

    invoke.mockClear();
    rerender({ ...defaultProps, updateBusy: true });
    await act(async () => entry.action());
    expect(entry.enabled).toBe(false);
    expect(invoke).not.toHaveBeenCalledWith("runtime_open_workbench");
  });

  it("routes a peer's Source, Preset, Settings and Hide to that peer", async () => {
    const peerMix = { id: "mix-00112233-4455-6677-8899-aabbccddeeff", label: "Peer Mix" };
    window.__PLVS_INITIAL_STATE__ = { instanceId: "owner" };
    invoke.mockResolvedValue([
      { instanceId: "owner", displayName: "Owner", captureStatus: "stopped", visible: true },
      {
        instanceId: "peer",
        displayName: "Peer",
        captureStatus: "running",
        visible: true,
        trayState: {
          audioOutputs: [{ id: "peer-output", label: "Peer Output" }],
          audioInputs: [],
          captureApplications: [],
          sourceMixes: [peerMix],
          safeAudioDeviceId: "peer-output",
          defaultOutputLabel: "",
          sourceBusy: false,
          presetList: [{ id: "peer-preset", name: "Peer Preset" }],
          presetActiveId: "peer-preset",
          presetDirty: false,
          presetsBlocked: false,
        },
      },
    ]);
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    findText(checkItemOptions(), "Peer Output").action();
    findText(checkItemOptions(), peerMix.label).action();
    findText(checkItemOptions(), "Peer Preset").action();
    const peer = findText(submenuOptions(), "Peer");
    peer.items.find((item) => item.text === "Settings…").action();
    peer.items.find((item) => item.text === "Hide").action();
    expect(coordination.issue.mock.calls).toEqual([
      ["peer", "selectSource", "peer-output"],
      ["peer", "selectSource", peerMix.id],
      ["peer", "applyPreset", "peer-preset"],
      ["peer", "settings", null],
      ["peer", "hide", null],
    ]);
    expect(defaultProps.onSelectSource).not.toHaveBeenCalled();
    expect(defaultProps.presets.apply).not.toHaveBeenCalled();
  });

  it("updates a peer's source selection and name in place without disconnecting its next action", async () => {
    vi.useFakeTimers();
    try {
      window.__PLVS_INITIAL_STATE__ = { instanceId: "owner" };
      const snapshot = {
        audioOutputs: [
          { id: "out-a", label: "Output A" },
          { id: "out-b", label: "Output B" },
        ],
        audioInputs: [],
        captureApplications: [],
        safeAudioDeviceId: "out-a",
        defaultOutputLabel: "",
        sourceBusy: false,
        presetList: [],
        presetActiveId: null,
        presetDirty: false,
        presetsBlocked: false,
      };
      let inventory = [
        { instanceId: "owner", displayName: "Owner", captureStatus: "stopped", visible: true },
        {
          instanceId: "peer",
          displayName: "Output A",
          captureStatus: "running",
          visible: true,
          trayState: snapshot,
        },
      ];
      invoke.mockImplementation((command) =>
        Promise.resolve(command === "runtime_list_instances" ? inventory : true)
      );
      const setMenu = vi.fn();
      vi.mocked(TrayIcon.new).mockResolvedValue(standIn({ setMenu, close: vi.fn() }));
      const { unmount } = renderHook(() => useTray(defaultProps));
      await act(async () => {});
      const outputA = await createdHandleForText(vi.mocked(CheckMenuItem.new), "Output A");
      const outputB = await createdHandleForText(vi.mocked(CheckMenuItem.new), "Output B");
      const parent = await createdHandleForText(vi.mocked(Submenu.new), "Output A");
      setMenu.mockClear();
      inventory = [
        inventory[0],
        {
          ...inventory[1],
          displayName: "Output B",
          trayState: { ...snapshot, safeAudioDeviceId: "out-b" },
        },
      ];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(setMenu).not.toHaveBeenCalled();
      expect(outputA.setChecked).toHaveBeenLastCalledWith(false);
      expect(outputB.setChecked).toHaveBeenLastCalledWith(true);
      expect(parent.setText).toHaveBeenLastCalledWith("Output B");
      findText(checkItemOptions(), "Output A").action();
      expect(coordination.issue).toHaveBeenCalledWith("peer", "selectSource", "out-a");
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses current Settings/update actions and refuses stale actions during installation", async () => {
    const oldSettings = vi.fn();
    const newSettings = vi.fn();
    const oldUpdate = vi.fn();
    const newUpdate = vi.fn();
    const { rerender } = renderHook((props) => useTray({ ...defaultProps, ...props }), {
      initialProps: {
        onOpenSettings: oldSettings,
        updateMenu: { text: "Check for Updates…", enabled: true, action: oldUpdate },
        updateBusy: false,
      },
    });
    await act(async () => {});
    const settingsAction = findText(menuItemOptions(), "Settings…").action;
    const updateAction = findText(menuItemOptions(), "Check for Updates…").action;
    rerender({
      onOpenSettings: newSettings,
      updateMenu: { text: "Update Ready: v1.2.3…", enabled: true, action: newUpdate },
      updateBusy: false,
    });
    await act(async () => {});
    settingsAction();
    updateAction();
    expect(oldSettings).not.toHaveBeenCalled();
    expect(oldUpdate).not.toHaveBeenCalled();
    expect(newSettings).toHaveBeenCalledOnce();
    expect(newUpdate).toHaveBeenCalledOnce();
    expect(findText(menuItemOptions(), "Update Ready: v1.2.3…")).toBeTruthy();

    rerender({
      onOpenSettings: newSettings,
      updateMenu: { text: "Installing Update…", enabled: false, action: newUpdate },
      updateBusy: true,
    });
    await act(async () => {});
    settingsAction();
    updateAction();
    expect(newSettings).toHaveBeenCalledOnce();
    expect(newUpdate).toHaveBeenCalledOnce();
    expect(
      menuItemOptions()
        .filter((item) => item.text === "Settings…")
        .at(-1).enabled
    ).toBe(false);
    expect(findText(menuItemOptions(), "Installing Update…").enabled).toBe(false);
  });

  it("removes disabled update capabilities and refuses their old action", async () => {
    const action = vi.fn();
    const { rerender } = renderHook(({ updateMenu }) => useTray({ ...defaultProps, updateMenu }), {
      initialProps: { updateMenu: { text: "Check for Updates…", enabled: true, action } },
    });
    await act(async () => {});
    const staleAction = findText(menuItemOptions(), "Check for Updates…").action;
    rerender({ updateMenu: null });
    await act(async () => {});
    staleAction();
    expect(action).not.toHaveBeenCalled();
    const root = vi.mocked(Menu.new).mock.calls[0][0].items;
    expect(findText(root, "Check for Updates…")).toBeUndefined();
    expect(findText(menuItemOptions(), "Check for Updates…").close).toHaveBeenCalledOnce();
  });

  it("builds the Source submenu with the current source type labelled and checked", async () => {
    const onSelectSource = vi.fn();
    renderHook(() =>
      useTray({
        ...defaultProps,
        onSelectSource,
        safeAudioDeviceId: "mic-1",
        audioOutputs: [{ id: "out-1", label: "Speakers", isSystemOutputMonitor: true }],
        audioInputs: [{ id: "mic-1", label: "USB Mic" }],
      })
    );
    await act(async () => {});

    // Parent label reflects the selected source and its type.
    expect(findText(submenuOptions(), "Source: Input · USB Mic")).toBeTruthy();

    const source = findText(submenuOptions(), "Source: Input · USB Mic");
    expect(source.items.map(({ text }) => text)).toEqual(["Automatic", "Output", "Input"]);
    expect(findText(source.items, "Output").items.map(({ text }) => text)).toEqual(["Speakers"]);
    expect(findText(source.items, "Input").items.map(({ text }) => text)).toEqual(["USB Mic"]);

    // The selected device's CheckMenuItem is checked; Automatic is not.
    const checks = checkItemOptions();
    expect(findText(checks, "USB Mic")).toMatchObject({ checked: true });
    expect(findText(checks, "Automatic")).toMatchObject({
      checked: false,
    });

    // Clicking a device forwards its id.
    findText(checks, "Speakers").action();
    expect(onSelectSource).toHaveBeenCalledWith("out-1");
  });

  it("updates a tray source selection in place so the next source action stays live", async () => {
    const tray = { setMenu: vi.fn(), close: vi.fn() };
    const audioOutputs = [
      { id: "out-1", label: "Speakers", isSystemOutputMonitor: true },
      { id: "out-2", label: "Headphones", isSystemOutputMonitor: true },
    ];
    vi.mocked(TrayIcon.new).mockResolvedValue(standIn(tray));

    const { result } = renderHook(() => {
      const [selectedId, setSelectedId] = useState("default");
      useTray({
        ...defaultProps,
        safeAudioDeviceId: selectedId,
        audioOutputs,
        onSelectSource: setSelectedId,
      });
      return selectedId;
    });
    await act(async () => {});

    const speakers = findText(checkItemOptions(), "Speakers");
    const headphones = findText(checkItemOptions(), "Headphones");
    const speakersHandle = await createdHandleForText(CheckMenuItem.new, "Speakers");
    const headphonesHandle = await createdHandleForText(CheckMenuItem.new, "Headphones");
    const sourceHandle = await createdHandleForText(Submenu.new, "Source: Output · Automatic");
    tray.setMenu.mockClear();

    await act(async () => speakers.action());
    expect(result.current).toBe("out-1");
    expect(tray.setMenu).not.toHaveBeenCalled();
    expect(speakersHandle.setChecked).toHaveBeenLastCalledWith(true);
    expect(headphonesHandle.checked).toBe(false);
    expect(sourceHandle.setText).toHaveBeenLastCalledWith("Source: Output · Speakers");

    await act(async () => headphones.action());
    expect(result.current).toBe("out-2");
    expect(tray.setMenu).not.toHaveBeenCalled();
    expect(speakersHandle.setChecked).toHaveBeenLastCalledWith(false);
    expect(headphonesHandle.setChecked).toHaveBeenLastCalledWith(true);
    expect(sourceHandle.setText).toHaveBeenLastCalledWith("Source: Output · Headphones");
  });

  it("keeps the tray menu attached when an equivalent application inventory refreshes", async () => {
    const tray = { setMenu: vi.fn(), close: vi.fn() };
    const application = {
      id: "app-00112233445566778899aabbccddeeff",
      label: "VLC",
      processId: 4321,
      processIds: [4321],
    };
    vi.mocked(TrayIcon.new).mockResolvedValue(standIn(tray));

    const { rerender } = renderHook(
      ({ captureApplications }) =>
        useTray({
          ...defaultProps,
          safeAudioDeviceId: application.id,
          captureApplications,
        }),
      { initialProps: { captureApplications: [application] } }
    );
    await act(async () => {});
    tray.setMenu.mockClear();

    rerender({
      captureApplications: [
        { ...application, processId: 9876, processIds: [9876], windowTitle: "next.wav - VLC" },
      ],
    });
    await act(async () => {});

    expect(tray.setMenu).not.toHaveBeenCalled();
  });

  it("serializes source availability updates when native menu calls finish out of order", async () => {
    const tray = { setMenu: vi.fn(), close: vi.fn() };
    vi.mocked(TrayIcon.new).mockResolvedValue(standIn(tray));
    const { rerender } = renderHook(({ sourceBusy }) => useTray({ ...defaultProps, sourceBusy }), {
      initialProps: { sourceBusy: false },
    });
    await act(async () => {});

    const sourceHandle = await createdHandleForText(Submenu.new, "Source: Output · Automatic");
    const delayedDisable = deferred();
    let nativeEnabled = true;
    sourceHandle.setEnabled.mockImplementation((enabled) => {
      if (!enabled) {
        return delayedDisable.promise.then(() => {
          nativeEnabled = false;
        });
      }
      nativeEnabled = true;
      return Promise.resolve();
    });
    tray.setMenu.mockClear();

    rerender({ sourceBusy: true });
    await act(async () => {});
    expect(tray.setMenu).not.toHaveBeenCalled();
    expect(sourceHandle.setEnabled).toHaveBeenLastCalledWith(false);

    rerender({ sourceBusy: false });
    await act(async () => {});
    delayedDisable.resolve();
    await act(async () => {});

    expect(tray.setMenu).not.toHaveBeenCalled();
    expect(sourceHandle.setEnabled).toHaveBeenLastCalledWith(true);
    expect(nativeEnabled).toBe(true);
  });

  it.each(["linux", "windows", "macos"])(
    "projects all dynamic Tray branches in the %s model",
    async (platform) => {
      vi.mocked(isMacOS).mockReturnValue(platform === "macos");
      vi.mocked(isWindows).mockReturnValue(platform === "windows");
      window.__PLVS_INITIAL_STATE__ = { instanceId: "owner" };
      const { result } = renderHook(() =>
        useTray({
          ...defaultProps,
          audioOutputs: [{ id: "out", label: "Same" }],
          audioInputs: [{ id: "in", label: "Same" }],
          presets: { ...defaultProps.presets, list: [{ id: "x", name: "Same" }] },
          updateMenu: { text: "Check for Updates…", enabled: true, action: vi.fn() },
          loudnessProfile: {
            list: [{ id: "p", name: "Same" }],
            active: "off",
            blocked: false,
            select: vi.fn(),
          },
        })
      );
      await act(async () => {});
      const { items } = await result.current.read();
      expect(result.current.customPanel).toBe(platform !== "linux");
      const leaves = (nodes) =>
        nodes.flatMap((item) =>
          item.items ? leaves(item.items) : item.kind === "separator" ? [] : [item.key]
        );
      expect(leaves(items).sort()).toEqual(
        [
          "workbench:owner:window",
          "workbench:owner:transport",
          "workbench:owner:source:default",
          "workbench:owner:source:source:in",
          "workbench:owner:source:source:out",
          "workbench:owner:loudness-profile:off",
          "workbench:owner:loudness-profile:p",
          "workbench:owner:preset:x",
          "workbench:owner:settings",
          "app:hardware-display:enabled",
          "app:new-workbench",
          "app:update",
          "app:quit",
        ].sort()
      );
    }
  );

  it("keeps the custom Source picker browsable while guarding device changes", async () => {
    vi.mocked(isWindows).mockReturnValue(true);
    const onSelectSource = vi.fn().mockResolvedValue(true);
    const { result, rerender } = renderHook(
      ({ sourceBusy }) => useTray({ ...defaultProps, sourceBusy, onSelectSource }),
      { initialProps: { sourceBusy: true } }
    );
    await act(async () => {});

    const { items } = await result.current.read();
    const source = items.find((item) => item.pageTitle === "Source");
    const automatic = source.items[0];
    expect(source.enabled).toBe(true);
    expect(automatic.enabled).toBe(false);
    await expect(result.current.activate(automatic.key)).rejects.toThrow(/no longer available/);
    expect(onSelectSource).not.toHaveBeenCalled();

    rerender({ sourceBusy: false });
    await act(async () => result.current.activate(automatic.key));
    expect(onSelectSource).toHaveBeenCalledExactlyOnceWith("default");
  });

  it("renders device labels as strings via the real formatter", async () => {
    renderHook(() =>
      useTray({
        ...defaultProps,
        safeAudioDeviceId: "out-1",
        audioOutputs: [
          { id: "out-1", label: "Speakers (Realtek) — 2ch 48000Hz", isSystemOutputMonitor: true },
        ],
      })
    );
    await act(async () => {});
    // Compact single-line form: primary + (secondary), dropping the format tail.
    expect(findText(submenuOptions(), "Source: Output · Speakers (Realtek)")).toBeTruthy();
    const speakers = findText(checkItemOptions(), "Speakers (Realtek)");
    expect(speakers).toBeTruthy();
    expect(typeof speakers.text).toBe("string");
  });

  it("labels the Source parent as automatic output and checks it when default is selected", async () => {
    renderHook(() =>
      useTray({ ...defaultProps, safeAudioDeviceId: "default", defaultOutputLabel: "" })
    );
    await act(async () => {});
    expect(findText(submenuOptions(), "Source: Output · Automatic")).toBeTruthy();
    expect(findText(checkItemOptions(), "Automatic")).toMatchObject({
      checked: true,
    });
  });

  it("uses the resolved default output label in the Source parent when available", async () => {
    renderHook(() =>
      useTray({ ...defaultProps, safeAudioDeviceId: "default", defaultOutputLabel: "Realtek" })
    );
    await act(async () => {});
    expect(findText(submenuOptions(), "Source: Output · Realtek")).toBeTruthy();
  });

  it("lists and selects applications as sources", async () => {
    const onSelectSource = vi.fn();
    const application = {
      id: "app-00112233445566778899aabbccddeeff",
      label: "VLC",
    };
    renderHook(() =>
      useTray({
        ...defaultProps,
        onSelectSource,
        safeAudioDeviceId: application.id,
        captureApplications: [application],
      })
    );
    await act(async () => {});

    expect(findText(submenuOptions(), "Source: Application · VLC")).toBeTruthy();
    expect(findText(submenuOptions(), "Applications").items.map(({ text }) => text)).toEqual([
      "VLC",
    ]);
    const appItem = findText(checkItemOptions(), "VLC");
    expect(appItem).toMatchObject({ checked: true });
    appItem.action();
    expect(onSelectSource).toHaveBeenCalledWith(application.id);
  });

  it("shows an unavailable application source without checking Automatic", async () => {
    renderHook(() =>
      useTray({
        ...defaultProps,
        safeAudioDeviceId: "app-00112233445566778899aabbccddeeff",
        captureApplications: [],
      })
    );
    await act(async () => {});

    expect(findText(submenuOptions(), "Source: Application · Not connected")).toBeTruthy();
    expect(findText(menuItemOptions(), "Selected Application Unavailable")).toMatchObject({
      enabled: false,
    });
    expect(findText(checkItemOptions(), "Automatic")).toMatchObject({ checked: false });
  });

  it("lists a saved Mix, checks it when selected, and updates after removal", async () => {
    const mix = { id: "mix-00112233-4455-6677-8899-aabbccddeeff", label: "Playback (Stereo)" };
    const onSelectSource = vi.fn();
    const { rerender } = renderHook(
      ({ sourceMixes }) =>
        useTray({
          ...defaultProps,
          audioOutputs: [{ id: "out-1", label: "Speakers" }],
          audioInputs: [{ id: "mic-1", label: "Microphone" }],
          captureApplications: [{ id: "app-00112233445566778899aabbccddeeff", label: "Player" }],
          onSelectSource,
          safeAudioDeviceId: mix.id,
          sourceMixes,
        }),
      { initialProps: { sourceMixes: [mix] } }
    );
    await act(async () => {});

    expect(findText(submenuOptions(), "Source: Mix · Playback (Stereo)")).toBeTruthy();
    const source = findText(submenuOptions(), "Source: Mix · Playback (Stereo)");
    expect(source.items.map(({ text }) => text)).toEqual([
      "Automatic",
      "Output",
      "Input",
      "Applications",
      "Mixes",
    ]);
    expect(findText(source.items, "Mixes").items.map(({ text }) => text)).toEqual([mix.label]);
    const item = findText(checkItemOptions(), mix.label);
    expect(item).toMatchObject({ checked: true });
    item.action();
    expect(onSelectSource).toHaveBeenCalledWith(mix.id);

    const sourceMenu = await createdHandleForText(
      vi.mocked(Submenu.new),
      "Source: Mix · Playback (Stereo)"
    );
    rerender({ sourceMixes: [] });
    await act(async () => {});
    expect(sourceMenu.setText).toHaveBeenLastCalledWith("Source: Mix · Unavailable");
    expect(findText(menuItemOptions(), "Selected Mix Unavailable")).toMatchObject({
      enabled: false,
    });
  });

  it("builds the Presets submenu with the active preset checked and dirty marked", async () => {
    const apply = vi.fn();
    renderHook(() =>
      useTray({
        ...defaultProps,
        presets: {
          list: [
            { id: "p1", name: "Mixing" },
            { id: "p2", name: "Mastering" },
          ],
          activeId: "p2",
          dirty: true,
          apply,
        },
      })
    );
    await act(async () => {});
    const checks = checkItemOptions();
    expect(findText(checks, "Mixing")).toMatchObject({ checked: false });
    expect(findText(checks, "Mastering (modified)")).toMatchObject({ checked: true });
    findText(checks, "Mixing").action();
    expect(apply).toHaveBeenCalledWith("p1");
  });

  it("disables the Presets submenu while a blocking editor is open", async () => {
    const apply = vi.fn();
    renderHook(() =>
      useTray({
        ...defaultProps,
        presets: {
          list: [{ id: "p1", name: "Mixing" }],
          activeId: "p1",
          dirty: false,
          blocked: true,
          apply,
        },
      })
    );
    await act(async () => {});

    // The tray has nowhere to put a caption, so the parent carries the reason.
    expect(findText(submenuOptions(), "Preset: Editing…")).toBeTruthy();
    expect(findText(checkItemOptions(), "Mixing")).toMatchObject({ enabled: false });
  });

  it("drops the rejection from a click that beat the menu availability update", async () => {
    const blocked = Object.assign(new Error("Finish or cancel the active editor first."), {
      code: "editorActive",
    });
    const apply = vi.fn(() => Promise.reject(blocked));
    renderHook(() =>
      useTray({
        ...defaultProps,
        presets: { list: [{ id: "p1", name: "Mixing" }], activeId: null, dirty: false, apply },
      })
    );
    await act(async () => {});

    // The controller refuses it; an unhandled rejection is not a way to report that.
    expect(() => findText(checkItemOptions(), "Mixing").action()).not.toThrow();
    await act(async () => {});
    expect(apply).toHaveBeenCalledWith("p1");
  });

  it("shows a disabled No presets item when the list is empty", async () => {
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    expect(findText(menuItemOptions(), "No presets")).toMatchObject({ enabled: false });
  });

  it("shows the active preset name on the Presets parent, marking dirty and falling back to None", async () => {
    // No active preset -> None.
    const { rerender } = renderHook((props) => useTray(props), {
      initialProps: defaultProps,
    });
    await act(async () => {});
    expect(findText(submenuOptions(), "Preset: None")).toBeTruthy();

    // Active + dirty -> "<name> (modified)".
    rerender({
      ...defaultProps,
      presets: {
        list: [
          { id: "p1", name: "Mixing" },
          { id: "p2", name: "Mastering" },
        ],
        activeId: "p2",
        dirty: true,
        apply: vi.fn(),
      },
    });
    await act(async () => {});
    expect(findText(submenuOptions(), "Preset: Mastering (modified)")).toBeTruthy();
  });

  it("disables Presets and Quit but leaves Start/Stop and Source available in the native menu during an update", async () => {
    const setMenu = vi.fn();
    const onToggleWindow = vi.fn();
    const onQuit = vi.fn();
    vi.mocked(TrayIcon.new).mockResolvedValue(standIn({ setMenu, close: vi.fn() }));
    const { rerender } = renderHook(
      ({ updateBusy }) => useTray({ ...defaultProps, onToggleWindow, onQuit, updateBusy }),
      { initialProps: { updateBusy: false } }
    );
    await act(async () => {});
    const staleQuit = findText(menuItemOptions(), "Quit").action;
    const staleToggleWindow = findText(menuItemOptions(), "Hide").action;

    rerender({ updateBusy: true });
    await act(async () => {});

    const items = menuItemOptions();
    const subs = submenuOptions();
    expect(findText(items, "Hide")).toMatchObject({ enabled: false });
    expect(findText(items, "Quit")).toMatchObject({ enabled: false });
    expect(findText(subs, "Preset: None")).toMatchObject({ enabled: false });
    // Start/Stop is never gated.
    expect(findText(items, "Start")).not.toMatchObject({ enabled: false });
    // Source submenu is never gated.
    expect(findText(subs, "Source: Output · Automatic")).not.toMatchObject({ enabled: false });
    expect(setMenu).not.toHaveBeenCalled();

    // Double-guard: stale gated callbacks are no-ops while busy.
    staleToggleWindow();
    expect(onToggleWindow).not.toHaveBeenCalled();
    staleQuit();
    expect(onQuit).not.toHaveBeenCalled();
  });

  it("closes an orphaned tray if effect is cancelled before TrayIcon.new resolves", async () => {
    let resolveTrayNew;
    const orphanClose = vi.fn();
    vi.mocked(TrayIcon.new).mockImplementation(
      () =>
        new Promise((res) => {
          resolveTrayNew = () => res(standIn({ setMenu: vi.fn(), close: orphanClose }));
        })
    );
    const { unmount } = renderHook(() => useTray(defaultProps));
    await act(async () => {});
    unmount();
    await act(async () => {
      resolveTrayNew();
    });
    expect(orphanClose).toHaveBeenCalledTimes(1);
  });

  it("releases the retained native menu and item resources when the tray is disposed", async () => {
    const { unmount } = renderHook(() => useTray(defaultProps));
    await act(async () => {});
    const menu = await vi.mocked(Menu.new).mock.results[0].value;
    const handles = await Promise.all(
      [
        ...vi.mocked(MenuItem.new).mock.results,
        ...vi.mocked(CheckMenuItem.new).mock.results,
        ...vi.mocked(Submenu.new).mock.results,
      ].map((result) => result.value)
    );
    await act(async () => unmount());
    expect(menu.close).toHaveBeenCalledOnce();
    for (const handle of handles) expect(handle.close).toHaveBeenCalledOnce();
  });

  it("closes the singleton tray before a profile reload", async () => {
    const currentClose = vi.fn().mockRejectedValue(new Error("Tray already closed"));
    const existingClose = vi.fn().mockRejectedValue(new Error("Handle already released"));
    vi.mocked(TrayIcon.new).mockResolvedValue(
      standIn({
        setMenu: vi.fn(),
        close: currentClose,
      })
    );
    vi.mocked(TrayIcon.getById).mockResolvedValue(standIn({ close: existingClose }));
    renderHook(() => useTray(defaultProps));
    await act(async () => {});
    await closeTrayIcon();
    expect(currentClose).toHaveBeenCalled();
    expect(existingClose).toHaveBeenCalled();
    expect(TrayIcon.removeById).toHaveBeenCalledWith(PLVS_TRAY_ID);
  });
});
