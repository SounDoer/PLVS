/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { tabForTip } from "../testing/dwell.js";
import { BlockingEditorsProvider } from "../hooks/BlockingEditorsContext.jsx";
import { UiNavigationProvider, useUiNavigation } from "../uiNavigation/UiNavigationContext.jsx";
import { invoke } from "@tauri-apps/api/core";
import qr from "qrcode";
import { CableApproval, RemoteDisplaySharing as SharingRow } from "./RemoteDisplaySharing.jsx";
import { WindowsUsbGuide } from "./UsbConnection.jsx";
import { observePersonalDisplay, remoteAction, useRemoteStatus } from "../ipc/remoteDisplay.js";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal()),
  invoke: vi.fn(),
}));
vi.mock("qrcode", () => ({
  default: { toDataURL: vi.fn(async () => "data:image/png;base64,AA==") },
}));

beforeEach(async () => {
  // Start with sharing stopped, including after a test left a guide open.
  vi.mocked(invoke).mockReset().mockResolvedValueOnce(null);
  await remoteAction("status");
  vi.mocked(invoke).mockClear();
});

function openSettings() {
  fireEvent.click(screen.getByRole("button", { name: "remote display settings" }));
  return screen.getByRole("dialog", { name: "Remote Display" });
}

function RemoteDisplaySharing({ settings = true }) {
  const status = useRemoteStatus();
  return (
    <>
      {settings && <SharingRow />}
      {status?.windows && <WindowsUsbGuide key={status.session} status={status} />}
    </>
  );
}

it("keeps a fresh code private and open when issuance reports an earlier interrupted scan", async () => {
  const running = { session: "first", wireless: true, paired: false, completedCodes: 1 };
  const invitation = { invite: "fixture", pin: "pin" };
  vi.mocked(invoke)
    .mockResolvedValueOnce(null)
    // The previous scan ended after the last poll but before this request.
    .mockResolvedValueOnce({ ...running, completedCodes: 0 })
    .mockResolvedValueOnce({ ...running, invitation })
    .mockResolvedValueOnce(running);
  function Status() {
    return <output data-testid="public-status">{JSON.stringify(useRemoteStatus())}</output>;
  }
  const ui = render(
    <>
      <Status />
      <RemoteDisplaySharing />
    </>
  );
  await act(async () => {
    await remoteAction("status");
  });
  fireEvent.click(screen.getByRole("switch", { name: "remote display" }));
  expect(screen.queryByRole("combobox")).toBeNull();
  openSettings();
  const pair = await screen.findByRole("button", { name: "pair remote display" });
  expect(screen.getByText("Ready").getAttribute("role")).toBe("status");
  expect(screen.getByText(/Connect via USB/)).toBeTruthy();
  fireEvent.click(pair);
  await screen.findByAltText("PLVS Remote pairing code");
  expect(screen.getByRole("dialog", { name: "pair remote display" }).textContent).toBe("");
  expect(qr.toDataURL).toHaveBeenCalledWith(JSON.stringify(invitation), expect.anything());
  expect(screen.getByTestId("public-status").textContent).toBe(JSON.stringify(running));
  ui.unmount();
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith("remote_display", {
      action: "dismiss",
      token: "fixture",
    })
  );
});

