/** @vitest-environment jsdom */
import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_IDLE_RETIRE_MS, useDockSettingsWindow } from "./useDockSettingsWindow.js";
import { DockSettingsApp } from "./accessories/DockSettingsApp.jsx";
import { BlockingEditorsProvider } from "../hooks/BlockingEditorsContext.jsx";
import { UiNavigationProvider, useUiNavigation } from "../uiNavigation/UiNavigationContext.jsx";

const bus = vi.hoisted(() => ({
  state: new Set(),
  action: new Set(),
  ready: new Set(),
  invoke: vi.fn(),
  editing: vi.fn(async () => {}),
}));
vi.mock("../ipc/env.js", () => ({ isTauri: () => true }));
vi.mock("../ipc/events.js", () => ({ onDockNativeGeometryChanged: async () => () => {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bus.invoke }));
vi.mock("../ipc/dockAccessoryEvents.js", () => ({
  emitDockShortcutEditing: bus.editing,
  listenDockAccessoryState: async (callback) => {
    bus.state.add(callback);
    return () => bus.state.delete(callback);
  },
  listenDockAccessoryAction: async (callback) => {
    bus.action.add(callback);
    return () => bus.action.delete(callback);
  },
  listenDockAccessoryReady: async (callback) => {
    bus.ready.add(callback);
    return () => bus.ready.delete(callback);
  },
  emitDockAccessoryState: async (_surface, value) => {
    for (const callback of bus.state) callback(value);
  },
  emitDockAccessoryAction: async (value) => {
    for (const callback of bus.action) callback(value);
  },
  emitDockAccessoryReady: async (surface) => {
    for (const callback of bus.ready) callback({ surface });
  },
}));
vi.mock("../theme/themeRuntime.js", () => ({
  createThemePublication: () => null,
  isThemePublication: () => false,
  themeRuntime: { getSnapshot: () => null, subscribe: () => () => {} },
}));

beforeEach(() => {
  bus.state.clear();
  bus.action.clear();
  bus.ready.clear();
  bus.invoke.mockReset();
  bus.invoke.mockImplementation(async (command, values) =>
    command === "set_dock_settings_window" && values.visible ? { width: 800, height: 1000 } : null
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => vi.useRealTimers());

function setup(surface = "dock-settings", initialView = "settings") {
  const exported = vi.fn().mockResolvedValue("done");
  const reset = vi.fn();
  const onMixSurface = vi.fn();
  const setRoutes = vi.fn();
  const mixApplication = { id: `app-${"1".repeat(32)}`, label: "Player", captureRoles: ["L", "R"] };
  let navigation;
  function Owner() {
    const [open, setOpen] = useState(false);
    const [view, setView] = useState(initialView);
    const [mixName, setMixName] = useState("Audio Mix");
    const [autostartEnabled, setAutostartEnabled] = useState(false);
    navigation = useUiNavigation();
    useDockSettingsWindow({
      surface,
      enabled: true,
      active: open,
      session: `${view}-session`,
      view,
      edge: "top",
      openSection: () => setOpen(true),
      onDismiss: () => setOpen(false),
      onMixSurface,
      model:
        view === "closeConfirmation"
          ? {
              open: true,
              multiple: true,
              onConfirm: reset,
              onSaveAndQuit: exported,
              onCancel: () => setOpen(false),
              onRetry: vi.fn(),
            }
          : view === "mix"
            ? {
                draft: {
                  id: null,
                  name: mixName,
                  format: "5.1",
                  members: [mixApplication],
                  inputs: [],
                },
                draftGeneration: 0,
                applications: [mixApplication],
                inputs: [],
                outputs: [],
                rename: setMixName,
                setRoutes,
                cancel: () => setOpen(false),
              }
            : view === "feedback"
              ? { content: "", email: "", status: "idle", onClose: () => setOpen(false) }
              : {
                  onOpenFeedback: () => setView("feedback"),
                  settingsOpen: open,
                  setSettingsOpen: setOpen,
                  appearance: "system",
                  setAppearanceMode: vi.fn(),
                  fixedThemeSelectValue: "plvs-dark",
                  setFixedThemeIdFromPicker: vi.fn(),
                  channelCount: 0,
                  channelLabelTokens: [],
                  channelLabelHasOverride: false,
                  selectedLayoutId: null,
                  setChannelLayout: vi.fn(),
                  setChannelLabelToken: vi.fn(),
                  resetChannelLabels: vi.fn(),
                  appVersion: "0.24.1",
                  autostartReady: true,
                  autostartEnabled,
                  setAutostartEnabled,
                  onExportConfiguration: exported,
                  onResetConfiguration: reset,
                },
    });
    return <button onClick={() => setOpen(true)}>Open Test Settings</button>;
  }
  const rendered = render(
    <BlockingEditorsProvider>
      <UiNavigationProvider>
        <Owner />
        <DockSettingsApp surface={surface} />
      </UiNavigationProvider>
    </BlockingEditorsProvider>
  );
  return {
    ...rendered,
    exported,
    reset,
    onMixSurface,
    setRoutes,
    mixApplication,
    readUi: () => navigation.inspectUi(),
    closeControl: () => navigation.activeControl("closeChoice"),
    decideMix: (choice) => {
      const inspection = navigation.inspectUi();
      const editor = inspection.surfaces.find(({ kind }) => kind === "sourceMixEditor");
      return navigation.decideSurface({
        surfaceId: editor.surfaceId,
        choice,
        expectedRevision: null,
        expectedUiGeneration: inspection.uiGeneration,
      });
    },
  };
}

describe("Settings owner and accessory integration", () => {
  it.each(["tray", "save"])(
    "binds the Dock close command to its visible authoring session for %s",
    async (choice) => {
      const view = setup("dock-authoring", "closeConfirmation");
      fireEvent.click(screen.getByText("Open Test Settings"));
      await waitFor(() => expect(view.closeControl()?.prepare).toBeTypeOf("function"));
      const surfaceId = view.readUi().topSurfaceId;
      const control = view.closeControl();
      expect(control.prepare({ surfaceId: "old", name: "Test" })).toBeNull();
      expect(control.prepare({ surfaceId, choice: "quit", remember: "yes" })).toBeNull();
      const send = control.prepare(
        choice === "tray" ? { surfaceId, choice, remember: "no" } : { surfaceId, name: "  Mix  " }
      );
      let done;
      await act(async () => {
        done = send();
      });
      await waitFor(() =>
        expect(choice === "tray" ? view.reset : view.exported).toHaveBeenCalledOnce()
      );
      await done;
      if (choice === "tray") expect(view.reset).toHaveBeenCalledWith("tray", false);
      else expect(view.exported).toHaveBeenCalledWith("Mix");
      fireEvent.click(screen.getByText("Save as Preset…"));
      await waitFor(() => expect(view.closeControl()).toBeUndefined());
      expect(control.prepare({ surfaceId, name: "Replacement" })).toBeNull();
    }
  );

  it("presents the shared Mix editor and routes its UI and actions through main", async () => {
    const view = setup("dock-authoring", "mix");
    fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
    await screen.findByRole("dialog", { name: "mix editor" });
    await waitFor(() => {
      const editor = view.readUi().surfaces.find(({ kind }) => kind === "sourceMixEditor");
      expect(editor?.blocking).toBe(true);
      expect(view.onMixSurface).toHaveBeenLastCalledWith(editor.surfaceId);
    });
    fireEvent.click(screen.getByRole("button", { name: "rename mix" }));
    const name = screen.getByRole("textbox", { name: "mix name" });
    expect(bus.editing).toHaveBeenLastCalledWith("dock-authoring", true);
    fireEvent.change(name, { target: { value: "Renamed Mix" } });
    fireEvent.blur(name);
    expect(await screen.findByText("Renamed Mix")).toBeTruthy();
    expect(bus.editing).toHaveBeenLastCalledWith("dock-authoring", false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "mix editor" })).toBeNull();
      expect(view.readUi().surfaces).toEqual([]);
      expect(view.onMixSurface).toHaveBeenLastCalledWith(null);
    });
  });

  it("awaits one owner action for both channels of a Dock Mix stereo route", async () => {
    const view = setup("dock-authoring", "mix");
    let acknowledge;
    view.setRoutes.mockImplementation(
      () =>
        new Promise((resolve) => {
          acknowledge = resolve;
        })
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
    await waitFor(() => expect(view.onMixSurface).toHaveBeenCalledWith(expect.any(String)));
    let routingReady = false;
    act(() => {
      void view.decideMix(`routing:${view.mixApplication.id}`).then(() => {
        routingReady = true;
      });
    });
    await waitFor(() => expect(routingReady).toBe(true));
    let finished = false;
    act(() => {
      void view.decideMix("route:pair:Ls:Rs").then(() => {
        finished = true;
      });
    });
    await waitFor(() =>
      expect(view.setRoutes).toHaveBeenCalledExactlyOnceWith(view.mixApplication.id, [
        ["L", "Ls"],
        ["R", "Rs"],
      ])
    );
    expect(finished).toBe(false);
    act(() => acknowledge());
    await waitFor(() => expect(finished).toBe(true));
  });

  it("creates the window lazily and dispatches real shared controls through main", async () => {
    const view = setup();
    await waitFor(() => expect(bus.ready.size).toBe(1));
    expect(bus.invoke.mock.calls.some(([name]) => name === "prepare_dock_settings_window")).toBe(
      false
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    await waitFor(() =>
      expect(view.readUi().surfaces.some((s) => s.kind === "settings")).toBe(true)
    );
    fireEvent.click(screen.getByRole("switch", { name: "Open at Login" }));
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "Open at Login", checked: true })).toBeTruthy()
    );
    fireEvent.click(screen.getByRole("button", { name: "Export complete setup" }));
    await waitFor(() => expect(view.exported).toHaveBeenCalledWith());
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    expect(
      bus.invoke.mock.calls.filter(([name]) => name === "prepare_dock_settings_window")
    ).toHaveLength(1);
  });
  it("removes the previous view registration when a child has no local surfaces", async () => {
    const view = setup();
    fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    await waitFor(() =>
      expect(view.readUi().surfaces.some((s) => s.kind === "settings")).toBe(true)
    );
    fireEvent.click(screen.getByRole("button", { name: "Feedback" }));
    await screen.findByRole("dialog", { name: "Send feedback" });
    await waitFor(() =>
      expect(view.readUi().surfaces.some((s) => s.kind === "settings")).toBe(false)
    );
  });

  it("routes native close through the ordered Settings business action", async () => {
    const view = setup();
    fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    await act(async () => {
      for (const callback of [...bus.action])
        callback({ surface: "dock-settings", type: "settings-dismiss", payload: {} });
    });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
    await waitFor(() => expect(view.readUi().surfaces).toEqual([]));
  });

  it("does not time out an acknowledged action while a native picker is waiting for the user", async () => {
    const view = setup();
    let finish;
    view.exported.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(screen.getByRole("button", { name: "Export complete setup" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12000);
    });
    expect(view.exported).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      finish("cancelled");
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reports nested reset confirmation and respects cancellation", async () => {
    const view = setup();
    fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    fireEvent.click(screen.getByRole("button", { name: "Reset PLVS to default" }));
    await screen.findByRole("alertdialog");
    await waitFor(() =>
      expect(view.readUi().surfaces.some((s) => s.kind === "confirmation")).toBe(true)
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(view.readUi().surfaces.some((s) => s.kind === "confirmation")).toBe(false)
    );
    expect(view.reset).not.toHaveBeenCalled();
  });
});

