/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { settingsStore } from "../../persistence/index.js";
import {
  DockEditorApp,
  measureDockEditorContent,
  measureSelectMenuRoom,
} from "./DockEditorApp.jsx";
import { standIn } from "../../testing/standIn.js";

const { action, client } = vi.hoisted(() => ({
  action: vi.fn(),
  client: {
    payload: null,
    action: null,
  },
}));

const PRESETS_PAYLOAD = {
  view: "presets",
  panels: [],
  panelsById: {},
  panelOrder: [],
  controlsByPanelId: {},
  presets: { list: [], activeId: null, dirty: false },
};

vi.mock("./useAccessoryClient.js", () => ({
  useAccessoryClient: () => client,
}));

describe("DockEditorApp window behavior", () => {
  it("routes status actions through the main window and keeps read-only details dismissible", () => {
    client.payload = {
      ...PRESETS_PAYLOAD,
      view: "status",
      statusItems: [
        {
          id: "update",
          kind: "update",
          text: "Update Available",
          details: "Version 1",
          action: "update",
        },
      ],
    };
    render(<DockEditorApp />);
    fireEvent.click(screen.getByRole("button", { name: "View Update Details" }));
    expect(measureDockEditorContent(screen.getByTestId("dock-editor"))).not.toBeNull();
    expect(screen.getAllByText("Status")).toHaveLength(1);
    expect(action).toHaveBeenCalledWith("status-action", { action: "update" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(action).toHaveBeenCalledWith("close-editor");
  });
  it("routes configuration restart to the owning workbench", () => {
    client.payload = {
      ...PRESETS_PAYLOAD,
      view: "status",
      statusItems: [
        {
          id: "configuration-restart",
          kind: "warning",
          text: "Restart Required",
          details: "Configuration saved. Restart PLVS to finish.",
          action: "restart-configuration",
        },
      ],
    };
    render(<DockEditorApp />);
    fireEvent.click(screen.getByRole("button", { name: "Restart PLVS" }));
    expect(action).toHaveBeenCalledWith("status-action", { action: "restart-configuration" });
  });
  it("routes dismissal and measurement reset separately through the owning workbench", () => {
    client.payload = {
      ...PRESETS_PAYLOAD,
      view: "status",
      statusItems: [
        {
          id: "audio-drop",
          kind: "warning",
          text: "Audio Dropped",
          details: "Five chunks dropped.",
          dismissKey: "4",
        },
      ],
    };
    render(<DockEditorApp />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(action).toHaveBeenCalledWith("status-dismiss", { id: "audio-drop", key: "4" });
    fireEvent.click(screen.getByRole("button", { name: "Clear Measurement" }));
    expect(action).toHaveBeenCalledWith("status-clear", { key: "4" });
    expect(action).not.toHaveBeenCalledWith("close-editor");
  });
  beforeEach(() => {
    action.mockClear();
    client.payload = PRESETS_PAYLOAD;
    client.action = action;
  });

  it("routes Mix creation, editing, deletion, and selection from Dock Sources", () => {
    const mix = {
      id: "mix-00112233-4455-6677-8899-aabbccddeeff",
      name: "Playback Mix",
      members: [
        { id: "app-00112233445566778899aabbccddeeff", label: "Player" },
        { id: "app-fedcba98765432100123456789abcdef", label: "Browser" },
      ],
    };
    client.payload = {
      ...PRESETS_PAYLOAD,
      view: "device",
      device: {
        sourceMixes: { supported: true, list: [mix], versions: { [mix.id]: "shown-mix" } },
        captureApplications: [mix.members[0]],
      },
    };
    render(<DockEditorApp />);
    fireEvent.click(screen.getByRole("button", { name: /Mixes/ }));
    expect(screen.getByText("1 Source Unavailable")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add Mix" }));
    expect(action).toHaveBeenCalledWith("open-mix", {});
    fireEvent.click(screen.getByRole("button", { name: "edit Playback Mix" }));
    expect(action).toHaveBeenCalledWith("open-mix", { mixId: mix.id });
    fireEvent.click(screen.getByRole("button", { name: "delete Playback Mix" }));
    const deletion = { mixId: mix.id, version: "shown-mix" };
    expect(action).not.toHaveBeenCalledWith("delete-mix", deletion);
    fireEvent.click(screen.getByRole("button", { name: "confirm delete Playback Mix" }));
    expect(action).toHaveBeenCalledWith("delete-mix", deletion);
    fireEvent.click(screen.getByRole("button", { name: mix.name }));
    expect(action).toHaveBeenCalledWith("select-device", { deviceId: mix.id });
  });

  it("routes Preset export and Sharesets browsing to the owning window", () => {
    client.payload = {
      ...PRESETS_PAYLOAD,
      presets: { ...PRESETS_PAYLOAD.presets, list: [{ id: "p1", name: "Studio" }] },
    };
    render(<DockEditorApp />);
    fireEvent.click(screen.getByRole("button", { name: "Export preset Studio" }));
    expect(action).toHaveBeenCalledWith("export-preset", { presetId: "p1" });
    fireEvent.click(screen.getByRole("button", { name: "browse presets on sharesets" }));
    expect(action).toHaveBeenCalledWith("browse-sharesets", { category: "presets" });
  });

  it("keeps Dock Sources open while choosing a layout from its nested popup", () => {
    client.payload = {
      ...PRESETS_PAYLOAD,
      view: "device",
      device: {
        safeAudioDeviceId: "default",
        sourceChannels: {
          channelCount: 8,
          layoutId: "7.1",
          roles: ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"],
          locked: false,
          canReset: false,
          expanded: true,
        },
      },
    };
    render(<DockEditorApp />);
    fireEvent.click(screen.getByRole("button", { name: "Channel layout: 8ch · 7.1" }));
    const layout = screen.getByRole("button", { name: "7.1 Wide" });
    fireEvent.pointerDown(layout);
    fireEvent.click(layout);
    expect(action).toHaveBeenCalledWith("source-channels", {
      deviceId: "default",
      channelCount: 8,
      layoutId: "7.1-wide",
    });
    expect(action).not.toHaveBeenCalledWith("close-editor");
  });

  it("closes when the accessory window loses focus", async () => {
    render(<DockEditorApp />);

    fireEvent(window, new Event("blur"));

    await waitFor(() =>
      expect(action).toHaveBeenCalledWith("close-editor", { view: "presets", reason: "blur" })
    );
  });

  it("closes when a transparent viewport remainder is clicked", () => {
    render(<DockEditorApp />);

    fireEvent.pointerDown(document.body);

    expect(action).toHaveBeenCalledWith("close-editor");
  });

  it("keeps Panels open when dismissing its portalled reset confirmation", () => {
    client.payload = { ...PRESETS_PAYLOAD, view: "modules" };
    render(<DockEditorApp />);
    const trigger = screen.getByRole("button", { name: "Reset layout" });

    fireEvent.click(trigger);
    const cancel = within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" });
    fireEvent.pointerDown(cancel);
    fireEvent.pointerUp(cancel);
    fireEvent.click(cancel);
    expect(screen.queryByRole("alertdialog")).toBeNull();

    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(action).not.toHaveBeenCalledWith("close-editor");
    expect(action).not.toHaveBeenCalledWith("reset-modules");

    fireEvent.click(trigger);
    const confirm = within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Reset Layout",
    });
    fireEvent.pointerDown(confirm);
    fireEvent.pointerUp(confirm);
    fireEvent.click(confirm);
    expect(action).toHaveBeenCalledWith("reset-modules");
    expect(action).not.toHaveBeenCalledWith("close-editor");
  });

  it.each(["top", "bottom"])("dims only the Panels menu on the %s Dock", (edge) => {
    client.payload = { ...PRESETS_PAYLOAD, view: "modules", edge };
    render(<DockEditorApp />);
    const editor = screen.getByTestId("dock-editor");
    fireEvent.click(screen.getByRole("button", { name: "Reset layout" }));

    expect(editor.querySelector('[data-modal-backdrop-scope="panel"]')).toBeTruthy();
    expect(document.querySelector('[data-modal-backdrop-scope="viewport"]')).toBeNull();
    expect(editor.contains(screen.getByRole("alertdialog"))).toBe(false);
  });

  it("resizes a short Panels window to fit the reset confirmation and shrinks it on cancel", async () => {
    client.payload = { ...PRESETS_PAYLOAD, view: "modules" };
    render(<DockEditorApp />);
    const trigger = screen.getByRole("button", { name: "Reset layout" });
    fireEvent.click(trigger);
    const dialog = screen.getByRole("alertdialog");
    Object.defineProperties(dialog, {
      scrollHeight: { value: 128 },
      scrollWidth: { value: 240 },
    });
    await waitFor(() =>
      expect(action).toHaveBeenLastCalledWith("resize-editor", {
        view: "modules",
        width: 272,
        height: 162,
      })
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(action).toHaveBeenLastCalledWith("resize-editor", {
        view: "modules",
        width: 2,
        height: 2,
      })
    );
  });

  it("keeps the editor open when interacting with a floating settings selector", () => {
    client.payload = {
      ...PRESETS_PAYLOAD,
      view: "module:levelMeter",
      panelsById: { levelMeter: { id: "levelMeter", moduleId: "levelMeter" } },
      panelOrder: ["levelMeter"],
      controlsByPanelId: {
        levelMeter: { levelMeterMode: "peak", readout: "live", showLabels: true },
      },
    };
    render(<DockEditorApp />);
    const trigger = screen.getByRole("combobox", { name: "level meter mode" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const option = screen.getByRole("option", { name: "Momentary" });
    fireEvent.pointerDown(option);
    expect(action).not.toHaveBeenCalledWith("close-editor");
    fireEvent.keyDown(option, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(action).not.toHaveBeenCalledWith("close-editor");
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(action).toHaveBeenCalledWith("close-editor");
  });

  it.each([
    ["Top", "set-edge", { edge: "top" }],
    ["Off", "restore-window", undefined],
  ])(
    "dispatches Dock %s on pointer selection without closing the editor first",
    (label, type, payload) => {
      client.payload = { ...PRESETS_PAYLOAD, view: "views", edge: "bottom" };
      render(<DockEditorApp />);
      fireEvent.keyDown(screen.getByRole("combobox", { name: "Dock position" }), {
        key: "ArrowDown",
      });
      const option = screen.getByRole("option", { name: label });
      fireEvent.pointerDown(option);
      fireEvent.pointerUp(option);
      fireEvent.click(option);
      expect(action).not.toHaveBeenCalledWith("close-editor");
      if (payload) expect(action).toHaveBeenCalledWith(type, payload);
      else expect(action).toHaveBeenCalledWith(type);
    }
  );

  it("does not close on focus loss during an active editor drag", () => {
    render(<DockEditorApp />);
    const editor = screen.getByTestId("dock-editor");

    fireEvent.pointerDown(editor);
    fireEvent(window, new Event("blur"));
    fireEvent.pointerUp(window);

    expect(action).not.toHaveBeenCalledWith("close-editor");
  });

  it("measures intrinsic content instead of an expanded scroll viewport", () => {
    render(<DockEditorApp />);
    const root = screen.getByTestId("dock-editor");
    const shell = root.querySelector("[data-dock-editor-shell]");
    const scroll = root.querySelector("[data-dock-editor-scroll]");
    const content = root.querySelector("[data-dock-editor-content]");
    const header = shell.querySelector("header");
    Object.defineProperties(root, { scrollWidth: { configurable: true, value: 238 } });
    Object.defineProperties(shell, { scrollWidth: { configurable: true, value: 238 } });
    Object.defineProperties(scroll, { scrollHeight: { configurable: true, value: 640 } });
    Object.defineProperties(content, {
      scrollWidth: { configurable: true, value: 238 },
      scrollHeight: { configurable: true, value: 129 },
    });
    Object.defineProperties(header, { offsetHeight: { configurable: true, value: 40 } });

    expect(measureDockEditorContent(root)).toEqual({ width: 240, height: 171 });
  });

  it("includes settings surface padding in its intrinsic height", () => {
    client.payload = {
      ...PRESETS_PAYLOAD,
      view: "module:levelMeter",
      panelsById: { levelMeter: { id: "levelMeter", moduleId: "levelMeter" } },
      panelOrder: ["levelMeter"],
      controlsByPanelId: {
        levelMeter: { levelMeterMode: "peak", readout: "live", showLabels: true },
      },
    };
    render(<DockEditorApp />);
    const root = screen.getByTestId("dock-editor");
    const shell = root.querySelector("[data-dock-editor-shell]");
    const content = root.querySelector("[data-dock-editor-content]");
    const header = shell.querySelector("header");
    root.style.paddingTop = "4px";
    root.style.paddingBottom = "4px";
    root.style.borderTopWidth = "1px";
    root.style.borderBottomWidth = "1px";
    root.style.borderTopStyle = "solid";
    root.style.borderBottomStyle = "solid";
    Object.defineProperties(root, { scrollWidth: { configurable: true, value: 190 } });
    Object.defineProperties(shell, { scrollWidth: { configurable: true, value: 190 } });
    Object.defineProperties(content, {
      scrollWidth: { configurable: true, value: 190 },
      scrollHeight: { configurable: true, value: 80 },
    });
    Object.defineProperties(header, { offsetHeight: { configurable: true, value: 28 } });

    expect(measureDockEditorContent(root)).toEqual({ width: 192, height: 118 });
  });

  it.each([
    ["top", 348],
    ["bottom", 360],
  ])("keeps room for select menus on the far side of a %s Dock", async (edge, room) => {
    // jsdom has none, and an open select scrolls its selected option into view.
    HTMLElement.prototype.scrollIntoView = vi.fn();
    client.payload = {
      ...PRESETS_PAYLOAD,
      edge,
      view: "module:levelMeter",
      panelsById: { levelMeter: { id: "levelMeter", moduleId: "levelMeter" } },
      panelOrder: ["levelMeter"],
      controlsByPanelId: {
        levelMeter: { levelMeterMode: "peak", readout: "live", showLabels: true },
      },
    };
    render(<DockEditorApp />);
    const root = screen.getByTestId("dock-editor");
    const rect = (top, bottom) => standIn({ top, bottom, left: 0, right: 200, width: 200 });
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(rect(0, 120));
    for (const trigger of screen.getAllByRole("combobox")) {
      vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(rect(40, 68));
    }

    // The tallest menu is 24rem = 384, plus a 16 margin; 52 is free below the triggers, 40 above.
    expect(measureSelectMenuRoom(root, edge)).toBe(room);

    // Opening a menu must not ask for another window size: a resize would close it again.
    const resizes = () => action.mock.calls.filter(([type]) => type === "resize-editor").length;
    const nextFrame = () =>
      act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
    await waitFor(() => expect(resizes()).toBeGreaterThan(0));
    await nextFrame();
    const settled = resizes();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "level meter mode" }), {
      key: "ArrowDown",
    });
    expect(screen.getByRole("listbox")).toBeTruthy();
    await nextFrame();
    expect(resizes()).toBe(settled);
  });

  it("keeps no menu room for an editor without selects", () => {
    render(<DockEditorApp />);

    expect(measureSelectMenuRoom(screen.getByTestId("dock-editor"), "bottom")).toBe(0);
  });

  it("publishes intrinsic size again when the same editor is reopened", async () => {
    const { rerender } = render(<DockEditorApp />);
    await waitFor(() =>
      expect(action.mock.calls.filter(([type]) => type === "resize-editor")).toHaveLength(1)
    );

    client.payload = { ...PRESETS_PAYLOAD, view: null };
    rerender(<DockEditorApp />);
    client.payload = PRESETS_PAYLOAD;
    rerender(<DockEditorApp />);

    await waitFor(() =>
      expect(action.mock.calls.filter(([type]) => type === "resize-editor")).toHaveLength(2)
    );
    // Target reports may follow on the next frame; the size report is what matters here.
    expect(action.mock.calls.filter(([type]) => type === "resize-editor").at(-1)).toEqual([
      "resize-editor",
      expect.objectContaining({ view: "presets" }),
    ]);
  });

  it("publishes the initial size even when a hidden webview receives no animation frame", () => {
    const animationFrame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);

    render(<DockEditorApp />);

    expect(action).toHaveBeenCalledWith(
      "resize-editor",
      expect.objectContaining({ view: "presets" })
    );
    animationFrame.mockRestore();
  });

  it("publishes size for a replacement editor even when its dimensions match", () => {
    const { rerender } = render(<DockEditorApp />);
    action.mockClear();

    client.payload = { ...PRESETS_PAYLOAD, view: "modules" };
    rerender(<DockEditorApp />);

    expect(action).toHaveBeenCalledWith(
      "resize-editor",
      expect.objectContaining({ view: "modules" })
    );
  });

  it("renders loudness module settings without a host LoudnessProfileProvider", () => {
    client.payload = {
      ...PRESETS_PAYLOAD,
      view: "module:loudness",
      panelsById: { loudness: { id: "loudness", moduleId: "loudness" } },
      panelOrder: ["loudness"],
      controlsByPanelId: {
        loudness: {
          showReadouts: true,
          loudnessHistoryVisibleLayerIds: ["short"],
          loudnessYMinDb: -36,
          loudnessYMaxDb: -6,
        },
      },
    };

    render(<DockEditorApp />);

    expect(screen.getByText("Loudness Range")).toBeTruthy();
  });

  it("leaves Loudness Profile seeding to the main window on a cold store", async () => {
    settingsStore.reset();
    client.payload = {
      ...PRESETS_PAYLOAD,
      view: "module:loudness",
      panelsById: { loudness: { id: "loudness", moduleId: "loudness" } },
      panelOrder: ["loudness"],
      controlsByPanelId: { loudness: { loudnessHistoryVisibleLayerIds: ["short"] } },
    };

    render(<DockEditorApp />);
    await act(async () => {});

    expect(settingsStore.read().loudnessProfiles).toBeUndefined();
  });

  it("routes Loudness Profile switching and management through the main window", () => {
    client.payload = {
      ...PRESETS_PAYLOAD,
      view: "loudness-profile",
      loudnessProfile: {
        active: "off",
        profiles: [
          { id: "a", name: "Broadcast" },
          { id: "b", name: "Streaming" },
        ],
        draftBlocksLibraryActions: false,
      },
    };

    render(<DockEditorApp />);

    expect(screen.getByText("Loudness Profile")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add Loudness Profile" }));
    expect(action).toHaveBeenCalledWith("create-loudness-profile");
    fireEvent.click(screen.getByRole("button", { name: "Edit Broadcast rules" }));
    expect(action).toHaveBeenCalledWith("edit-loudness-profile", { profileId: "a" });
    fireEvent.click(screen.getByRole("button", { name: "Export Broadcast" }));
    expect(action).toHaveBeenCalledWith("export-loudness-profile", { profileId: "a" });

    fireEvent.click(screen.getByRole("button", { name: "Use Streaming" }));
    expect(action).toHaveBeenCalledWith("select-loudness-profile", { selection: "profile:b" });

    fireEvent.click(screen.getByRole("button", { name: "Use no Loudness Profile" }));
    expect(action).toHaveBeenCalledWith("select-loudness-profile", { selection: "off" });
  });

  it("forwards module row hover to the main dock window", () => {
    client.payload = {
      ...PRESETS_PAYLOAD,
      view: "modules",
      panels: [{ id: "spectrum", moduleId: "spectrum" }],
      panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
      panelOrder: ["spectrum"],
    };

    render(<DockEditorApp />);
    const row = screen.getByTestId("dock-panel-row-spectrum");
    fireEvent.mouseEnter(row);
    fireEvent.mouseLeave(row);

    expect(action).toHaveBeenCalledWith("hover-module", { panelId: "spectrum" });
    expect(action).toHaveBeenCalledWith("hover-module", { panelId: null });
  });
});