it("opens the manager for an Agent Control code and revokes it on close", async () => {
  const status = { session: "remote", wireless: true, completedCodes: 0 };
  vi.mocked(invoke)
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ ...status, invitation: { invite: "scoped" } })
    .mockResolvedValue(status);
  await remoteAction("status");
  let navigation;
  function Sharing() {
    navigation = useUiNavigation();
    return <RemoteDisplaySharing />;
  }
  render(
    <BlockingEditorsProvider>
      <UiNavigationProvider>
        <Sharing />
      </UiNavigationProvider>
    </BlockingEditorsProvider>
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => navigation.activeControl("remoteQr").setOpen(true));
  await screen.findByAltText("PLVS Remote pairing code");
  expect(navigation.inspectUi().surfaces.at(-1)?.kind).toBe("remoteDisplay");
  expect(invoke).toHaveBeenCalledWith("remote_display", { action: "showCode", token: "remote" });
  fireEvent.click(screen.getByRole("button", { name: "close remote display settings" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith("remote_display", {
      action: "dismiss",
      token: "scoped",
    })
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(navigation.activeControl("remoteQr").open).toBe(false);
});

it("keeps both switches in sync and leaves the connection preference accessible while off", async () => {
  const idle = { running: false, enabled: false, session: "idle", devices: [], usbOnly: true };
  vi.mocked(invoke).mockImplementation(async (_, args) =>
    "action" in args && args.action === "start"
      ? { ...idle, session: "started", running: true, enabled: true, usbSupported: true }
      : idle
  );
  await remoteAction("status");
  render(<RemoteDisplaySharing />);
  const outer = /** @type {HTMLInputElement} */ (
    screen.getByRole("switch", { name: "remote display" })
  );
  expect(outer.checked).toBe(false);
  const dialog = openSettings();
  expect(dialog.textContent).not.toContain("Paired Devices");
  expect(screen.queryByRole("button", { name: /help|pair remote display/ })).toBeNull();
  const connection = screen.getByRole("combobox");
  expect(connection.textContent).toBe("USB Only");
  fireEvent.keyDown(connection, { key: "ArrowDown" });
  const option = screen.getByRole("option", { name: /USB Only/ });
  expect(option.textContent).toContain("Disconnect Wi-Fi devices");
  fireEvent.keyDown(option, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByRole("combobox").textContent).toBe("USB Only");
  fireEvent.click(screen.getByRole("switch", { name: "remote display" }));
  await screen.findByText(/USB data cable/);
  expect(outer.checked).toBe(true);
  expect(screen.queryByRole("button", { name: "pair remote display" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "close remote display settings" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "remote display settings" })
    )
  );
  fireEvent.click(outer);
  await waitFor(() => expect(outer.checked).toBe(false));
  openSettings();
  expect(screen.getByRole("switch", { name: "remote display", checked: false })).toBeTruthy();
  expect(screen.queryByText(/USB data cable/)).toBeNull();
});

it("reports a pairing code failure instead of leaving an empty popover", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({ session: "first", wireless: true })
    .mockRejectedValueOnce(new Error("Connection unavailable"));
  await remoteAction("status");
  const ui = render(<RemoteDisplaySharing />);
  openSettings();
  fireEvent.click(screen.getByRole("button", { name: "pair remote display" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/try again/i);
  expect(screen.queryByAltText("PLVS Remote pairing code")).toBeNull();
  ui.unmount();
});

it("keeps both USB decisions out of generic navigation without changing local Escape", async () => {
  vi.mocked(invoke).mockClear().mockResolvedValue(null);
  let navigation;
  function Approval() {
    navigation = useUiNavigation();
    return <CableApproval token="pending" />;
  }
  render(
    <BlockingEditorsProvider>
      <UiNavigationProvider>
        <Approval />
      </UiNavigationProvider>
    </BlockingEditorsProvider>
  );
  const { topSurfaceId, uiGeneration, surfaces } = navigation.inspectUi();
  const params = {
    surfaceId: topSurfaceId,
    expectedUiGeneration: uiGeneration,
    expectedRevision: null,
  };
  expect(surfaces.at(-1).supportedActions).toEqual([]);
  expect(surfaces.at(-1).choices ?? []).toEqual([]);
  await expect(navigation.cancelSurface(params)).rejects.toMatchObject({
    reason: "uiActionUnavailable",
  });
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("remote_display", { action: "deny", token: "pending" })
  );
});

it.each([
  ["a network change with failed discovery", { networkRevision: 2, discoveryFailed: true }],
  ["an interrupted scan on the same network", { completedCodes: 1 }],
])("retires the visible code and allows a fresh scan after %s", async (_, change) => {
  const status = { session: "same", windows: true, usbSupported: true, paired: false };
  const online = { ...status, wireless: true, networkRevision: 1, completedCodes: 0 };
  const refreshed = { ...online, ...change };
  vi.mocked(invoke)
    .mockResolvedValueOnce({ ...status, networkPending: true })
    .mockResolvedValueOnce(online)
    .mockResolvedValueOnce({ ...online, invitation: { invite: "retired" } })
    .mockResolvedValueOnce(refreshed)
    .mockResolvedValueOnce(refreshed)
    .mockResolvedValueOnce({ ...refreshed, invitation: { invite: "fresh" } })
    .mockResolvedValueOnce(null);
  const ui = render(<RemoteDisplaySharing />);
  const refresh = () =>
    act(async () => {
      await remoteAction("status");
    });
  await refresh();
  expect(screen.queryByRole("combobox")).toBeNull();
  openSettings();
  expect(screen.getByRole("status").textContent).toBe("Connecting");
  expect(screen.queryByRole("alert")).toBeNull();
  await refresh();
  const pair = () => fireEvent.click(screen.getByRole("button", { name: "pair remote display" }));
  pair();
  await screen.findByAltText("PLVS Remote pairing code");
  expect(screen.getByRole("dialog", { name: "pair remote display" }).textContent).toBe("");
  await refresh();
  expect(screen.queryByAltText("PLVS Remote pairing code")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith("remote_display", {
      action: "dismiss",
      token: "retired",
    })
  );
  pair();
  await screen.findByAltText("PLVS Remote pairing code");
  expect(screen.getByRole("dialog", { name: "pair remote display" }).textContent).toBe("");
  expect(qr.toDataURL).toHaveBeenLastCalledWith(
    JSON.stringify({ invite: "fresh" }),
    expect.anything()
  );
  ui.unmount();
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith("remote_display", {
      action: "dismiss",
      token: "fresh",
    })
  );
});

