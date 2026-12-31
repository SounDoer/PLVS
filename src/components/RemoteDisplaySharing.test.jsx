/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { tabForTip } from "../testing/dwell.js";
import { BlockingEditorsProvider } from "../hooks/BlockingEditorsContext.jsx";
import { UiNavigationProvider, useUiNavigation } from "../uiNavigation/UiNavigationContext.jsx";
import { invoke } from "@tauri-apps/api/core";
import qr from "qrcode";
import { CableApproval, RemoteDisplaySharing } from "./RemoteDisplaySharing.jsx";
import { remoteAction, useRemoteStatus } from "../ipc/remoteDisplay.js";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal()),
  invoke: vi.fn(),
}));
vi.mock("qrcode", () => ({
  default: { toDataURL: vi.fn(async () => "data:image/png;base64,AA==") },
}));

it("keeps the single-use code out of status and retires it when Settings closes", async () => {
  const running = { session: "first", wireless: true, paired: false };
  const invitation = { invite: "fixture", pin: "pin" };
  vi.mocked(invoke)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(running)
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
  expect(screen.queryByRole("switch")).toBeNull();
  await act(async () => {
    await remoteAction("status");
  });
  fireEvent.click(screen.getByRole("switch", { name: "remote display" }));
  fireEvent.click(await screen.findByRole("button", { name: "pair remote display" }));
  await screen.findByAltText("PLVS Remote pairing code");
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

it("retires a visible code on a network change and still offers direct pairing when discovery fails", async () => {
  const status = { session: "same", windows: true, usbSupported: true, paired: false };
  const online = { ...status, wireless: true, networkRevision: 1 };
  const moved = { ...online, networkRevision: 2, discoveryFailed: true };
  vi.mocked(invoke)
    .mockResolvedValueOnce({ ...status, networkPending: true })
    .mockResolvedValueOnce(online)
    .mockResolvedValueOnce({ ...online, invitation: { invite: "retired" } })
    .mockResolvedValueOnce(moved)
    .mockResolvedValueOnce(moved)
    .mockResolvedValueOnce({ ...moved, invitation: { invite: "fresh" } })
    .mockResolvedValueOnce(null);
  const ui = render(<RemoteDisplaySharing />);
  const refresh = () =>
    act(async () => {
      await remoteAction("status");
    });
  await refresh();
  expect(screen.getByRole("status").textContent).toBe("Connecting");
  expect(screen.queryByRole("alert")).toBeNull();
  await refresh();
  const pair = () => fireEvent.click(screen.getByRole("button", { name: "pair remote display" }));
  pair();
  await screen.findByAltText("PLVS Remote pairing code");
  expect(screen.getByText(/Windows Firewall/)).toBeTruthy();
  await refresh();
  expect(screen.queryByAltText("PLVS Remote pairing code")).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("still pair");
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith("remote_display", {
      action: "dismiss",
      token: "retired",
    })
  );
  pair();
  await screen.findByAltText("PLVS Remote pairing code");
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
      .mockResolvedValueOnce({ ...paired, devices: [{ ...tablet, display: { path: "USB" } }] });
    const ui = render(<RemoteDisplaySharing />);
    await act(async () => {
      await remoteAction("status");
    });
    expect(screen.getByRole("status").textContent).toBe("USB Only");
    expect(screen.getByRole("button", { name: "forget ipad" })).toBeTruthy();
    await act(async () => {
      await remoteAction("status");
    });
    expect(screen.getByRole("status").textContent).toBe("USB");
    ui.unmount();
  }
);

it("allows offline revocation without offering USB or a pairing code on Windows", async () => {
  const paired = {
    session: "windows",
    windows: true,
    devices: [tablet],
    wireless: false,
    usbSupported: false,
  };
  vi.mocked(invoke).mockResolvedValueOnce(paired).mockResolvedValueOnce(null);
  await act(async () => {
    await remoteAction("status");
  });
  const ui = render(<RemoteDisplaySharing />);
  expect(screen.getByRole("status").textContent).toBe("Offline");
  expect(screen.getByRole("alert").textContent).toContain("private IPv4");
  expect(screen.getByRole("alert").textContent).toContain("Apple Devices");
  expect(screen.queryByRole("button", { name: "pair remote display" })).toBeNull();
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
  fireEvent.click(screen.getByRole("checkbox", { name: /assign iphone/ }));
  await request("assign", "two");
  fireEvent.click(screen.getByRole("checkbox", { name: /assign ipad/ }));
  await request("unassign", "one");
  fireEvent.click(screen.getByRole("button", { name: "rename ipad" }));
  const field = screen.getByRole("textbox");
  fireEvent.change(field, { target: { value: "Studio" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await request("rename", "one", "Studio");
  ui.unmount();
});
