/** @vitest-environment jsdom */
import { hoverForTip, tabForTip } from "@/testing/dwell.js";
import { useState } from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { SettingsPanel } from "./SettingsPanel.jsx";
import { BUILTIN_THEMES_V2 } from "../theme/builtinThemesV2.js";
import { BlockingEditorsProvider } from "../hooks/BlockingEditorsContext.jsx";
import { UiNavigationProvider, useUiNavigation } from "../uiNavigation/UiNavigationContext.jsx";
import { DEFAULT_KEYBOARD_SHORTCUTS } from "../data/keyboardShortcutActions.js";
import {
  MCP_SETUP_COPY_TARGET,
  SETTINGS_SURFACE_CONTROLS,
} from "../agentControl/settingsSurfaceCatalog.js";
import * as displayHooks from "../hardwareDisplay/useHardwareDisplay.js";
import { describeHardwareDisplayStatus } from "../hardwareDisplay/hardwareDisplay.js";
import { recordMcpUsage, resetMcpUsage } from "../agentControl/mcpUsage.js";

const CUSTOM_THEME = {
  ...structuredClone(BUILTIN_THEMES_V2["plvs-dark"]),
  id: "custom-1",
  name: "Custom Theme",
};
const CUSTOM_THEME_OPTION = { id: CUSTOM_THEME.id, label: CUSTOM_THEME.name, theme: CUSTOM_THEME };

it("puts Quick Tour beside Feedback in the internal footer row", () => {
  const onOpenQuickTour = vi.fn();
  render(<SettingsPanel {...BASE_PROPS} appVersion="0.23.4" onOpenQuickTour={onOpenQuickTour} />);
  const button = screen.getByRole("button", { name: "Quick Tour" });
  expect(button.previousElementSibling).toBeNull();
  expect(button.nextElementSibling.textContent).toBe("Feedback");
  fireEvent.click(button);
  expect(onOpenQuickTour).toHaveBeenCalledOnce();
});