it("binds each USB decision to the prompt the user actually saw", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  const ui = render(<CableApproval token="one" />);
  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith("remote_display", { action: "deny", token: "one" })
  );
  ui.rerender(<CableApproval token="two" />);
  fireEvent.click(screen.getByRole("button", { name: "Allow" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith("remote_display", { action: "allow", token: "two" })
  );
});

const tablet = { name: "iPad", assigned: true, generation: "one", alias: "" };

it.each([false, true])(
  "shows USB Only without a wireless listener (Windows %s)",
  async (windows) => {
    const paired = {
      session: "second",
      windows,
      devices: [tablet],
      wireless: false,
      usbSupported: true,
    };
    vi.mocked(invoke)
      .mockResolvedValueOnce(paired)
      .mockResolvedValueOnce({ ...paired, devices: [{ ...tablet, display: { path: "USB" } }] })
      .mockResolvedValueOnce(paired);
    const ui = render(<RemoteDisplaySharing />);
    await act(async () => {
      await remoteAction("status");
    });
    openSettings();
    expect(screen.getByRole("status").textContent).toBe("USB Only");
    expect(screen.getByRole("alert").textContent).toContain("USB is still available");
    expect(screen.getByRole("button", { name: "forget ipad" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /USB|usb connection help/ })).toBeNull();
    await act(async () => {
      await remoteAction("status");
    });
    expect(screen.getByRole("status").textContent).toBe("1 Connected");
    expect(screen.getAllByText("USB")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Set Up USB/ })).toBeNull();
    await act(async () => {
      await remoteAction("status");
    });
    expect(screen.getByText("Offline")).toBeTruthy();
    expect(screen.getByRole("checkbox", { checked: true })).toBeTruthy();
    ui.unmount();
  }
);

it("yields to cable approval and keeps QR pairing available when a cable joins a Wi-Fi session", async () => {
  const wireless = { ...tablet, display: { path: "Wi-Fi" } };
  const status = {
    session: "mixed",
    windows: true,
    wireless: true,
    usbSupported: true,
    devices: [wireless],
  };
  const wired = { ...tablet, generation: "two", name: "iPhone", display: { path: "USB" } };
  vi.mocked(invoke)
    .mockReset()
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ ...status, approval: "pending" })
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ ...status, devices: [wireless, wired] });
  const refresh = () =>
    act(async () => {
      await remoteAction("status");
    });
  await refresh();
  render(<RemoteDisplaySharing />);
  openSettings();
  expect(screen.getByRole("status").textContent).toBe("1 Connected");
  expect(screen.getAllByText("Wi-Fi")).toHaveLength(1);
  await refresh();
  expect(screen.queryByRole("dialog", { name: "USB Connection" })).toBeNull();
  await refresh();
  await refresh();
  expect(screen.getByRole("status").textContent).toBe("2 Connected");
  expect(screen.queryByRole("button", { name: "Set Up USB" })).toBeNull();
  expect(screen.getByRole("button", { name: "pair remote display" }).hasAttribute("disabled")).toBe(
    false
  );
  expect(invoke).not.toHaveBeenCalledWith("remote_usb_setup", expect.anything());
});