it("destroys an idle authoring host only after its ordered business operations complete", async () => {
  const view = setup("dock-authoring");
  let finish;
  view.exported.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
  await screen.findByRole("dialog", { name: "Settings" });
  fireEvent.click(screen.getByRole("button", { name: "Export complete setup" }));
  await waitFor(() => expect(view.exported).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
  expect(bus.invoke.mock.calls.some(([name]) => name === "destroy_dock_settings_window")).toBe(
    false
  );
  await act(async () => {
    finish("cancelled");
  });
  await waitFor(() =>
    expect(bus.invoke).toHaveBeenCalledWith("destroy_dock_settings_window", {
      surface: "dock-authoring",
    })
  );
  expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
});

it("keeps Settings warm for one minute after the final operation acknowledges, then retires it", async () => {
  const view = setup();
  let finish;
  view.exported.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
  await screen.findByRole("dialog", { name: "Settings" });
  fireEvent.click(screen.getByRole("button", { name: "Export complete setup" }));
  await waitFor(() => expect(view.exported).toHaveBeenCalledOnce());
  vi.useFakeTimers();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Close settings" })));
  await act(async () => vi.advanceTimersByTimeAsync(SETTINGS_IDLE_RETIRE_MS));
  expect(bus.invoke.mock.calls.some(([name]) => name === "destroy_dock_settings_window")).toBe(
    false
  );
  await act(async () => finish("cancelled"));
  await act(async () => vi.advanceTimersByTimeAsync(SETTINGS_IDLE_RETIRE_MS - 1));
  expect(bus.invoke.mock.calls.some(([name]) => name === "destroy_dock_settings_window")).toBe(
    false
  );
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(bus.invoke).toHaveBeenCalledWith("destroy_dock_settings_window", {
    surface: "dock-settings",
  });
});

it("cancels Settings retirement when reopened before its idle deadline", async () => {
  setup();
  fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
  await screen.findByRole("dialog", { name: "Settings" });
  vi.useFakeTimers();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Close settings" })));
  await act(async () => vi.advanceTimersByTimeAsync(30000));
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }))
  );
  await act(async () => vi.advanceTimersByTimeAsync(SETTINGS_IDLE_RETIRE_MS));
  expect(bus.invoke.mock.calls.some(([name]) => name === "destroy_dock_settings_window")).toBe(
    false
  );
  expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
});

