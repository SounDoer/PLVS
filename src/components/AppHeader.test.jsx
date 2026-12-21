/** @vitest-environment jsdom */
import { hoverForTip } from "@/testing/dwell.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";

import { PanelSettingsMenu } from "./PanelSettingsMenu.jsx";
import { DEFAULT_PANEL_CONTROLS } from "../lib/panelControls.js";
import { AppHeader } from "./AppHeader.jsx";
import { useToolbarMenuNavigation } from "../uiNavigation/useToolbarMenuNavigation.js";
import { buildAppStatusItems } from "../lib/appStatus.js";

vi.mock("../workspace/WorkspaceToolbar.jsx", () => ({
  ModulesPopoverContent: () => (
    <div>
      <p>Panels</p>
      <p>Mock modules menu</p>
    </div>
  ),
}));

const NOOP_PRESETS = {
  list: [],
  activeId: null,
  save: () => {},
  apply: () => {},
  update: () => {},
  rename: () => {},
  remove: () => {},
};

function renderHeader(overrides = {}) {
  const props = {
    autoHideControls: false,
    onPointerEnter: vi.fn(),
    onPointerLeave: vi.fn(),
    onPointerDown: vi.fn(),
    onPointerUp: vi.fn(),
    onPointerCancel: vi.fn(),
    sourceTransportState: {
      chromeState: "ready",
      sourceLabel: "LIVE",
      statusLabel: "Ready",
      actionLabel: "START",
      actionKind: "start-live",
      primaryActionDisabled: false,
    },
    notice: null,
    sourceMode: "live",
    onSourceModeChange: vi.fn(),
    onSourceTransportAction: vi.fn(),
    onClear: vi.fn(),
    clearDisabled: false,
    isTauriApp: true,
    audioDevices: [
      { id: "out-1", label: "Speakers (Realtek USB Audio)" },
      { id: "in-1", label: "Microphone (USB Interface)" },
    ],
    audioOutputs: [{ id: "out-1", label: "Speakers (Realtek USB Audio)" }],
    audioInputs: [{ id: "in-1", label: "Microphone (USB Interface)" }],
    safeAudioDeviceId: "default",
    setCaptureDeviceId: vi.fn(),
    holdFocusControls: vi.fn(),
    focusView: { autoHideControls: false, compactPanels: false, borderless: false },
    focusViewActive: false,
    pinned: false,
    setPinned: vi.fn(),
    setAutoHideControls: vi.fn(),
    setCompactPanels: vi.fn(),
    setBorderless: vi.fn(),
    surfaceOpacity: 100,
    setSurfaceOpacity: vi.fn(),
    glassEnabled: false,
    setGlassEnabled: vi.fn(),
    presets: NOOP_PRESETS,
    setSettingsOpen: vi.fn(),
    loudnessProfile: undefined,
    loudnessProfileStats: undefined,
    onRefreshSources: undefined,
    showDock: undefined,
    dockEdge: undefined,
    onDockChange: undefined,
    dockDisabled: undefined,
    ...overrides,
  };

  return { ...render(<HeaderWithMenus {...props} />), props };
}

/**
 * The header with the real menu state its parent owns in the app.
 * @param {any} props
 */
function HeaderWithMenus({ holdFocusControls = vi.fn(), onRefreshSources, ...props }) {
  const [channelsExpanded, setChannelsExpanded] = useState(false);
  const toolbarMenu = useToolbarMenuNavigation({
    docked: false,
    settingsOpen: false,
    sourcesAvailable: true,
    statusAvailable: true,
    autoHideControls: props.autoHideControls,
    controlsVisible: true,
    holdControls: holdFocusControls,
    refreshSources: onRefreshSources,
    openDockMenu: async () => {},
  });
  return (
    <AppHeader
      {...props}
      onSourceSelectorOpenChange={holdFocusControls}
      openMenu={toolbarMenu.openMenu}
      onMenuOpenChange={toolbarMenu.changeMenu}
      sourceChannels={
        props.sourceChannels && { ...props.sourceChannels, expanded: channelsExpanded }
      }
      onStatusAction={(action) => {
        if (action === "channels") {
          setChannelsExpanded(true);
          toolbarMenu.changeMenu("sources", true);
        }
      }}
    />
  );
}