it("explains offline connections without issuing a code or blocking revocation on Windows", async () => {
  const paired = {
    session: "windows",
    windows: true,
    devices: [tablet],
    wireless: false,
    usbSupported: false,
  };
  vi.mocked(invoke)
    .mockResolvedValueOnce(paired)
    .mockResolvedValueOnce("appleDevices")
    .mockResolvedValueOnce(null);
  await act(async () => {
    await remoteAction("status");
  });
  const ui = render(<RemoteDisplaySharing />);
  openSettings();
  expect(screen.getByRole("status").textContent).toBe("Offline");
  expect(screen.getByRole("alert").textContent).toContain("No local network");
  expect(screen.queryByText(/private IPv4|USB icon/)).toBeNull();
  expect(screen.queryByRole("button", { name: "pair remote display" })).toBeNull();
  vi.mocked(invoke).mockClear();
  for (const [name, message] of [
    ["Set Up USB", "Apple Devices"],
    [/qr code help/, "trusted local network"],
  ]) {
    const trigger = screen.getByRole("button", { name });
    fireEvent.click(trigger);
    await screen.findByText(new RegExp(message));
    expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
  }
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ["remote_usb_setup", { session: "windows", action: "check" }],
  ]);
  vi.mocked(invoke).mockReset().mockRejectedValueOnce("Could not stop sharing.");
  fireEvent.click(screen.getByRole("switch", { name: "remote display" }));
  await screen.findByText("Could not stop sharing.");
  expect(screen.getByRole("button", { name: "Set Up USB" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "close remote display settings" }));
  expect(screen.getByRole("button", { name: "Set Up USB" })).toBeTruthy();
  openSettings();
  vi.mocked(invoke).mockResolvedValueOnce("appleDevices");
  fireEvent.click(screen.getByRole("button", { name: "Set Up USB" }));
  await screen.findByText(/Apple Devices/);
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
  vi.mocked(invoke)
    .mockReset()
    .mockResolvedValueOnce({ ...paired, usbOnly: true })
    .mockResolvedValueOnce(null);
  await act(async () => {
    await remoteAction("status");
  });
  expect(screen.queryByRole("button", { name: /qr code help|pair remote display/ })).toBeNull();
  expect(screen.getByRole("combobox", { name: "remote display connection" }).textContent).toBe(
    "USB Only"
  );
  fireEvent.click(screen.getByRole("button", { name: "forget ipad" }));
  expect(screen.getByRole("alertdialog").textContent).not.toMatch(/Mac|USB/);
  fireEvent.click(screen.getByRole("button", { name: "Forget Device" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith("remote_display", {
      action: "forget",
      token: JSON.stringify({ session: "windows", generation: "one" }),
    })
  );
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  ui.unmount();
});

it("allows dismissal but never exposes installation as a generic decision or reuses an old check", async () => {
  const session = "dismiss";
  vi.mocked(invoke)
    .mockReset()
    .mockResolvedValueOnce({ session, windows: true, usbSupported: false })
    .mockResolvedValueOnce("available")
    .mockResolvedValueOnce("service");
  await act(async () => {
    await remoteAction("status");
  });
  let navigation;
  function Sharing() {
    navigation = useUiNavigation();
    return <RemoteDisplaySharing />;
  }
  render(
    <BlockingEditorsProvider>
      <UiNavigationProvider>
        <Sharing />
      </UiNavigationProvider>
    </BlockingEditorsProvider>
  );
  const usb = screen.getByRole("button", { name: "Set Up USB" });
  fireEvent.click(usb);
  await screen.findByRole("button", { name: "Install" });
  const surface = navigation.inspectUi().surfaces.at(-1);
  expect(surface.supportedActions).toEqual(["cancel"]);
  expect(surface.choices ?? []).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement).toBe(usb));
  fireEvent.click(usb);
  await screen.findByText(/Apple Mobile Device Service is installed/);
  expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith("remote_usb_setup", { session, action: "install" });
});

function cableStatus(session) {
  const status = { session, windows: true, usbSupported: true };
  return async (stage, generation = 1, extra = {}) => {
    vi.mocked(invoke).mockResolvedValueOnce({
      ...status,
      usbGuide: stage ? { generation, stage } : null,
      ...extra,
    });
    await act(async () => {
      await remoteAction("status");
    });
  };
}