beforeEach(() => {
  window.matchMedia = vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

const BASE_PROPS = {
  settingsOpen: true,
  setSettingsOpen: vi.fn(),
  appearance: "system",
  setAppearanceMode: vi.fn(),
  interfaceSize: "default",
  setInterfaceSize: vi.fn(),
  fixedThemeSelectValue: "",
  setFixedThemeIdFromPicker: vi.fn(),
  appVersion: undefined,
  latestVersion: undefined,
  releaseUrl: undefined,
};

function hexToRgb(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
}

describe("SettingsPanel", () => {
  it("offers a retry next to an unavailable Open at Login setting", () => {
    const retryAutostart = vi.fn();
    const { rerender } = render(
      <SettingsPanel
        {...BASE_PROPS}
        autostartReady={false}
        autostartError="Could not refresh Open at Login."
        retryAutostart={retryAutostart}
      />
    );

    expect(screen.getByRole("switch", { name: /open at login/i }).hasAttribute("disabled")).toBe(
      true
    );
    expect(screen.getByText("Could not refresh Open at Login.").getAttribute("role")).toBe(
      "status"
    );
    fireEvent.click(screen.getByRole("button", { name: "retry open at login" }));
    expect(retryAutostart).toHaveBeenCalledOnce();
    rerender(<SettingsPanel {...BASE_PROPS} autostartReady retryAutostart={retryAutostart} />);
    expect(screen.queryByRole("button", { name: "retry open at login" })).toBeNull();
  });

  it("focuses the version/update feedback for a tray section request, including repeated requests", async () => {
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const { rerender } = render(
      <SettingsPanel {...BASE_PROPS} appVersion="0.23.3" sectionRequest={{ section: "about" }} />
    );
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("data-settings-section-id")).toBe("about");
    });
    expect(scroll).toHaveBeenCalled();
    const calls = scroll.mock.calls.length;
    rerender(
      <SettingsPanel {...BASE_PROPS} appVersion="0.23.3" sectionRequest={{ section: "about" }} />
    );
    await waitFor(() => expect(scroll.mock.calls.length).toBeGreaterThan(calls));
    scroll.mockRestore();
  });

  it("waits for version information before focusing a pending update section request", async () => {
    const sectionRequest = { section: "about" };
    const { rerender } = render(<SettingsPanel {...BASE_PROPS} sectionRequest={sectionRequest} />);
    rerender(<SettingsPanel {...BASE_PROPS} appVersion="0.23.3" sectionRequest={sectionRequest} />);
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("data-settings-section-id")).toBe("about");
    });
  });

  it("opens Sharesets categories without changing appearance and hides Theme browsing in system mode", () => {
    const openExternalUrl = vi.fn();
    const setAppearanceMode = vi.fn();
    const props = { ...BASE_PROPS, appVersion: "0.19.2", openExternalUrl, setAppearanceMode };
    const { rerender } = render(<SettingsPanel {...props} appearance="fixed" />);
    fireEvent.click(screen.getByRole("button", { name: "browse themes on sharesets" }));
    expect(openExternalUrl).toHaveBeenLastCalledWith("https://plvs.soundoer.com/sharesets/themes/");
    expect(setAppearanceMode).not.toHaveBeenCalled();
    rerender(<SettingsPanel {...props} appearance="system" />);
    expect(screen.queryByRole("button", { name: "browse themes on sharesets" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sharesets" }));
    expect(openExternalUrl).toHaveBeenLastCalledWith("https://plvs.soundoer.com/sharesets/");
  });

  it("marks every public destination with a stable semantic section ID", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appVersion="0.18.2"
        agentControlStatus={{
          supported: true,
          enabled: true,
          listening: true,
          cliInstalled: true,
          message: "Agent Control is ready.",
        }}
      />
    );

    expect(
      Array.from(document.querySelectorAll("[data-settings-section-id]")).map((section) =>
        section.getAttribute("data-settings-section-id")
      )
    ).toEqual([
      "behavior",
      "appearance",
      "shortcuts",
      "analysis",
      "agent-control",
      "transfer",
      "about",
      "hardware-display",
    ]);
  });

  it("shows the selected display's link state inside the Device row", () => {
    const displayId = "94:A9:90:F3:F7:78";
    const model = "guition-jc1060p470c-i-w-y-lcd2";
    const setHardwareDisplay = vi.fn();
    const selected = {
      enabled: true,
      displayId,
      displayModel: model,
      workbenchId: null,
      workbenchName: null,
    };
    const setting = vi.spyOn(displayHooks, "useHardwareDisplaySetting").mockReturnValue({
      hardwareDisplay: selected,
      setHardwareDisplay,
    });
    const link = vi.spyOn(displayHooks, "useOwnHardwareDisplayStatus");
    const boards = vi
      .spyOn(displayHooks, "useHardwareDisplayCandidates")
      .mockReturnValue([{ id: displayId, model, port: "test-port" }]);
    const connected = describeHardwareDisplayStatus(true, {
      running: true,
      status: {
        state: "connected",
        hello: { deviceId: displayId, model, firmware: "0.7.0-dev.7", resolution: [1024, 600] },
      },
    });
    link.mockReturnValue(connected);
    try {
      const { rerender } = render(<SettingsPanel {...BASE_PROPS} />);
      const device = () =>
        document.querySelector('[data-ui-target="setting:hardwareDisplay.display"]');
      const row = device().closest("[data-settings-row]");
      if (!(row instanceof HTMLElement)) throw new Error("Missing Device row");
      expect(device().textContent).toBe('Guition ESP32-P4 7"');
      expect(device().textContent).not.toContain("Connected");
      expect(within(row).getByRole("status").textContent).toBe("Connected");
      expect(screen.queryByText(/1024×600/)).toBeNull();
      expect(screen.getByText("Firmware 0.7.0-dev.7")).toBeTruthy();
      expect(screen.queryByRole("combobox", { name: "Device" })).toBeNull();
      expect(setHardwareDisplay).not.toHaveBeenCalled();

      link.mockReturnValue(
        describeHardwareDisplayStatus(true, {
          running: true,
          status: { state: "searching", code: "notFound" },
        })
      );
      boards.mockReturnValue([]);
      rerender(<SettingsPanel {...BASE_PROPS} />);
      expect(device().textContent).not.toContain("F7:78");
      expect(device().textContent).toContain("Disconnected");
      expect(screen.queryByText("Firmware 0.7.0-dev.7")).toBeNull();

      link.mockReturnValue(
        describeHardwareDisplayStatus(true, {
          running: true,
          status: { state: "searching", code: "inUse" },
        })
      );
      boards.mockReturnValue([{ id: displayId, model, port: "test-port" }]);
      rerender(<SettingsPanel {...BASE_PROPS} />);
      expect(device().textContent).toContain("In Use");
      expect(screen.queryByRole("combobox", { name: "Device" })).toBeNull();

      const other = { id: "other:12:34", model, port: "other-port" };
      boards.mockReturnValue([other]);
      rerender(<SettingsPanel {...BASE_PROPS} />);
      expect(screen.queryByRole("combobox", { name: "Device" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: 'Use Guition ESP32-P4 7" · 12:34' }));
      expect(setHardwareDisplay).toHaveBeenLastCalledWith({ displayId: other.id });

      setting.mockReturnValue({
        hardwareDisplay: { ...selected, displayId: null, displayModel: null },
        setHardwareDisplay,
      });
      boards.mockReturnValue([{ id: displayId, model, port: "test-port" }]);
      rerender(<SettingsPanel {...BASE_PROPS} />);
      fireEvent.click(screen.getByRole("button", { name: 'Use Guition ESP32-P4 7"' }));
      expect(setHardwareDisplay).toHaveBeenLastCalledWith({ displayId });

      boards.mockReturnValue([{ id: displayId, model, port: "test-port" }, other]);
      rerender(<SettingsPanel {...BASE_PROPS} />);
      expect(screen.getByRole("combobox", { name: "Device" })).toBeTruthy();
    } finally {
      setting.mockRestore();
      link.mockRestore();
      boards.mockRestore();
    }
  });

  it("names every Settings control in the catalogue as a pointer target", () => {
    const props = {
      ...BASE_PROPS,
      appearance: "fixed",
      fixedThemeSelectValue: "plvs-dark",
      appVersion: "0.23.4",
      updatePreferences: { autoCheck: true, autoDownload: false },
      agentControlStatus: { supported: true, cliInstalled: true, enabled: true, mcpSetup: "{}" },
    };
    const { rerender } = render(<SettingsPanel {...props} hasUpdate latestVersion="0.23.5" />);
    // Shortcut rows are targeted per action. Sources and File controls are covered at their
    // own entry points.
    const elsewhere = new Set([
      "channels.role",
      "channels.layout",
      "channels.resetLabels",
      "file.dialogueDetection",
      "file.summaryMetrics",
    ]);
    const targets = SETTINGS_SURFACE_CONTROLS.map(({ id }) => id).filter(
      (id) => !id.startsWith("shortcuts.") && !elsewhere.has(id)
    );
    const visible = (id) => document.querySelector(`[data-ui-target="setting:${id}"]`);
    const missing = targets.filter((id) => !visible(id));
    // The display to use shows once Hardware Display is on; the Workbench to show, only once
    // several are running.
    expect(missing).toEqual([
      "hardwareDisplay.workbench",
      "hardwareDisplay.preset",
      "hardwareDisplay.display",
      "about.checkForUpdates",
    ]);
    fireEvent.click(screen.getByRole("switch", { name: "hardware display" }));
    expect(visible("hardwareDisplay.display")).toBeTruthy();
    expect(visible("hardwareDisplay.preset")?.textContent).toContain("Follow Desktop");
    fireEvent.click(screen.getByRole("switch", { name: "hardware display" }));
    rerender(<SettingsPanel {...props} updateStatus="idle" />);
    expect(visible("about.checkForUpdates")).toBeTruthy();
  });

  it("opens, scrolls, and focuses a requested semantic section", async () => {
    /** @type {any} */
    let navigation;
    function Harness() {
      const [settingsOpen, setSettingsOpen] = useState(false);
      navigation = useUiNavigation();
      return (
        <SettingsPanel
          {...BASE_PROPS}
          settingsOpen={settingsOpen}
          setSettingsOpen={setSettingsOpen}
        />
      );
    }
    render(
      <BlockingEditorsProvider>
        <UiNavigationProvider getRevision={() => 7}>
          <Harness />
        </UiNavigationProvider>
      </BlockingEditorsProvider>
    );
    let pending;

    await act(async () => {
      pending = navigation.showSettings({
        section: "appearance",
        expectedRevision: 7,
        expectedUiGeneration: 0,
      });
      await Promise.resolve();
    });
    const response = await pending;
    const section = document.querySelector('[data-settings-section-id="appearance"]');

    expect(section.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(document.activeElement).toBe(section);
    expect(response).toMatchObject({
      changed: true,
      uiGeneration: 1,
      surface: { kind: "settings", target: { section: "appearance" } },
    });
  });

  it("reports the section the user scrolled to, and the first section after reopening", async () => {
    /** @type {any} */
    let navigation;
    /** @type {any} */
    let openSettings;
    function Harness() {
      const [settingsOpen, setSettingsOpen] = useState(false);
      navigation = useUiNavigation();
      openSettings = setSettingsOpen;
      return (
        <SettingsPanel
          {...BASE_PROPS}
          settingsOpen={settingsOpen}
          setSettingsOpen={setSettingsOpen}
        />
      );
    }
    render(
      <BlockingEditorsProvider>
        <UiNavigationProvider getRevision={() => 7}>
          <Harness />
        </UiNavigationProvider>
      </BlockingEditorsProvider>
    );
    let pending;
    await act(async () => {
      pending = navigation.showSettings({
        section: "appearance",
        expectedRevision: 7,
        expectedUiGeneration: 0,
      });
      await Promise.resolve();
    });
    await pending;
    const settingsSection = () =>
      navigation.inspectUi().surfaces.find((surface) => surface.kind === "settings")?.target
        .section;
    expect(settingsSection()).toBe("appearance");

    // Shortcuts follows appearance in the drawer, independent of the public section ID order.
    const tops = { behavior: -400, appearance: -300, shortcuts: -10, analysis: 100 };
    for (const node of document.querySelectorAll("[data-settings-section-id]")) {
      const id = node.getAttribute("data-settings-section-id");
      node.getBoundingClientRect = () => /** @type {DOMRect} */ ({ top: tops[id] ?? 300 });
    }
    const scroller = document.querySelector("[data-settings-scroll]");
    scroller.getBoundingClientRect = () => /** @type {DOMRect} */ ({ top: 0, bottom: 500 });

    // A scroll the user did not cause, such as a requested section settling, changes nothing.
    await act(async () => {
      fireEvent.scroll(scroller);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(settingsSection()).toBe("appearance");

    await act(async () => {
      fireEvent.wheel(scroller);
      fireEvent.scroll(scroller);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(settingsSection()).toBe("shortcuts");

    act(() => openSettings(false));
    act(() => openSettings(true));
    await waitFor(() => expect(settingsSection()).toBe("behavior"));
  });

  it("refuses an unavailable Agent Control section before opening Settings", async () => {
    /** @type {any} */
    let navigation;
    function Harness() {
      const [settingsOpen, setSettingsOpen] = useState(false);
      navigation = useUiNavigation();
      return (
        <SettingsPanel
          {...BASE_PROPS}
          settingsOpen={settingsOpen}
          setSettingsOpen={setSettingsOpen}
          agentControlStatus={undefined}
        />
      );
    }
    render(
      <BlockingEditorsProvider>
        <UiNavigationProvider getRevision={() => 7}>
          <Harness />
        </UiNavigationProvider>
      </BlockingEditorsProvider>
    );

    await expect(
      navigation.showSettings({
        section: "agent-control",
        expectedRevision: 7,
        expectedUiGeneration: 0,
      })
    ).rejects.toMatchObject({
      reason: "surfaceUnavailable",
      details: { kind: "settings", section: "agent-control" },
    });
    expect(navigation.inspectUi()).toMatchObject({ uiGeneration: 0, surfaces: [] });
  });

  it("offers to ask before sending crash reports alongside startup and close preferences", () => {
    const onAskToSendCrashReports = vi.fn().mockResolvedValue(undefined);
    render(
      <SettingsPanel
        {...BASE_PROPS}
        askToSendCrashReports={true}
        onAskToSendCrashReports={onAskToSendCrashReports}
      />
    );

    const toggle = screen.getByLabelText("ask to send crash reports");
    const behavior = toggle.closest("[data-settings-section-id]");
    expect(behavior.getAttribute("data-settings-section-id")).toBe("behavior");
    expect(
      Array.from(behavior.querySelectorAll('[role="switch"], [role="combobox"]')).map((control) =>
        control.getAttribute("aria-label")
      )
    ).toEqual(["Open at Login", "Close Behavior", "ask to send crash reports"]);
    expect(screen.getByText("Ask to Send Crash Reports")).toBeTruthy();
    expect(/** @type {HTMLInputElement} */ (toggle).checked).toBe(true);
    fireEvent.click(toggle);
    expect(onAskToSendCrashReports).toHaveBeenCalledWith(false);
  });

  it("renders core controls when open in system mode", () => {
    render(<SettingsPanel {...BASE_PROPS} appearance="system" />);
    expect(screen.getByLabelText("Appearance")).toBeTruthy();
    expect(screen.queryByLabelText("Theme")).toBeNull();
    expect(screen.getByLabelText("Interface Size")).toBeTruthy();
    const interfaceSizeHelp = screen.getByRole("button", {
      name: "Interface Size help: Adjusts text and related interface icons. Dock is unaffected.",
    });
    expect(
      screen.queryByText("Adjusts text and related interface icons. Dock is unaffected.")
    ).toBeNull();
    hoverForTip(interfaceSizeHelp);
    expect(
      screen.getByText("Adjusts text and related interface icons. Dock is unaffected.")
    ).toBeTruthy();
    // The trigger takes the control height that follows Interface Size, never a fixed 24px that
    // the larger sizes would outgrow.

    expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close settings" })).toBeTruthy();
    expect(document.body.querySelector("[data-settings-header]")).toBeTruthy();
    expect(document.body.querySelector("[data-settings-scroll]")).toBeTruthy();
  });

  it("updates the global interface size", () => {
    const setInterfaceSize = vi.fn();
    render(<SettingsPanel {...BASE_PROPS} setInterfaceSize={setInterfaceSize} />);

    fireEvent.click(screen.getByLabelText("Interface Size"));
    fireEvent.click(screen.getByRole("option", { name: "Extra Large" }));

    expect(setInterfaceSize).toHaveBeenCalledWith("extra-large");
  });

  it("provides a visible close action that follows the sheet exit flow", async () => {
    const setSettingsOpen = vi.fn();
    render(<SettingsPanel {...BASE_PROPS} setSettingsOpen={setSettingsOpen} />);

    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));

    await waitFor(() => expect(setSettingsOpen).toHaveBeenCalledWith(false));
  });

  it("shows theme picker in fixed mode", () => {
    render(<SettingsPanel {...BASE_PROPS} appearance="fixed" fixedThemeSelectValue="plvs-dark" />);
    expect(screen.getByLabelText("Appearance")).toBeTruthy();
    expect(screen.getByLabelText("Theme")).toBeTruthy();
  });

  it("keeps the integrated selector action inside the Dialogue Detection row", () => {
    render(<SettingsPanel {...BASE_PROPS} appearance="fixed" fixedThemeSelectValue="plvs-dark" />);

    const dialogueRow = screen.getByText("Dialogue Detector").closest("[data-settings-row]");
    const dialogueValue = dialogueRow.querySelector("[data-settings-row-value]");
    const integratedControl = dialogueValue.querySelector("[data-integrated-select-action]");
    expect(integratedControl).toBeTruthy();

    expect(
      integratedControl.contains(
        screen.getByRole("button", { name: "Open FireRedVAD official link" })
      )
    ).toBe(true);
    expect(integratedControl.contains(screen.getByLabelText("dialogue detector"))).toBe(true);
    expect(
      dialogueValue.contains(screen.getByRole("button", { name: /Dialogue Detection help:/ }))
    ).toBe(false);
    const dialogueTrigger = screen.getByLabelText("dialogue detector");

    expect(dialogueTrigger.contains(screen.getByRole("button", { name: /official link/ }))).toBe(
      false
    );
  });

  it("uses shared layout primitives for settings sections and rows", () => {
    render(<SettingsPanel {...BASE_PROPS} appearance="fixed" fixedThemeSelectValue="plvs-dark" />);

    expect(document.body.querySelector("[data-settings-body]")).toBeTruthy();
    expect(document.body.querySelectorAll("[data-settings-section]").length).toBeGreaterThanOrEqual(
      4
    );
    expect(document.body.querySelectorAll("[data-settings-row]").length).toBeGreaterThanOrEqual(5);
    expect(
      document.body.querySelectorAll("[data-settings-row-value]").length
    ).toBeGreaterThanOrEqual(5);
  });

  it("renders configuration profile actions", () => {
    const onExportConfiguration = vi.fn();
    const onImportConfiguration = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        onExportConfiguration={onExportConfiguration}
        onImportConfiguration={onImportConfiguration}
        configurationStatus="Configuration exported"
      />
    );

    const exportConfiguration = screen.getByRole("button", {
      name: "Export complete setup",
    });
    const importConfiguration = screen.getByRole("button", {
      name: "Import complete setup",
    });

    fireEvent.click(exportConfiguration);
    fireEvent.click(importConfiguration);

    expect(onExportConfiguration).toHaveBeenCalledTimes(1);
    expect(onImportConfiguration).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Configuration exported")).toBeTruthy();
  });

  it("renders Agent Control as a toggle with an honest tip", () => {
    const onSetAgentControlEnabled = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        agentControlStatus={{
          supported: true,
          enabled: false,
          cliInstalled: true,
          onPath: false,
          message: "Lets AI agents and scripts on this machine control PLVS through plvs-cli.",
        }}
        onSetAgentControlEnabled={onSetAgentControlEnabled}
      />
    );

    expect(screen.getByText("Agent Control")).toBeTruthy();
    const help = screen.getByRole("button", {
      name: "Agent Control help: Lets AI agents and scripts on this machine control PLVS through plvs-cli.",
    });
    hoverForTip(help);
    expect(
      screen.getByText("Lets AI agents and scripts on this machine control PLVS through plvs-cli.")
    ).toBeTruthy();

    const toggle = screen.getByRole("switch", { name: "Agent Control" });
    expect(/** @type {HTMLInputElement} */ (toggle).checked).toBe(false);
    fireEvent.click(toggle);
    expect(onSetAgentControlEnabled).toHaveBeenCalledWith(true);
  });

  it("disables Agent Control where the platform has no endpoint", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        agentControlStatus={{
          supported: false,
          enabled: false,
          cliInstalled: false,
          onPath: false,
          message: "Agent Control is unavailable on this platform.",
        }}
      />
    );

    expect(screen.getByRole("switch", { name: "Agent Control" }).hasAttribute("disabled")).toBe(
      true
    );
  });

  it("says the endpoint is not listening while the switch is on", () => {
    const { rerender } = render(
      <SettingsPanel
        {...BASE_PROPS}
        agentControlStatus={{
          supported: true,
          enabled: true,
          listening: false,
          startError: "unable to bind plvs-agent-control-dev: Access is denied.",
          cliInstalled: true,
          message: "Lets AI agents and scripts on this machine control PLVS through plvs-cli.",
        }}
      />
    );

    // The switch keeps showing the granted permission; the line below it carries the failure.
    expect(screen.getByRole("switch", { name: "Agent Control", checked: true })).toBeTruthy();
    expect(
      screen.getByText(
        "Enabled, but not listening: unable to bind plvs-agent-control-dev: Access is denied."
      )
    ).toBeTruthy();

    rerender(
      <SettingsPanel
        {...BASE_PROPS}
        agentControlStatus={{
          supported: true,
          enabled: true,
          listening: false,
          startError: null,
          cliInstalled: true,
          message: "Lets AI agents and scripts on this machine control PLVS through plvs-cli.",
        }}
      />
    );

    expect(screen.getByText("Enabled, but not listening.")).toBeTruthy();

    rerender(
      <SettingsPanel
        {...BASE_PROPS}
        agentControlStatus={{
          supported: true,
          enabled: true,
          listening: true,
          startError: null,
          cliInstalled: true,
          message: "Lets AI agents and scripts on this machine control PLVS through plvs-cli.",
        }}
      />
    );

    expect(screen.queryByText(/not listening/)).toBeNull();
  });

  it("offers a single-row prompt starter copy action while Agent Control is enabled", async () => {
    const { rerender } = render(
      <SettingsPanel
        {...BASE_PROPS}
        agentControlStatus={{
          supported: true,
          enabled: false,
          cliInstalled: true,
          message: "Agent Control is ready.",
        }}
      />
    );

    expect(screen.queryByText("Prompt Starter")).toBeNull();

    rerender(
      <SettingsPanel
        {...BASE_PROPS}
        agentControlStatus={{
          supported: true,
          enabled: true,
          listening: true,
          cliInstalled: true,
          message: "Agent Control is ready.",
        }}
      />
    );

    expect(screen.getByText("Prompt Starter")).toBeTruthy();
    expect(
      screen.queryByRole("textbox", { name: "copy agent control prompt starter text" })
    ).toBeNull();
    const copy = screen.getByRole("button", { name: "copy agent control prompt starter" });
    expect(copy.textContent).toBe("");
    const writeText = vi.fn().mockResolvedValue(undefined);
    const previousClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      fireEvent.click(copy);
      await waitFor(() => expect(copy.getAttribute("data-copy-state")).toBe("copied"));
      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        "Use PLVS’s built-in Agent Control: the PLVS MCP tools if they are connected, otherwise the `plvs-cli` command. First inspect the available capabilities and current app state, then help me..."
      );
    } finally {
      if (previousClipboard) Object.defineProperty(navigator, "clipboard", previousClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("shows MCP Setup above the Prompt Starter, with the last chat app that used it", () => {
    resetMcpUsage();
    const mcpSetup = JSON.stringify(
      {
        mcpServers: {
          plvs: { command: "/Applications/PLVS.app/Contents/MacOS/plvs-cli", args: ["mcp"] },
        },
      },
      null,
      2
    );
    const status = {
      supported: true,
      enabled: false,
      cliInstalled: true,
      mcpSetup,
      message: "Agent Control is ready.",
    };
    const { rerender } = render(<SettingsPanel {...BASE_PROPS} agentControlStatus={status} />);
    expect(screen.queryByText("MCP Setup")).toBeNull();

    rerender(
      <SettingsPanel
        {...BASE_PROPS}
        agentControlStatus={{ ...status, enabled: true, listening: true }}
      />
    );
    const mcpCopy = screen.getByRole("button", { name: "copy mcp setup" });
    expect(mcpCopy.textContent).toBe("");
    expect(screen.queryByRole("textbox", { name: "copy mcp setup text" })).toBeNull();
    expect(screen.queryByText(mcpSetup)).toBeNull();
    expect(screen.queryByText("Not used yet")).toBeNull();
    const labels = screen
      .getAllByText(/^(MCP Setup|Prompt Starter)$/)
      .map((node) => node.textContent);
    expect(labels).toEqual(["MCP Setup", "Prompt Starter"]);

    const mcpHelp = screen.getByRole("button", { name: /^MCP Setup help:/i });
    hoverForTip(mcpHelp);
    expect(screen.getByRole("tooltip").textContent).toMatch(/connect it to PLVS through MCP/);
    fireEvent.pointerLeave(mcpHelp);
    expect(screen.queryByRole("tooltip")).toBeNull();

    const promptHelp = screen.getByRole("button", { name: /^Prompt Starter help:/i });
    tabForTip(promptHelp);
    expect(screen.getByRole("tooltip").textContent).toMatch(/inspect PLVS first/);
    fireEvent.blur(promptHelp);
    expect(screen.queryByRole("tooltip")).toBeNull();

    act(() => recordMcpUsage("Claude"));
    expect(screen.getByText("Last used by Claude just now")).toBeTruthy();
    act(() => resetMcpUsage());
    expect(screen.queryByText(/Last used by/)).toBeNull();
  });

  it.each([
    ["plvs", "/Applications/PLVS.app/Contents/MacOS/plvs-cli", undefined],
    [
      "plvs-dev",
      "E:\\PLVS\\src-tauri\\target\\debug\\plvs-cli.exe",
      { PLVS_TEST_IDENTITY_ROOT: "E:\\PLVS\\.dev-data\\multi-instance" },
    ],
    ["plvs-preview", "/usr/bin/plvs-preview-cli", undefined],
  ])("copies the setup prompt and preserves the %s registration", async (name, command, env) => {
    const configuration = { mcpServers: { [name]: { command, args: ["mcp"], env } } };
    const mcpSetup = JSON.stringify(configuration, null, 2);
    const writeText = vi.fn().mockResolvedValue(undefined);
    const previousClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    try {
      render(
        <SettingsPanel
          {...BASE_PROPS}
          agentControlStatus={{
            supported: true,
            enabled: true,
            listening: true,
            cliInstalled: true,
            mcpSetup,
          }}
        />
      );

      const copy = screen.getByRole("button", { name: "copy mcp setup" });
      fireEvent.click(copy);
      await waitFor(() => expect(copy.getAttribute("data-copy-state")).toBe("copied"));
      expect(writeText).toHaveBeenCalledOnce();
      const [copied] = writeText.mock.calls[0];
      expect(copied).toMatch(/^Please connect to the PLVS app running on this computer/);
      expect(copied).toContain("command, arguments, and any supplied environment variables match");
      expect(copied).toContain("your current AI client's own method");
      expect(copied).toContain("the exact values to enter");
      expect(copied).toContain("Call plvs_capabilities to verify live access");
      expect(copied).toContain("PLVS is closed or Agent Control is disabled");
      expect(copied).toContain(
        `Server name: ${name}\nTransport: stdio\nCommand: ${command}\nArguments: ["mcp"]`
      );
      if (env) expect(copied).toContain(`Environment variables: ${JSON.stringify(env)}`);
      else expect(copied).not.toContain("Environment variables:");
      expect(copied.endsWith(`\n\`\`\`json\n${mcpSetup}\n\`\`\``)).toBe(true);
    } finally {
      if (previousClipboard) Object.defineProperty(navigator, "clipboard", previousClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("copies MCP Setup through its named action only from the active section", async () => {
    /** @type {any} */
    let navigation;
    const writeText = vi.fn().mockResolvedValue(undefined);
    const previousClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    function Harness() {
      navigation = useUiNavigation();
      return (
        <SettingsPanel
          {...BASE_PROPS}
          agentControlStatus={{
            supported: true,
            enabled: true,
            listening: true,
            cliInstalled: true,
            mcpSetup: '{"mcpServers":{"plvs":{"command":"/opt/plvs-cli","args":["mcp"]}}}',
          }}
        />
      );
    }

    try {
      render(
        <BlockingEditorsProvider>
          <UiNavigationProvider getRevision={() => 7}>
            <Harness />
          </UiNavigationProvider>
        </BlockingEditorsProvider>
      );
      const tokens = () => ({ expectedRevision: 7, expectedUiGeneration: navigation.uiGeneration });
      const copySetup = (expected = tokens()) =>
        navigation.runNamedAction({ target: MCP_SETUP_COPY_TARGET, ...expected });
      await expect(copySetup()).rejects.toMatchObject({ reason: "uiTargetNotVisible" });
      expect(writeText).not.toHaveBeenCalled();

      const stale = tokens();
      let opened;
      await act(async () => {
        opened = navigation.showSettings({ section: "agent-control", ...tokens() });
        await Promise.resolve();
      });
      await opened;
      await expect(copySetup(stale)).rejects.toMatchObject({ reason: "uiGenerationConflict" });
      expect(writeText).not.toHaveBeenCalled();

      await act(async () => {
        await expect(copySetup()).resolves.toEqual({ copied: true });
      });
      const button = screen.getByRole("button", { name: "copy mcp setup" });
      expect(writeText).toHaveBeenCalledOnce();
      const [agentCopy] = writeText.mock.calls[0];
      expect(button.getAttribute("data-copy-state")).toBe("copied");
      await act(async () => fireEvent.click(button));
      expect(writeText).toHaveBeenCalledTimes(2);
      expect(writeText).toHaveBeenLastCalledWith(agentCopy);

      writeText.mockRejectedValueOnce(new Error("clipboard busy"));
      await act(async () => {
        await expect(copySetup()).rejects.toMatchObject({
          reason: "uiActionUnavailable",
          message: "Could not write to the system clipboard.",
          details: { action: "copy", control: MCP_SETUP_COPY_TARGET },
        });
      });
    } finally {
      if (previousClipboard) Object.defineProperty(navigator, "clipboard", previousClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("omits MCP Setup when the CLI is not installed", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        agentControlStatus={{
          supported: true,
          enabled: true,
          listening: true,
          cliInstalled: true,
          mcpSetup: null,
          message: "Agent Control is ready.",
        }}
      />
    );
    expect(screen.queryByText("MCP Setup")).toBeNull();
    expect(screen.getByText("Prompt Starter")).toBeTruthy();
  });

  it("confirms in a modal before resetting, and says what will be lost", () => {
    const onResetConfiguration = vi.fn();
    render(<SettingsPanel {...BASE_PROPS} onResetConfiguration={onResetConfiguration} />);

    const resetButton = screen.getByRole("button", { name: "Reset PLVS to default" });

    fireEvent.click(resetButton);
    expect(onResetConfiguration).not.toHaveBeenCalled();

    // The two consequences a user would not otherwise expect.
    const description = screen.getByText(
      /all settings, Presets, Themes, Loudness Profiles and Mixes/
    );
    expect(description.textContent).toContain("erase");
    expect(description.textContent).toContain("restart");
    expect(screen.getByText("This cannot be undone.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reset PLVS" }));
    expect(onResetConfiguration).toHaveBeenCalledTimes(1);
  });

  it("dismisses the reset modal without resetting", () => {
    const onResetConfiguration = vi.fn();
    render(<SettingsPanel {...BASE_PROPS} onResetConfiguration={onResetConfiguration} />);

    fireEvent.click(screen.getByRole("button", { name: "Reset PLVS to default" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onResetConfiguration).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("shows theme actions inline with the theme select for custom themes", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appearance="fixed"
        fixedThemeSelectValue="custom-1"
        customThemeOptions={[CUSTOM_THEME_OPTION]}
      />
    );

    const themePicker = screen.getByRole("group", { name: "Theme picker" });
    expect(themePicker).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Theme" }));
    expect(screen.getByRole("button", { name: "Edit Custom Theme" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Duplicate Custom Theme" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Export Custom Theme" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete Custom Theme" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add Theme" })).toBeTruthy();
  });

  it("exports one custom Theme from its picker row", () => {
    const onExportTheme = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appearance="fixed"
        fixedThemeSelectValue="custom-1"
        customThemeOptions={[CUSTOM_THEME_OPTION]}
        onExportTheme={onExportTheme}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Theme" }));
    fireEvent.click(screen.getByRole("button", { name: "Export Custom Theme" }));
    expect(onExportTheme).toHaveBeenCalledWith("custom-1");
  });

  it("keeps the theme picker clickable while the settings sheet blanks body pointer events", () => {
    render(<SettingsPanel {...BASE_PROPS} appearance="fixed" fixedThemeSelectValue="plvs-dark" />);

    fireEvent.click(screen.getByRole("button", { name: "Theme" }));
    expect(document.body.style.pointerEvents).toBe("none");
  });

  it("creates a custom theme from inside the picker panel", () => {
    const createCustomTheme = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appearance="fixed"
        fixedThemeSelectValue="plvs-dark"
        createCustomTheme={createCustomTheme}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Theme" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Theme" }));
    expect(createCustomTheme).toHaveBeenCalled();
  });

  it("previews every authored core color", () => {
    render(<SettingsPanel {...BASE_PROPS} appearance="fixed" fixedThemeSelectValue="plvs-dark" />);
    fireEvent.click(screen.getByRole("button", { name: "Theme" }));

    const dark = BUILTIN_THEMES_V2["plvs-dark"].core;
    const row = screen.getByRole("button", { name: "Dark" });
    const painted = Array.from(
      row.querySelectorAll("[style*='background-color'], [style*='color']")
    )
      .map(
        (node) =>
          /** @type {HTMLElement} */ (node).style.backgroundColor ||
          /** @type {HTMLElement} */ (node).style.color
      )
      .filter(Boolean);

    for (const key of [
      "workspace",
      "surface",
      "text",
      "interfaceAccent",
      "primaryData",
      "secondaryData",
    ]) {
      expect(painted).toContain(hexToRgb(dark[key]));
    }
  });

  it("leads the appearance section with Interface Size", () => {
    render(<SettingsPanel {...BASE_PROPS} appearance="system" />);

    const rows = Array.from(document.querySelectorAll("[data-settings-row]"));
    const index = (label) => rows.findIndex((row) => row.textContent.startsWith(label));

    expect(index("Interface Size")).toBeGreaterThanOrEqual(0);
    expect(index("Interface Size")).toBeLessThan(index("Appearance"));
  });

  it("keeps the row name out of the action tooltips", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appearance="fixed"
        fixedThemeSelectValue="custom-1"
        customThemeOptions={[CUSTOM_THEME_OPTION]}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Theme" }));

    // The name stays in the accessible name, which has to tell the rows apart.
    const edit = screen.getByRole("button", { name: "Edit Custom Theme" });
    hoverForTip(edit);

    expect(screen.getByText("Edit")).toBeTruthy();
    expect(screen.queryByText("Edit Custom Theme")).toBeNull();
  });

  it("hides edit/delete for built-in themes", () => {
    render(<SettingsPanel {...BASE_PROPS} appearance="fixed" fixedThemeSelectValue="plvs-dark" />);

    fireEvent.click(screen.getByRole("button", { name: "Theme" }));
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Delete / })).toBeNull();
    expect(screen.getByRole("button", { name: "Customize Dark" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add Theme" })).toBeTruthy();
  });

  it("locks theme controls while the theme editor is open", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appearance="fixed"
        fixedThemeSelectValue="custom-1"
        customThemeOptions={[CUSTOM_THEME_OPTION]}
        themeControlsDisabled={true}
      />
    );

    expect(
      screen.getByText("Finish editing the current theme before changing theme settings.")
    ).toBeTruthy();
    expect(/** @type {HTMLButtonElement} */ (screen.getByLabelText("Appearance")).disabled).toBe(
      true
    );
    expect(/** @type {HTMLButtonElement} */ (screen.getByLabelText("Theme")).disabled).toBe(true);
    // Add Theme lives inside the picker panel, so locking the trigger is what
    // keeps it out of reach.
    expect(screen.queryByRole("button", { name: "Add Theme" })).toBeNull();
  });

  it("does not render panel-specific channel selectors", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        {
          /** @type {any} */ ...{
            vectorscopePairOptions: [{ key: "0-1", label: "L/R", x: 0, y: 1 }],
            onVectorscopePairChange: vi.fn(),
            spectrumChannelOptions: [
              { key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } },
              { key: "s-2", label: "C", sel: { type: "single", ch: 2 } },
            ],
            spectrumChannelSel: { type: "single", ch: 2 },
            onSpectrumChannelChange: vi.fn(),
          }
        }
      />
    );

    expect(screen.queryByText("Vectorscope channels")).toBeNull();
    expect(screen.queryByText("Spectrum channel")).toBeNull();
  });

  it("shows the update status below the preferences and separates the footer by destination", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appVersion="0.0.17"
        onOpenQuickTour={() => {}}
        updatePreferences={{ choiceMade: true, autoCheck: false, autoDownload: false }}
      />
    );
    const updateSection = document.querySelector('[data-settings-section-id="about"]');
    for (const text of ["v0.0.17", "Check", "Auto Check for Updates", "Auto Download Updates"]) {
      expect(updateSection.contains(screen.getByText(text))).toBe(true);
    }
    expect(screen.getByRole("status").textContent).toBe("Checking…");
    expect(
      screen.getByText("v0.0.17").compareDocumentPosition(screen.getByText("Auto Download Updates"))
    ).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    expect(/** @type {HTMLButtonElement} */ (screen.getByText("Check")).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Licenses" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Privacy" })).toBeNull();

    const footerLinks = document.querySelector("[data-settings-footer-links]");

    expect(
      Array.from(footerLinks.children, (row) =>
        Array.from(row.querySelectorAll("button"), (button) => button.textContent)
      )
    ).toEqual([
      ["Quick Tour", "Feedback"],
      ["Docs", "Sharesets", "Releases"],
    ]);
  });

  it("shows up to date when the update check succeeds without a newer version", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appVersion="0.0.17"
        updateStatus="ok"
        hasUpdate={false}
        latestVersion={null}
      />
    );

    expect(screen.getByText("Up to date")).toBeTruthy();
    expect(screen.queryByText("Checking…")).toBeNull();
  });

  it("offers a retry and keeps release link visible when an update check fails", () => {
    const openExternalUrl = vi.fn();
    const onCheckForUpdate = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appVersion="0.0.17"
        updateStatus="unavailable"
        openExternalUrl={openExternalUrl}
        onCheckForUpdate={onCheckForUpdate}
      />
    );

    expect(screen.getByText("Check failed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(onCheckForUpdate).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText("Releases"));
    expect(openExternalUrl).toHaveBeenCalledWith("https://github.com/SounDoer/PLVS/releases");
  });

  it("opens the docs URL from the footer", () => {
    const openExternalUrl = vi.fn();
    render(<SettingsPanel {...BASE_PROPS} appVersion="0.0.17" openExternalUrl={openExternalUrl} />);

    fireEvent.click(screen.getByText("Docs"));
    expect(openExternalUrl).toHaveBeenCalledWith("https://plvs.soundoer.com/docs/");
  });

  it("calls onCheckForUpdate from the version row", () => {
    const onCheckForUpdate = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appVersion="0.1.10"
        latestVersion="0.1.10"
        hasUpdate={false}
        onCheckForUpdate={onCheckForUpdate}
      />
    );

    fireEvent.click(screen.getByText("Check"));
    expect(onCheckForUpdate).toHaveBeenCalledTimes(1);
  });

  it("shows up to date when the latest release is not newer", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appVersion="0.1.10"
        latestVersion="0.1.9"
        releaseUrl="https://github.com/SounDoer/PLVS/releases/tag/v0.1.9"
        hasUpdate={false}
      />
    );

    expect(screen.getByText("Up to date")).toBeTruthy();
    expect(screen.queryByText(/New version available/)).toBeNull();
    expect(screen.getByText("Releases")).toBeTruthy();
  });

  it("opens the release URL through the provided handler", () => {
    const openExternalUrl = vi.fn();
    const releaseUrl = "https://github.com/SounDoer/PLVS/releases/tag/v0.1.10";
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appVersion="0.1.9"
        latestVersion="0.1.10"
        releaseUrl={releaseUrl}
        hasUpdate={true}
        openExternalUrl={openExternalUrl}
      />
    );

    expect(screen.getByText("v0.1.10 Available")).toBeTruthy();
    fireEvent.click(screen.getByText("Releases"));

    expect(openExternalUrl).toHaveBeenCalledWith(releaseUrl);
  });

  it("shows View Update instead of Check when an update is available and opens details", () => {
    const onInstallUpdate = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appVersion="0.1.9"
        latestVersion="0.1.10"
        hasUpdate={true}
        onInstallUpdate={onInstallUpdate}
      />
    );

    expect(screen.queryByText("Check")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View Update" }));
    expect(onInstallUpdate).toHaveBeenCalledTimes(1);
  });

  it("does not show an Update button when there is no update", () => {
    render(
      <SettingsPanel {...BASE_PROPS} appVersion="0.1.10" latestVersion="0.1.10" hasUpdate={false} />
    );

    expect(screen.queryByText("View Update")).toBeNull();
  });

  const SYSTEM_PROPS = {
    autostartEnabled: false,
    setAutostartEnabled: vi.fn(),
    autostartReady: false,
    closeAction: "ask",
    setCloseAction: vi.fn(),
  };

  it("renders Open at login switch disabled when autostartReady is false", () => {
    render(<SettingsPanel {...BASE_PROPS} {...SYSTEM_PROPS} />);
    const toggle = screen.getByRole("switch", { name: /open at login/i });
    expect(toggle).toBeTruthy();
    expect(/** @type {HTMLInputElement} */ (toggle).disabled).toBe(true);
  });

  it("renders Open at login switch checked when autostartEnabled is true", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        {...SYSTEM_PROPS}
        autostartEnabled={true}
        autostartReady={true}
      />
    );
    const toggle = screen.getByRole("switch", { name: /open at login/i });
    expect(/** @type {HTMLInputElement} */ (toggle).checked).toBe(true);
    expect(/** @type {HTMLInputElement} */ (toggle).disabled).toBe(false);
  });

  it("renders Close Behavior select with current value", () => {
    render(<SettingsPanel {...BASE_PROPS} {...SYSTEM_PROPS} closeAction="tray" />);
    expect(screen.getByLabelText("Close Behavior")).toBeTruthy();
  });

  const HISTORY_PROPS = {
    historyRetentionSec: 3600,
    setHistoryRetentionSec: vi.fn(),
  };

  it("renders History Length select with current value", () => {
    render(<SettingsPanel {...BASE_PROPS} {...HISTORY_PROPS} historyRetentionSec={7200} />);
    expect(screen.getByLabelText("History Length")).toBeTruthy();
  });

  it("explains when History Length clears Live and exits Snapshot", () => {
    const tip =
      "Switching to or from Off clears the Live measurement and exits Snapshot. Switching between time limits preserves both. File analysis is unaffected.";
    render(<SettingsPanel {...BASE_PROPS} {...HISTORY_PROPS} />);
    expect(screen.queryByText(tip)).toBeNull();
    hoverForTip(screen.getByRole("button", { name: `History Length help: ${tip}` }));
    expect(screen.getByText(tip)).toBeTruthy();
  });

  it.each([
    ["Off", "0"],
    ["10 min", "600"],
    ["120 min", "7200"],
  ])("selects History Length %s", (label, seconds) => {
    const setHistoryRetentionSec = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        {...HISTORY_PROPS}
        setHistoryRetentionSec={setHistoryRetentionSec}
      />
    );
    fireEvent.click(screen.getByLabelText("History Length"));
    fireEvent.click(screen.getByText(label));
    expect(setHistoryRetentionSec).toHaveBeenCalledWith(seconds);
  });

  it("protects existing Live data before changing History Length to Off", () => {
    const setHistoryRetentionSec = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        {...HISTORY_PROPS}
        hasLiveMeasurement
        historyRetentionSec={600}
        setHistoryRetentionSec={setHistoryRetentionSec}
      />
    );
    for (const choice of ["Cancel", "Continue"]) {
      fireEvent.click(screen.getByLabelText("History Length"));
      fireEvent.click(screen.getByRole("option", { name: "Off" }));
      expect(setHistoryRetentionSec).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: choice }));
    }
    expect(setHistoryRetentionSec).toHaveBeenCalledExactlyOnceWith("0");
  });
  it.each([
    ["file", "Switch to Live"],
    ["dock", "Exit Dock"],
  ])("asks before leaving %s for Quick Tour", (tourMode, confirm) => {
    const open = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appVersion="1.0"
        tourMode={tourMode}
        tourInterruptsFile
        onOpenQuickTour={open}
      />
    );
    for (const action of ["Cancel", confirm]) {
      fireEvent.click(screen.getByText("Quick Tour"));
      expect(open).not.toHaveBeenCalled();
      if (tourMode === "file") expect(screen.getByText(/interrupt file analysis/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: action }));
    }
    expect(open).toHaveBeenCalledOnce();
  });

  const DIALOGUE_PROPS = {
    dialogueVadEngine: "firered",
    setDialogueVadEngine: vi.fn(),
  };

  it("renders Dialogue Detection with the two supported engines", () => {
    render(<SettingsPanel {...BASE_PROPS} {...DIALOGUE_PROPS} />);
    fireEvent.click(screen.getByLabelText("dialogue detector"));
    // Order matters: the default engine is offered first.
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "FireRedVAD",
      "Silero VAD",
    ]);
    // No Off option: showing a dialogue metric is what enables detection.
    expect(screen.queryByRole("option", { name: /off/i })).toBeNull();
  });

  it("calls setDialogueVadEngine when a new engine is chosen", () => {
    const setDialogueVadEngine = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        {...DIALOGUE_PROPS}
        setDialogueVadEngine={setDialogueVadEngine}
      />
    );
    fireEvent.click(screen.getByLabelText("dialogue detector"));
    fireEvent.click(screen.getByText("Silero VAD"));
    expect(setDialogueVadEngine).toHaveBeenCalledWith("silero");
  });

  it("opens the official link for the selected engine", () => {
    const openExternalUrl = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        {...DIALOGUE_PROPS}
        dialogueVadEngine="silero"
        openExternalUrl={openExternalUrl}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Silero VAD official link" }));
    expect(openExternalUrl).toHaveBeenCalledWith("https://github.com/snakers4/silero-vad");
  });

  it("existing controls still render with new props absent (backwards compat)", () => {
    render(<SettingsPanel {...BASE_PROPS} />);
    expect(screen.getByLabelText("Appearance")).toBeTruthy();
  });

  it("renders the three configurable keyboard shortcut rows", () => {
    render(<SettingsPanel {...BASE_PROPS} />);
    for (const label of ["Start / Stop", "Live / Snapshot", "Clear"]) {
      const row = screen.getByText(label).closest("[data-settings-row]");
      expect(row).toBeTruthy();
      expect(row.querySelector('[role="switch"]')).toBeTruthy();
    }
    expect(screen.queryByText("Shortcut")).toBeNull();
    for (const label of ["Start / Stop", "Live / Snapshot", "Clear"]) {
      expect(
        /** @type {HTMLButtonElement} */ (
          screen.getByRole("button", { name: `Reset ${label} shortcut settings` })
        ).disabled
      ).toBe(true);
    }
    expect(screen.queryByText("Fullscreen Panel")).toBeNull();
    expect(screen.queryByText("Exit Fullscreen")).toBeNull();
  });

  it("renders the editable Clear row with capture and global toggle", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        keyboardShortcuts={{
          ...DEFAULT_KEYBOARD_SHORTCUTS,
          clear: { accelerator: "CmdOrCtrl+3", global: true },
        }}
        shortcutsReady={true}
      />
    );
    expect(screen.getByLabelText("Clear shortcut")).toBeTruthy();
    const scope = screen.getByRole("switch", { name: "Clear works outside PLVS" });
    expect(scope).toBeTruthy();
    hoverForTip(scope.closest(".relative"));
    expect(screen.getByRole("tooltip").textContent).toBe("Works Outside PLVS");
  });

  it("shows the error state on the Global shortcut toggle when registration failed", () => {
    render(
      <SettingsPanel
        {...BASE_PROPS}
        keyboardShortcuts={{
          ...DEFAULT_KEYBOARD_SHORTCUTS,
          clear: { accelerator: "CmdOrCtrl+3", global: true },
        }}
        shortcutsReady={true}
        shortcutRegistrationErrors={{ clear: "HotKey already registered" }}
      />
    );
    expect(screen.getByText(/combo unavailable/i)).toBeTruthy();
  });

  it("calls onOpenFeedback when the footer's Feedback link is clicked", () => {
    const onOpenFeedback = vi.fn();
    render(<SettingsPanel {...BASE_PROPS} appVersion="0.1.10" onOpenFeedback={onOpenFeedback} />);

    fireEvent.click(screen.getByRole("button", { name: "Feedback" }));
    expect(onOpenFeedback).toHaveBeenCalledTimes(1);
  });

  it("offers Saved Items transfer above Complete Setup", () => {
    const onLibraryExport = vi.fn();
    const onSharedPackImport = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        onLibraryExport={onLibraryExport}
        onSharedPackImport={onSharedPackImport}
      />
    );

    const exportLibrary = screen.getByRole("button", { name: "Export saved items" });
    const importLibrary = screen.getByRole("button", { name: "Import saved items" });

    expect(screen.queryByRole("button", { name: "Paste theme" })).toBeNull();

    const libraryTip =
      "Loudness Profiles, Presets and Themes. Export lets you choose saved items; Import adds them without replacing your current setup.";
    hoverForTip(screen.getByRole("button", { name: `Saved Items help: ${libraryTip}` }));
    expect(screen.getByText(libraryTip)).toBeTruthy();

    const rows = Array.from(document.querySelectorAll("[data-settings-row]"));
    const index = (label) => rows.findIndex((row) => row.textContent.startsWith(label));
    expect(index("Saved Items")).toBeGreaterThanOrEqual(0);
    expect(index("Complete Setup")).toBeGreaterThanOrEqual(0);
    expect(index("Saved Items")).toBeLessThan(index("Complete Setup"));

    fireEvent.click(exportLibrary);
    expect(onLibraryExport).toHaveBeenCalledTimes(1);
    fireEvent.click(importLibrary);
    expect(onSharedPackImport).toHaveBeenCalledTimes(1);
  });
});