it("creates a fresh Settings host after retirement and waits for its ready acknowledgement", async () => {
  setup();
  fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
  await screen.findByRole("dialog", { name: "Settings" });
  vi.useFakeTimers();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Close settings" })));
  await act(async () => vi.advanceTimersByTimeAsync(SETTINGS_IDLE_RETIRE_MS));
  expect(bus.invoke).toHaveBeenCalledWith("destroy_dock_settings_window", {
    surface: "dock-settings",
  });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }))
  );
  expect(
    bus.invoke.mock.calls.filter(([name]) => name === "prepare_dock_settings_window")
  ).toHaveLength(2);
  await act(async () => {
    for (const callback of bus.ready) callback({ surface: "dock-settings" });
  });
  expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
});

it("resizes an authoring host using its reported scale without stealing focus again", async () => {
  setup("dock-authoring");
  fireEvent.click(screen.getByRole("button", { name: "Open Test Settings" }));
  await screen.findByRole("dialog", { name: "Settings" });
  await waitFor(() =>
    expect(
      bus.invoke.mock.calls.some(
        ([name, value]) => name === "set_dock_settings_window" && value.visible && value.focus
      )
    ).toBe(true)
  );
  await act(async () => {
    for (const callback of [...bus.action])
      callback({
        surface: "dock-authoring",
        type: "settings-layout",
        payload: {
          session: "settings-session",
          width: 432,
          height: 500,
          preview: false,
          webviewScale: 1.25,
        },
      });
  });
  await waitFor(() =>
    expect(bus.invoke).toHaveBeenCalledWith(
      "set_dock_settings_window",
      expect.objectContaining({
        surface: "dock-authoring",
        visible: true,
        focus: false,
        webviewScale: 1.25,
        layout: { headerHeight: 34, logicalWidth: 432, logicalHeight: 500, preview: false },
      })
    )
  );
});