describe("AppHeader", () => {
  beforeEach(() => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue("Win32");
  });

  it("holds the auto-hidden toolbar until the source selector closes", () => {
    const holdFocusControls = vi.fn();
    renderHeader({ autoHideControls: true, holdFocusControls });
    fireEvent.click(screen.getByRole("button", { name: "Source: LIVE" }));
    expect(holdFocusControls).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "FILE" }));
    expect(holdFocusControls).toHaveBeenLastCalledWith(false);
  });

  it("renders the source transport cluster and toolbar actions", () => {
    renderHeader();

    const sourceButton = screen.getByRole("button", { name: "Source: LIVE" });
    expect(sourceButton).toBeTruthy();
    expect(screen.getByText("Ready")).toBeTruthy();
    expect(screen.getByRole("button", { name: "START" })).toBeTruthy();

    expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sources" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Panels" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Views" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Presets" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Loudness Profile" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
  });

  it("renders an error transport notice with tooltip text", () => {
    renderHeader({
      notice: {
        kind: "error",
        text: "Error: Audio unavailable",
        details: "audio_start: device unavailable",
      },
    });

    const notice = screen.getByText("Error: Audio unavailable");

    expect(notice.title).toBe("");
    hoverForTip(notice);
    expect(screen.getByRole("tooltip").textContent).toBe("audio_start: device unavailable");
  });

  it("renders a guard transport notice", () => {
    renderHeader({ notice: { kind: "guard", text: "File analysis already in progress" } });

    expect(screen.getByText("File analysis already in progress")).toBeTruthy();
  });

  it("uses the short Sources copy and formatted device rows", () => {
    renderHeader();

    const sourcesButton = screen.getByRole("button", { name: "Sources" });
    fireEvent.click(sourcesButton);

    expect(screen.getByText("Sources")).toBeTruthy();
    expect(screen.queryByText("Audio Device")).toBeNull();
    expect(screen.getByRole("button", { name: "Automatic" })).toBeTruthy();
    expect(screen.queryByText("(default system output)")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Output/ }));
    const speakers = screen.getByRole("button", { name: "Speakers (Realtek USB Audio)" });
    expect(speakers).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Input/ }));
    expect(screen.getByRole("button", { name: "Microphone (USB Interface)" })).toBeTruthy();
    expect(within(speakers).getByText("Speakers")).toBeTruthy();
    expect(within(speakers).getByText("Realtek USB Audio")).toBeTruthy();
  });

  it("keeps Sources open and focused on Channels after Status closes", async () => {
    renderHeader({
      statusItems: buildAppStatusItems({ layoutUnknown: true }),
      sourceChannels: {
        channelCount: 3,
        roles: ["L", "R", "generic"],
        layoutId: null,
        locked: false,
        canReset: false,
        onLayout: vi.fn(),
        onRole: vi.fn(),
        onReset: vi.fn(),
        onExpandedChange: vi.fn(),
      },
    });

    const status = screen.getByRole("button", { name: "status: Channel Layout Unknown" });
    status.focus();
    fireEvent.click(status);
    const action = screen.getByRole("button", { name: "Open Channels" });
    action.focus();
    fireEvent.click(action);
    expect(screen.getByText("Sources")).toBeTruthy();

    // Radix restores focus on a timer after the outgoing popover unmounts.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByRole("region", { name: "status details" })).toBeNull();
    const channels = screen.getByRole("button", { name: "Channels", expanded: true });
    expect(document.activeElement).toBe(channels);
    expect(screen.getByRole("combobox", { name: "channel 3 role" })).toBeTruthy();
  });

  it("lists running applications and refreshes sources when the picker opens", () => {
    const onRefreshSources = vi.fn();
    const setCaptureDeviceId = vi.fn();
    renderHeader({
      captureApplications: [
        {
          id: "app-00112233445566778899aabbccddeeff",
          label: "VLC",
          processId: 4321,
          windowTitle: "reference.wav - VLC",
        },
      ],
      onRefreshSources,
      setCaptureDeviceId,
    });

    fireEvent.click(screen.getByRole("button", { name: "Sources" }));
    expect(onRefreshSources).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: /^Applications/ }));
    const application = screen.getByRole("button", { name: "VLC application audio" });
    expect(within(application).getByText("VLC")).toBeTruthy();
    expect(within(application).queryByText("reference.wav - VLC")).toBeNull();
    fireEvent.click(application);
    expect(setCaptureDeviceId).toHaveBeenCalledWith("app-00112233445566778899aabbccddeeff");
  });

  it("starts every source group collapsed and expands them independently", () => {
    renderHeader({
      captureApplications: [
        {
          id: "app-00112233445566778899aabbccddeeff",
          label: "VLC",
          windowTitle: "reference.wav - VLC",
        },
      ],
    });

    fireEvent.click(screen.getByRole("button", { name: "Sources" }));

    const output = screen.getByRole("button", { name: /^Output/ });
    const input = screen.getByRole("button", { name: /^Input/ });
    const applications = screen.getByRole("button", { name: /^Applications/ });
    expect(output.getAttribute("aria-expanded")).toBe("false");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(applications.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(input);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(output.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(output);
    expect(output.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-expanded")).toBe("true");
  });

  it("summarizes the selected application without opening its group", () => {
    const applicationId = "app-00112233445566778899aabbccddeeff";
    renderHeader({
      safeAudioDeviceId: applicationId,
      captureApplications: [
        {
          id: applicationId,
          label: "VLC",
          windowTitle: "reference.wav - VLC",
        },
      ],
    });

    fireEvent.click(screen.getByRole("button", { name: "Sources" }));

    const applications = screen.getByRole("button", { name: /^Applications/ });
    expect(applications.getAttribute("aria-expanded")).toBe("false");
    expect(applications.textContent).toContain("VLC");
    expect(applications.textContent).not.toContain("VLC Selected");
    expect(applications.textContent).toContain(", selected");
    expect(screen.queryByRole("button", { name: "VLC application audio" })).toBeNull();
    fireEvent.click(applications);
    expect(screen.getByRole("button", { name: "VLC application audio" })).toBeTruthy();
  });

  it("keeps the Sources heading and Automatic row outside one bounded scroll area", () => {
    renderHeader();
    fireEvent.click(screen.getByRole("button", { name: "Sources" }));

    const content = document.querySelector('[data-slot="popover-content"]');
    const scrollArea = content.querySelector("[data-source-scroll]");

    expect(scrollArea.contains(screen.getByText("Sources"))).toBe(false);
    expect(scrollArea.contains(screen.getByRole("button", { name: "Automatic" }))).toBe(false);
  });

  it("keeps Automatic unselected when the requested application is unavailable", () => {
    renderHeader({ safeAudioDeviceId: "app-00112233445566778899aabbccddeeff" });
    fireEvent.click(screen.getByRole("button", { name: "Sources" }));
    expect(screen.getByText("Selected Application Unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Automatic" }).hasAttribute("aria-current")).toBe(
      false
    );
  });

  it("keeps collapsed source rows in layout so expanding a group cannot change the width", () => {
    renderHeader({
      captureApplications: [
        {
          id: "app-00112233445566778899aabbccddeeff",
          label: "Example Application",
          windowTitle: "A much longer application window title",
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Sources" }));

    const applications = screen.getByRole("button", { name: /^Applications/ });
    const applicationRows = document.getElementById(applications.getAttribute("aria-controls"));
    expect(applications.getAttribute("aria-expanded")).toBe("false");
    expect(applicationRows.hasAttribute("hidden")).toBe(false);
    expect(applicationRows.getAttribute("aria-hidden")).toBe("true");
    expect(applicationRows.hasAttribute("inert")).toBe(true);

    expect(applicationRows.textContent).toContain("Example Application");

    fireEvent.click(applications);
    expect(applicationRows.hasAttribute("aria-hidden")).toBe(false);
    expect(applicationRows.hasAttribute("inert")).toBe(false);
  });

  it("seats Loudness Profile between Sources and Panels", () => {
    const { container } = renderHeader();
    const buttons = within(container.querySelector("header"))
      .getAllByRole("button")
      .map((button) => button.ariaLabel);

    expect(buttons.indexOf("Sources")).toBeLessThan(buttons.indexOf("Loudness Profile"));
    expect(buttons.indexOf("Loudness Profile")).toBeLessThan(buttons.indexOf("Panels"));
  });

  it("orders Views before Presets without highlighting active configuration", () => {
    const { container } = renderHeader({ focusViewActive: true });
    const toolbar = container.querySelector("header");
    const buttons = within(toolbar)
      .getAllByRole("button")
      .map((button) => button.ariaLabel);

    expect(buttons.indexOf("Views")).toBeLessThan(buttons.indexOf("Presets"));
  });

  it("dismisses panel settings on a bare app header press without waiting for click", () => {
    const { container, props } = renderHeader();
    const header = container.querySelector("header");
    const onChange = vi.fn();
    render(
      <PanelSettingsMenu
        activeTab="levelMeter"
        panelTitle="Meter settings"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onChange}
        onPanelControlsReset={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Panel settings" }));
    const title = screen.getByRole("heading", { name: "Meter settings" });
    fireEvent.pointerDown(title, { button: 0 });
    fireEvent.pointerDown(header, { button: 2 });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Panels" }), { button: 0 });
    expect(title.isConnected).toBe(true);
    props.onPointerDown.mockClear();
    fireEvent.pointerDown(header, { button: 0 });
    expect(title.isConnected).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(props.onPointerDown).toHaveBeenCalledOnce();
  });

  it("dismisses a toolbar menu on header press even when native dragging consumes the click", () => {
    const { container, props } = renderHeader();
    fireEvent.click(screen.getByRole("button", { name: "Panels" }));
    fireEvent.pointerDown(screen.getByText("Mock modules menu"), { button: 0 });
    expect(screen.getByText("Mock modules menu")).toBeTruthy();
    props.onPointerDown.mockClear();
    fireEvent.pointerDown(container.querySelector("header"), { button: 0 });
    expect(screen.queryByText("Mock modules menu")).toBeNull();
    expect(props.onPointerDown).toHaveBeenCalledTimes(1);
  });

  it("renders Modules and Presets popovers from toolbar triggers", () => {
    renderHeader();

    fireEvent.click(screen.getByRole("button", { name: "Panels" }));
    expect(screen.getByText("Panels")).toBeTruthy();
    expect(screen.getByText("Mock modules menu")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Presets" }));
    expect(screen.getByPlaceholderText("Name your first preset")).toBeTruthy();
  });

  it("names every toolbar control as a pointer target", () => {
    const { container } = renderHeader();
    const names = [...container.querySelectorAll("[data-ui-target]")].map((element) =>
      element.getAttribute("data-ui-target")
    );
    expect(names).toEqual(
      expect.arrayContaining([
        "toolbar:transport",
        "toolbar:clear",
        "toolbar:sources",
        "toolbar:loudness-profile",
        "toolbar:panels",
        "toolbar:views",
        "toolbar:presets",
        "toolbar:settings",
      ])
    );
  });

  it("holds auto-hidden controls while toolbar popovers are open", () => {
    const holdFocusControls = vi.fn();
    renderHeader({ autoHideControls: true, holdFocusControls });

    fireEvent.click(screen.getByRole("button", { name: "Panels" }));
    fireEvent.click(screen.getByRole("button", { name: "Views" }));
    fireEvent.click(screen.getByRole("button", { name: "Presets" }));

    expect(holdFocusControls).toHaveBeenCalledWith(true);
    expect(holdFocusControls.mock.calls.filter(([open]) => open === true)).toHaveLength(3);
  });

  it("marks every toolbar popover trigger persistently open, not just on hover", () => {
    renderHeader({
      loudnessProfile: {
        active: "off",
        document: null,
        profiles: [],
        draftBlocksLibraryActions: false,
        selectOff: vi.fn(),
        beginCreate: vi.fn(),
      },
    });

    for (const name of ["Sources", "Loudness Profile", "Panels", "Views", "Presets"]) {
      const button = screen.getByRole("button", { name });

      const trigger = button.closest('[data-slot="popover-trigger"]');

      expect(trigger.getAttribute("data-state")).toBe("closed");

      fireEvent.click(button);
      expect(trigger.getAttribute("data-state")).toBe("open");
    }
  });

  it("moves pin control into the Views popover", () => {
    renderHeader();

    expect(screen.queryByRole("button", { name: /pin/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Views" }));

    expect(screen.getByRole("switch", { name: "Always on Top" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Auto-hide Controls" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Hide Panel Headers" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Hide Window Frame" })).toBeTruthy();
  });

  it("replaces Sources with the File Dialogue Detection toggle", () => {
    const onToggleFileDialogueDetection = vi.fn();
    const { rerender, props } = renderHeader({ sourceMode: "file", onToggleFileDialogueDetection });
    const toggle = screen.getByRole("button", { name: "dialogue detection", pressed: false });
    expect(screen.queryByRole("button", { name: "Sources" })).toBeNull();
    fireEvent.click(toggle);
    expect(onToggleFileDialogueDetection).toHaveBeenCalledOnce();
    rerender(<HeaderWithMenus {...props} fileDialogueDetection />);
    expect(screen.getByRole("button", { name: "dialogue detection", pressed: true })).toBe(toggle);
  });
});
