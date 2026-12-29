/** @vitest-environment jsdom */
import { expect, it, vi, afterEach } from "vitest";
import { render } from "@testing-library/react";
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
// Keep gaps explicit until the corresponding operation is available.
const actions = new Map(
  /** @type {[string,string][]} */ ([
    ["Close settings", "ui.close"],
    ["Open at Login", "settings.update"],
    ...KEYBOARD_SHORTCUT_ACTIONS.flatMap(({ label }) => [
      [label + " shortcut", "settings.update"],
      [label + " works outside PLVS", "settings.update"],
      ["Reset " + label + " shortcut settings", "settings.update"],
    ]),
    ["retry open at login", "gap:autostart initialization"],
    ["Open FireRedVAD official link", "ui.action"],
    ["copy agent control prompt starter", "gap:copy prompt"],
    ["Quick Tour", "ui.quickTour.start"],
    ["remote display", "display.startRemote"],
    ["remote display:on", "display.stopRemote"],
    ["web display", "display.startWeb"],
    ["web display:on", "display.stopWeb"],
    ["forget remote device", "display.forget"],
    ["pair remote display", "restricted:invitation"],
    ["web display qr code", "restricted:invitation"],
    ["copy web display link", "restricted:invitation"],
    ["Turn Display Off", "tray.activate"],
    ["Wake Display", "tray.activate"],
    ["Check", "gap:manual firmware lookup"],
    ["Try Again", "gap:firmware retry without active Status"],
    ["View Update", "ui.action"],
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
    // Tooltip buttons have no product mutation. Their label includes the explanation.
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
      ["remote display", "web display"].includes(label) && node.checked ? label + ":on" : label;
    const route = actions.get(key);
    if (
      !route ||
      (!(commandEntryById.has(route) && table[route]?.run) && !/^(gap|restricted):.+/.test(route))
    )
      unowned.push([label, route]);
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
  expect(inspectControls(root, {}).unowned).toEqual([]);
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
  const phone = vi
    .spyOn(remote, "useRemoteStatus")
    .mockReturnValue({ paired: true, wireless: true });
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
    const report = inspectControls(document);
    expect(report.unowned).toEqual([]);
    for (const name of report.seen) seen.add(name);
    ui.unmount();
  }
  check(<SettingsPanel {...props} />);
  phone.mockReturnValue({ wireless: true, paired: false });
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