describe("SettingsPanel — shortcut reset", () => {
  it("resets the Clear key and Global scope only after confirming", () => {
    const resetShortcut = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        shortcutsReady={true}
        keyboardShortcuts={{
          ...DEFAULT_KEYBOARD_SHORTCUTS,
          clear: { accelerator: "CmdOrCtrl+Shift+K", global: true },
        }}
        resetShortcut={resetShortcut}
      />
    );
    const reset = screen.getByRole("button", { name: "Reset Clear shortcut settings" });
    const global = screen.getByRole("switch", { name: "Clear works outside PLVS" });
    expect(reset.compareDocumentPosition(global) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();

    fireEvent.click(reset);
    expect(resetShortcut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Confirm reset Clear shortcut settings"));
    expect(resetShortcut).toHaveBeenCalledExactlyOnceWith("clear");
  });
});

describe("SettingsPanel — Delete theme", () => {
  it("deletes the active custom theme only after confirming", () => {
    const deleteCustomTheme = vi.fn();
    render(
      <SettingsPanel
        {...BASE_PROPS}
        appearance="fixed"
        fixedThemeSelectValue="custom-1"
        customThemeOptions={[CUSTOM_THEME_OPTION]}
        deleteCustomTheme={deleteCustomTheme}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Theme" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Custom Theme" }));
    expect(deleteCustomTheme).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Confirm delete Custom Theme"));
    expect(deleteCustomTheme).toHaveBeenCalledWith("custom-1");
  });
});

it("shows transfer progress, cached readiness and replacement failure in the existing status row", () => {
  const props = {
    ...BASE_PROPS,
    appVersion: "1.0.0",
    latestVersion: "2.0.0",
    hasUpdate: true,
    updateStatus: "ok",
  };
  const { rerender } = render(
    <SettingsPanel {...props} updateActivity={{ downloading: true, progress: 0.42 }} />
  );
  expect(screen.getByText("Downloading 42%")).toBeTruthy();
  rerender(<SettingsPanel {...props} updateActivity={{ readyVersion: "2.0.0" }} />);
  expect(screen.getByText("v2.0.0 Ready")).toBeTruthy();
  rerender(
    <SettingsPanel
      {...props}
      updateActivity={{ readyVersion: "2.0.0", downloadError: "Disk full" }}
    />
  );
  const status = screen.getByText("Update Ready · Download Failed");
  expect(status.title).toBe("");
  hoverForTip(status);
  expect(screen.getByRole("tooltip").textContent).toBe("Disk full");
});
