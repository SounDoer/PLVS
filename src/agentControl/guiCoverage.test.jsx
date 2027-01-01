/** @vitest-environment jsdom */
import { DragProvider } from "../workspace/DragContext.jsx";
import { expect, it, vi, afterEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ModulesPopoverContent } from "../workspace/WorkspaceToolbar.jsx";
import { WorkspaceProvider } from "../workspace/WorkspaceContext.jsx";
import { DockModulesEditor } from "../dock/editors/DockModulesEditor.jsx";
import { CloseConfirmDialog } from "../components/CloseConfirmDialog.jsx";
import { METHOD_TABLE } from "./handlers/index.js";
import { commandEntryById } from "./commandManifest.js";
import { settingsSurfaceControl } from "./settingsSurfaceCatalog.js";
import { KEYBOARD_SHORTCUT_ACTIONS } from "../data/keyboardShortcutActions.js";
import { SettingsPanel } from "../components/SettingsPanel.jsx";
import { CableApproval } from "../components/RemoteDisplaySharing.jsx";
import * as device from "../hardwareDisplay/useHardwareDisplay.js";
import * as remote from "../ipc/remoteDisplay.js";
import * as web from "../ipc/webDisplayProbe.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The GUI is the input. A button with no target must still have an owner.
// Exceptions live in the source inventory. Rendered operations require real handlers.
const actions = new Map(
  /** @type {[string,string][]} */ ([
    ["Close settings", "ui.close"],
    ["Open at Login", "settings.update"],
    ...KEYBOARD_SHORTCUT_ACTIONS.flatMap(({ label }) => [
      [label + " shortcut", "settings.update"],
      [label + " works outside PLVS", "settings.update"],
      ["Reset " + label + " shortcut settings", "settings.update"],
    ]),
    ["retry open at login", "desktop.retryAutostart"],
    ["Open FireRedVAD official link", "ui.action"],
    ["copy agent control prompt starter", "desktop.copyPrompt"],
    ["Quick Tour", "ui.quickTour.start"],
    ["remote display", "display.startRemote"],
    ["remote display settings", "ui.decide"],
    ["close remote display settings", "ui.close"],
    ["remote display connection", "display.remoteConnection"],
    ["remote display:on", "display.stopRemote"],
    ["web display", "display.startWeb"],
    ["web display:on", "display.stopWeb"],
    ["forget ipad", "display.forget"],
    ["assign ipad to this workbench", "display.assign"],
    ["assign ipad to this workbench:on", "display.unassign"],
    ["rename ipad", "display.rename"],
    ["pair remote display", "display.showRemoteQr"],
    ["web display qr code", "display.showWebQr"],
    ["copy web display link", "display.copyWebLink"],
    ["Turn Display Off", "display.screenPower"],
    ["Wake Display", "display.screenPower"],
    ["Check", "firmware.check"],
    ["Try Again", "firmware.check"],
    ["View Update", "firmware.review"],
    ["Deny", "display.deny"],
    ["Allow", "display.allow"],
  ])
);

function inspectControls(root, table = METHOD_TABLE) {
  const unowned = [];
  const seen = new Set();
  for (const node of root.querySelectorAll(
    "button,input:not([type=hidden]),textarea,select,a[href],[role=button],[role=switch],[role=combobox],[role=slider],[role=checkbox],[role=menuitem]"
  )) {
    const label = node.getAttribute("aria-label") || node.textContent.trim();
    // Help buttons only disclose local instructions. Their label includes a summary.
    if (node.localName === "button" && node.getAttribute("aria-label")?.includes(" help: "))
      continue;
    const target = node.dataset.uiTarget?.startsWith("setting:")
      ? node.dataset.uiTarget.slice(8)
      : null;
    if (target) {
      settingsSurfaceControl(target);
      continue;
    }
    const key =
      ["remote display", "web display", "assign ipad to this workbench"].includes(label) &&
      node.checked
        ? label + ":on"
        : label;
    const route = actions.get(key);
    const method = commandEntryById.get(route)?.wireMethod;
    if (!method || typeof table[method]?.run !== "function") unowned.push([label, route]);
    seen.add(key);
  }
  return { unowned, seen };
}

it("rejects a new unregistered button even without a pointer target", () => {
  const root = document.createElement("div");
  const button = document.createElement("button");
  button.textContent = "Unknown operation";
  root.dataset.uiTarget = "setting:behavior.openAtLogin";
  root.append(button);
  expect(inspectControls(root).unowned).toEqual([["Unknown operation", undefined]]);
  button.textContent = "Allow";
  expect(inspectControls(root, {}).unowned).toEqual([["Allow", "display.allow"]]);
  button.textContent = "copy web display link";
  expect(inspectControls(root, {}).unowned).toEqual([
    ["copy web display link", "display.copyWebLink"],
  ]);
});