it("guides a photo-only cable outside Settings once per plug and never starts an update", async () => {
  const session = "driver";
  const send = cableStatus(session);
  vi.mocked(invoke).mockReset();
  await send("detecting");
  const ui = render(<RemoteDisplaySharing settings={false} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  await send("ready");
  expect(screen.queryByRole("dialog")).toBeNull();
  await send(null);
  await send("waiting", 2);
  expect(screen.getByRole("progressbar", { name: "usb driver setup" })).toBeTruthy();
  // A scan gap hides the guide but is not a user dismissal.
  await send(null);
  expect(screen.queryByRole("dialog")).toBeNull();
  await send("waiting", 2);
  const dialog = screen.getByRole("dialog", { name: "USB Connection" });
  expect(screen.getByRole("progressbar", { name: "usb driver setup" })).toBeTruthy();
  await send("repair", 2);
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(invoke).not.toHaveBeenCalledWith("remote_usb_setup", expect.anything());
  vi.mocked(invoke).mockResolvedValueOnce("unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Open Windows Update" }));
  expect(invoke).toHaveBeenLastCalledWith("remote_usb_setup", { session, action: "windowsUpdate" });
  expect(await screen.findByRole("alert")).toBeTruthy();
  await send("ready", 2, { approval: "candidate" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await send(null);
  await send("waiting", 3);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  // Two attached phones temporarily hide the guide. The same phone remains.
  await send(null);
  await send("waiting", 3);
  expect(screen.queryByRole("dialog")).toBeNull();
  await send("repair", 3);
  expect(screen.queryByRole("dialog")).toBeNull();
  ui.rerender(<RemoteDisplaySharing />);
  fireEvent.click(screen.getByRole("button", { name: "Set Up USB" }));
  expect(screen.getByRole("button", { name: "Open Windows Update" })).toBeTruthy();
  await send(null);
  await send("ready", 3);
  expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  await send(null);
  expect(screen.queryByRole("dialog")).toBeNull();
  await send("waiting", 4);
  expect(screen.getByRole("progressbar")).toBeTruthy();
  vi.mocked(invoke).mockResolvedValueOnce(null);
  await act(async () => {
    await remoteAction("stop");
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  ui.unmount();
});

it.each(["dismissed", "open"])(
  "keeps the first phone's guide %s when a second phone prevents identification",
  async (decision) => {
    vi.mocked(invoke).mockReset();
    const send = cableStatus("two-phones-" + decision);
    await send("waiting", 1);
    const ui = render(<RemoteDisplaySharing />);
    expect(screen.getByRole("progressbar")).toBeTruthy();
    if (decision === "dismissed") fireEvent.click(screen.getByRole("button", { name: "Close" }));

    // The scanner cannot identify a single phone while both are connected.
    await send(null);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Set Up USB" })).toBeNull();

    if (decision === "dismissed") {
      await send("waiting", 1);
      expect(screen.queryByRole("dialog")).toBeNull();
      await send("repair", 1);
      expect(screen.queryByRole("dialog")).toBeNull();
    } else {
      await send("ready", 1);
      expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    }
    await send(null);
    await send("waiting", 2);
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith("remote_usb_setup", expect.anything());
    ui.unmount();
  }
);

it("checks for missing Apple support on attachment without installing it", async () => {
  const session = "service";
  vi.mocked(invoke)
    .mockReset()
    .mockResolvedValueOnce({
      session,
      windows: true,
      usbSupported: false,
      usbGuide: { generation: 1, stage: "service" },
    })
    .mockResolvedValueOnce("available");
  await act(async () => {
    await remoteAction("status");
  });
  const ui = render(<RemoteDisplaySharing settings={false} />);
  expect(await screen.findByRole("button", { name: "Install" })).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith("remote_usb_setup", { session, action: "check" });
  expect(invoke).not.toHaveBeenCalledWith("remote_usb_setup", { session, action: "install" });
  ui.unmount();
});

it("keeps setup in one dialog and waits for an actual provider before showing USB instructions", async () => {
  const initial = { session: "setup", windows: true, usbSupported: false, wireless: true };
  let finish;
  const installer = new Promise((resolve) => {
    finish = resolve;
  });
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (command, args) => {
      if (command === "remote_display") return initial;
      return "action" in args && args.action === "check" ? "available" : installer;
    });
  await act(async () => {
    await remoteAction("status");
  });
  const mount = () => render(<RemoteDisplaySharing />);
  let ui = mount();
  try {
    expect(invoke).not.toHaveBeenCalledWith("remote_usb_setup", expect.anything());
    const usb = screen.getByRole("button", { name: "Set Up USB" });
    fireEvent.click(usb);
    const dialog = screen.getByRole("dialog", { name: "USB Connection" });
    expect(screen.getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(false);
    const button = await screen.findByRole("button", { name: "Install" });
    const native = readFileSync("src-tauri/src/remote_display/setup.rs", "utf8");
    const version = native.match(/const VERSION: &str = "([\d.]+)"/)?.[1];
    expect(version).toBeTruthy();
    expect(dialog.textContent).toContain(version);
    expect(dialog.textContent).toContain("40 MB");
    expect(invoke).toHaveBeenLastCalledWith("remote_usb_setup", {
      session: "setup",
      action: "check",
    });
    fireEvent.click(button);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(usb.hasAttribute("disabled")).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith("remote_usb_setup", {
      session: "setup",
      action: "install",
    });
    ui.unmount();
    ui = mount();
    expect(screen.getByRole("progressbar", { name: "usb installation" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "remote display settings", hidden: true })
    ).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await act(async () => {
      await remoteAction("status");
    });
    expect(screen.getByRole("dialog").textContent).toContain("Installing");
    expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
    await act(async () => {
      finish("finished");
    });
    expect(screen.getByText(/Setup finished/)).toBeTruthy();
    expect(screen.getByText(/still cannot find/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
    expect(screen.getByRole("button", { name: "Apple Devices in Microsoft Store" })).toBeTruthy();
    expect(screen.queryByText(/USB data cable/)).toBeNull();
    vi.mocked(invoke).mockResolvedValueOnce({ ...initial, usbSupported: true });
    await act(async () => {
      await remoteAction("status");
    });
    expect(screen.queryByText(/Setup finished/)).toBeNull();
    expect(screen.getByText(/USB data cable/)).toBeTruthy();
    expect(screen.getByText(/Pair Using USB/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    openSettings();
    expect(screen.getByRole("button", { name: "pair remote display" })).toBeTruthy();
  } finally {
    finish("canceled");
    ui.unmount();
  }
});

it.each(["noWinget", "failed", "canceled", "unavailable", "service", "itunes", "busy"])(
  "keeps Windows USB setup user initiated when the result is %s",
  async (result) => {
    const session = "test-" + result;
    const offer = result === "failed" || result === "canceled" || result === "busy";
    vi.mocked(invoke)
      .mockReset()
      .mockImplementation(async (cmd, args) => {
        if (cmd === "remote_display")
          return { session, windows: true, wireless: true, usbSupported: false };
        if (!("action" in args)) throw Error("Missing setup action");
        if (args.action === "check") return offer ? "available" : result;
        if (args.action === "store") return "storeOpened";
        return result;
      });
    await act(async () => {
      await remoteAction("status");
    });
    const ui = render(<RemoteDisplaySharing />);
    try {
      const usb = screen.getByRole("button", { name: "Set Up USB" });
      await act(async () => {
        fireEvent.click(usb);
      });
      expect(invoke).not.toHaveBeenCalledWith("remote_usb_setup", { session, action: "install" });
      if (offer) {
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "Install" }));
        });
        expect(invoke).toHaveBeenCalledWith("remote_usb_setup", { session, action: "install" });
        if (result === "busy") {
          expect(await screen.findByText(/Another setup is in progress/)).toBeTruthy();
          expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
          fireEvent.click(screen.getByRole("button", { name: "Close" }));
          fireEvent.click(usb);
          await screen.findByRole("button", { name: "Install" });
        }
        expect(
          screen.getByRole("button", { name: result === "failed" ? "Try Again" : "Install" })
        ).toBeTruthy();
      } else {
        expect(screen.queryByRole("button", { name: /Install|Try Again/ })).toBeNull();
      }
      const store = screen.queryByRole("button", { name: "Apple Devices in Microsoft Store" });
      expect(invoke).not.toHaveBeenCalledWith("remote_usb_setup", { session, action: "store" });
      if (result === "noWinget" || result === "failed") {
        expect(store).toBeTruthy();
        await act(async () => {
          fireEvent.click(store);
        });
        expect(invoke).toHaveBeenLastCalledWith("remote_usb_setup", { session, action: "store" });
      } else expect(store).toBeNull();
    } finally {
      ui.unmount();
    }
  }
);

it("requires a matching native claim from a connected paired host", async () => {
  const status = {
    devices: [
      {
        ...tablet,
        display: { path: "USB", controls: { pending: { claimed: true, token: "current" } } },
      },
    ],
  };
  vi.mocked(invoke)
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce(null);
  expect(await remoteAction("claimLive", "old")).toBe(false);
  expect(await remoteAction("claimLive", "current")).toBe(true);
  expect(await remoteAction("claimLive", "current")).toBe(false);
});

it("reveals the full numbered name before revoking a device with a clipped label", async () => {
  const name = "Recording Suite Monitor " + "W".repeat(40) + " 2";
  vi.mocked(invoke).mockResolvedValue({
    session: "office",
    wireless: true,
    devices: [{ ...tablet, name }],
  });
  await act(async () => {
    await remoteAction("status");
  });
  const overflow = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(600);
  const ui = render(<RemoteDisplaySharing />);
  openSettings();
  try {
    const label = screen.getByText((_, node) => node.textContent === name);
    tabForTip(label);
    expect(screen.getByRole("tooltip").textContent).toBe(name);
    fireEvent.click(screen.getByRole("button", { name: "forget " + name.toLowerCase() }));
    expect(screen.getByRole("alertdialog").textContent).toContain(name);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(invoke).not.toHaveBeenCalledWith(
      "remote_display",
      expect.objectContaining({ action: "forget" })
    );
  } finally {
    ui.unmount();
    overflow.mockRestore();
  }
});

async function publishNames(alias) {
  vi.mocked(invoke).mockResolvedValue({
    session: "office",
    wireless: true,
    devices: [
      { ...tablet, name: alias, alias },
      { ...tablet, generation: "two", name: "Phone" },
    ],
  });
  await act(async () => {
    await remoteAction("status");
  });
}

it("keeps Forget on the same device and displays its latest name across Workbenches", async () => {
  await publishNames("Desk");
  const ui = render(<RemoteDisplaySharing />);
  openSettings();
  try {
    fireEvent.click(screen.getByRole("button", { name: "forget desk" }));
    await publishNames("Control Room");
    const confirmation = screen.getByRole("alertdialog");
    expect(confirmation.textContent).toContain("Control Room");
    expect(confirmation.textContent).not.toContain("Desk");
    fireEvent.click(screen.getByRole("button", { name: "Forget Device" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenLastCalledWith("remote_display", {
        action: "forget",
        token: JSON.stringify({ session: "office", generation: "one" }),
      })
    );
  } finally {
    ui.unmount();
  }
});

it.each(["blur", "edit", "before poll", "cancel"])(
  "preserves a newer alias on %s in the original Workbench",
  async (mode) => {
    await publishNames("Desk");
    const ui = render(<RemoteDisplaySharing />);
    openSettings();
    try {
      fireEvent.click(screen.getByRole("button", { name: "rename desk" }));
      const input = screen.getByRole("textbox");
      if (mode !== "blur") fireEvent.change(input, { target: { value: "Local" } });
      if (mode === "before poll") {
        vi.mocked(invoke).mockResolvedValue({
          session: "office",
          wireless: true,
          devices: [{ ...tablet, alias: "Control Room", name: "Control Room" }],
        });
      } else await publishNames("Control Room");
      vi.mocked(invoke).mockClear();
      await act(async () => {
        if (mode === "cancel") fireEvent.keyDown(input, { key: "Escape" });
        else input.blur();
      });
      expect(invoke).not.toHaveBeenCalledWith(
        "remote_display",
        expect.objectContaining({ action: "rename" })
      );
      expect(screen.getByRole("button", { name: "rename control room" })).toBeTruthy();
      if (mode === "edit" || mode === "before poll")
        expect(screen.getByRole("alert").textContent).toMatch(/changed/i);
      else expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      ui.unmount();
    }
  }
);

it("pairs additional devices and edits only the selected assignment or alias", async () => {
  const phone = { name: "iPhone", assigned: false, elsewhere: true, generation: "two", alias: "" };
  const status = { session: "office", wireless: true, devices: [tablet, phone] };
  vi.mocked(invoke).mockResolvedValue(status);
  await act(async () => {
    await remoteAction("status");
  });
  const ui = render(<RemoteDisplaySharing />);
  openSettings();
  const request = (action, generation, alias = undefined) =>
    waitFor(() =>
      expect(invoke).toHaveBeenLastCalledWith("remote_display", {
        action,
        token: JSON.stringify({
          session: "office",
          generation,
          alias,
          expectedAlias: action === "rename" ? tablet.alias : undefined,
        }),
      })
    );
  expect(screen.getByRole("button", { name: "pair remote display" })).toBeTruthy();
  expect(screen.getByText("Other Workbench")).toBeTruthy();
  tabForTip(screen.getByRole("checkbox", { name: /assign iphone/ }));
  expect(screen.getByRole("tooltip").textContent).toBe("Move to This Workbench");
  fireEvent.click(screen.getByRole("checkbox", { name: /assign iphone/ }));
  await request("assign", "two");
  fireEvent.click(screen.getByRole("checkbox", { name: /assign ipad/ }));
  await request("unassign", "one");
  fireEvent.click(screen.getByRole("button", { name: "rename ipad" }));
  const field = screen.getByRole("textbox");
  fireEvent.change(field, { target: { value: "Studio" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await request("rename", "one", "Studio");
  vi.mocked(invoke).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "rename ipad" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Discard" } });
  fireEvent.click(screen.getByRole("button", { name: "cancel rename" }));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "rename ipad" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Desk" } });
  fireEvent.click(screen.getByRole("button", { name: "save rename" }));
  await request("rename", "one", "Desk");
  ui.unmount();
});

it("keeps sharing off while managing paired devices and hides wireless actions in USB Only", async () => {
  const idle = {
    running: false,
    session: "idle",
    usbOnly: true,
    devices: [{ generation: "one", name: "iPad", alias: "", assigned: true }],
  };
  vi.mocked(invoke).mockResolvedValue(idle);
  await remoteAction("status");
  const ui = render(<RemoteDisplaySharing />);
  openSettings();
  expect(screen.getByRole("checkbox", { name: /assign ipad/ }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole("combobox", { name: "remote display connection" }).textContent).toBe(
    "USB Only"
  );
  expect(screen.queryByRole("button", { name: /pair remote display|qr code help/ })).toBeNull();
  expect(screen.getByRole("button", { name: "rename ipad" }).hasAttribute("disabled")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "forget ipad" }));
  fireEvent.click(screen.getByRole("button", { name: "Forget Device" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("remote_display", {
      action: "forget",
      token: JSON.stringify({ session: "idle", generation: "one" }),
    })
  );
  expect(invoke).not.toHaveBeenCalledWith(
    "remote_display",
    expect.objectContaining({ action: "start" })
  );
  ui.unmount();
});

it("recovers saved sharing without opening Settings and stops retrying after opt-out", async () => {
  vi.useFakeTimers();
  const waiting = { enabled: true, running: false, unavailable: true };
  const stopped = { ...waiting, enabled: false };
  vi.mocked(invoke)
    .mockResolvedValueOnce(waiting)
    .mockResolvedValueOnce({ enabled: true, running: true })
    .mockResolvedValueOnce(waiting)
    .mockResolvedValueOnce(stopped);
  const observe = observePersonalDisplay();
  function State() {
    const status = useRemoteStatus();
    return <output>{status?.running ? "Running" : "Idle"}</output>;
  }
  const ui = render(<State />);
  try {
    await act(() => vi.advanceTimersByTimeAsync(2999));
    expect(screen.getByText("Idle")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByText("Running")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(screen.getByText("Idle")).toBeTruthy();
    await act(() => remoteAction("stop"));
    vi.mocked(invoke).mockClear();
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    observe();
    ui.unmount();
    vi.useRealTimers();
  }
});

it.each([false, true])(
  "allows stopping when pairings become unavailable (running=%s)",
  async (running) => {
    const blocked = {
      session: "blocked",
      running,
      enabled: true,
      unavailable: true,
      usbOnly: true,
      devices: [],
    };
    vi.mocked(invoke).mockImplementation(async (_, params) =>
      params && "action" in params && params.action === "stop"
        ? { ...blocked, session: "stopped", enabled: false, running: false }
        : blocked
    );
    await remoteAction("status");
    const ui = render(<RemoteDisplaySharing />);
    const toggle = screen.getByRole("switch", { name: "remote display", checked: true });
    expect(screen.getByRole("alert").textContent).toMatch(
      running ? /saved pairings/i : /automatic sharing/i
    );
    expect(screen.queryByRole("button", { name: "Set Up USB" })).toBeNull();
    expect(screen.queryByRole("button", { name: "pair remote display" })).toBeNull();
    fireEvent.click(toggle);
    await screen.findByRole("switch", { name: "remote display", checked: false });
    expect(invoke).toHaveBeenCalledWith("remote_display", { action: "stop", token: "blocked" });
    expect(invoke).not.toHaveBeenCalledWith(
      "remote_display",
      expect.objectContaining({ action: "start" })
    );
    ui.unmount();
  }
);