it("covers controls across Settings states", () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const display = {
    id: "board",
    model: "guition-jc1060p470c-i-w-y-lcd2",
    firmware: "0.1.0",
    resolution: [1024, 600],
  };
  vi.spyOn(device, "useHardwareDisplaySetting").mockReturnValue({
    hardwareDisplay: {
      enabled: true,
      displayId: display.id,
      displayModel: display.model,
      workbenchId: null,
      workbenchName: null,
    },
    setHardwareDisplay: vi.fn(),
  });
  vi.spyOn(device, "useHardwareDisplayCandidates").mockReturnValue([{ ...display, port: "test" }]);
  vi.spyOn(device, "useHardwareDisplayOverview").mockReturnValue({
    status: null,
    drivingWorkbench: null,
    chosenRunning: false,
    instances: ["Main", "Second"].map((workspaceId) => ({
      workspaceId,
      displayName: workspaceId,
      instanceId: workspaceId,
    })),
  });
  const hardware = vi.spyOn(device, "useOwnHardwareDisplayStatus").mockReturnValue({
    id: "connected",
    label: "Connected",
    detail: "",
    display,
    screen: { on: true, connectionId: 7 },
    firmwareUpdate: { connectionId: 7 },
  });
  const phone = vi.spyOn(remote, "useRemoteStatus").mockReturnValue({
    devices: [{ name: "iPad", assigned: true, generation: "one", alias: "" }],
    wireless: true,
  });
  const browser = vi.spyOn(web, "observeWebDisplay").mockImplementation((notify) => {
    notify({ available: true, running: true, url: "http://localhost/" });
    return () => {};
  });
  const props = {
    settingsOpen: true,
    setSettingsOpen: vi.fn(),
    appearance: "fixed",
    fixedThemeSelectValue: "plvs-dark",
    interfaceSize: "default",
    appVersion: "0.30.0",
    onOpenQuickTour: vi.fn(),
    updatePreferences: { autoCheck: true, autoDownload: false },
    agentControlStatus: { supported: true, cliInstalled: true, enabled: true, mcpSetup: "{}" },
    autostartError: "failed",
    retryAutostart: vi.fn(),
    autostartReady: false,
    firmwareSummary: { connectionId: 7, displayId: "board", id: "update", failed: true },
  };
  const seen = new Set();
  function check(view) {
    const ui = render(view);
    const remoteSettings = screen.queryByRole("button", { name: "remote display settings" });
    if (remoteSettings) fireEvent.click(remoteSettings);
    const report = inspectControls(document);
    expect(report.unowned).toEqual([]);
    for (const name of report.seen) seen.add(name);
    ui.unmount();
  }
  check(<SettingsPanel {...props} />);
  phone.mockReturnValue({
    devices: [{ name: "iPad", assigned: false, generation: "two", alias: "" }],
    wireless: true,
  });
  check(<SettingsPanel {...props} />);
  phone.mockReturnValue({ windows: true, wireless: false, usbSupported: true, devices: [] });
  check(<SettingsPanel {...props} />);
  phone.mockReturnValue({ wireless: true, devices: [] });
  hardware.mockReturnValue({
    id: "connected",
    label: "Connected",
    detail: "",
    display,
    screen: { on: false, connectionId: 7 },
    firmwareUpdate: { connectionId: 7 },
  });
  check(<SettingsPanel {...props} firmwareSummary={null} hasUpdate latestVersion="0.31.0" />);
  phone.mockReturnValue(null);
  browser.mockImplementation((notify) => {
    notify({ available: true, running: false });
    return () => {};
  });
  hardware.mockReturnValue({ id: "searching", label: "Searching", detail: "", display: null });
  check(
    <SettingsPanel
      {...props}
      agentControlStatus={{ supported: true, cliInstalled: true, enabled: false }}
    />
  );
  check(<CableApproval token="test" />);
  expect([...actions.keys()].filter((name) => !seen.has(name))).toEqual([]);
});

// The same label can mean different commands. Exercise the actual per-surface
// affordances including local drafts, uncommitted deletes and disabled actions.
it.each(["Workspace", "Dock"])(
  "keeps %s panel actions discoverable through edit and add states",
  (surface) => {
    const dock = surface === "Dock";
    const button = (name) => screen.getByRole("button", { name });
    const available = (name, method) => {
      expect(button(name)).toBeTruthy();
      expect(typeof METHOD_TABLE[commandEntryById.get(method).wireMethod]?.run).toBe("function");
    };
    render(
      dock ? (
        <DockModulesEditor
          panels={undefined}
          onHover={vi.fn()}
          modules={["level", "spectrum"]}
          onAdd={vi.fn()}
          onReset={vi.fn()}
          onRemove={vi.fn()}
          onRename={vi.fn()}
          onOpenSettings={vi.fn()}
          onReorder={vi.fn()}
        />
      ) : (
        <WorkspaceProvider>
          <DragProvider onDrop={vi.fn()}>
            <ModulesPopoverContent />
          </DragProvider>
        </WorkspaceProvider>
      )
    );
    const edit = dock ? "dock.layout.apply" : "panel.rename";
    available("Reset layout", dock ? "dock.layout.reset" : "workspace.reset");
    available("Rename Level Meter", edit);
    fireEvent.click(button("Rename Level Meter"));
    available("Save Level Meter name", edit);
    fireEvent.click(button("Cancel Level Meter rename"));
    fireEvent.click(button("Delete Level Meter"));
    available("Confirm delete Level Meter", dock ? "dock.layout.apply" : "workspace.applyLayout");
    fireEvent.click(button("Cancel delete Level Meter"));
    available("Add Panel", "ui.show.addPanel");
    fireEvent.click(button("Add Panel"));
    available("Loudness", dock ? "dock.layout.apply" : "panel.add");
  }
);
it("distinguishes a retiring Workbench from a remembered close choice", () => {
  const props = {
    open: true,
    onCancel: vi.fn(),
    onConfirm: vi.fn(),
    onRetry: vi.fn(),
    onSaveAndQuit: vi.fn(),
  };
  const { rerender } = render(<CloseConfirmDialog {...props} />);
  expect(screen.getByLabelText("remember this choice")).toBeTruthy();
  rerender(<CloseConfirmDialog {...props} multiple />);
  expect(screen.queryByLabelText("remember this choice")).toBeNull();
  fireEvent.click(screen.getByText("Save as Preset…"));
  expect(screen.getByLabelText("New preset name")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Save and Quit" }).hasAttribute("disabled")).toBe(true);
});
