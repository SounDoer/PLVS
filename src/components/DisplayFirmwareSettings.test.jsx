/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useFirmwareUpdates } from "../hardwareDisplay/firmware/useFirmwareUpdates.js";
import { firmwareDetails } from "./UpdateSurfaces.jsx";
import { UpdateDialog } from "./UpdateDialog.jsx";
import { DisplayFirmwareSettings } from "./SettingsContent.jsx";
import {
  checkDisplayFirmware,
  installDisplayFirmware,
  onDisplayFirmwareProgress,
} from "../ipc/hardwareDisplay.js";

vi.mock("../ipc/hardwareDisplay.js", async (importOriginal) => ({
  ...(await importOriginal()),
  cachedDisplayFirmware: vi.fn(async () => null),
  cancelBackgroundFirmware: vi.fn(async () => {}),
  checkDisplayFirmware: vi.fn(),
  installDisplayFirmware: vi.fn(),
  onDisplayFirmwareProgress: vi.fn(async () => () => {}),
}));

const display = {
  firmwareUpdate: { connectionId: 71 },
  display: { id: "screen-id", model: "guition-jc1060p470c-i-w-y-lcd2", firmware: "0.6.0" },
};

function Harness() {
  const controls = useFirmwareUpdates(display, null, true, true);
  const details = controls.state.details ? firmwareDetails(controls.state) : null;
  return (
    <>
      <DisplayFirmwareSettings
        status={display}
        summary={controls.summary}
        onRequest={controls.request}
      />
      {details && (
        <UpdateDialog
          {...details}
          open
          onCancel={controls.dismiss}
          onConfirm={() => controls.confirm(details.targetId)}
          onRestart={vi.fn()}
          openExternalUrl={vi.fn()}
        />
      )}
    </>
  );
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => vi.resetAllMocks());

it("checks the connected board and waits for confirmation before downloading", async () => {
  vi.mocked(checkDisplayFirmware).mockResolvedValue({
    status: "available",
    id: "verified-offer",
    model: display.display.model,
    version: "0.7.0",
    notes: "Improve reconnection.",
  });
  let sendProgress;
  vi.mocked(onDisplayFirmwareProgress).mockImplementation(async (listener) => {
    sendProgress = listener;
    return () => {};
  });
  let finish;
  vi.mocked(installDisplayFirmware).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );

  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  expect(checkDisplayFirmware).toHaveBeenCalledWith({
    displayId: "screen-id",
    connectionId: 71,
    automatic: false,
  });
  const action = await screen.findByRole("button", { name: "View Update" });
  const row = within(action.closest("[data-settings-row]"));
  expect(row.getByText("Firmware 0.6.0")).toBeTruthy();
  expect(row.getByRole("status").textContent).toBe("v0.7.0 Available");
  fireEvent.click(action);
  expect(await screen.findByText(/Improve reconnection/)).toBeTruthy();
  expect(screen.getByText(/screen-id/)).toBeTruthy();
  expect(screen.getByText(/Keep the USB cable connected/)).toBeTruthy();
  expect(installDisplayFirmware).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Install Firmware" }));
  expect(await screen.findByRole("button", { name: "Downloading…" })).toBeTruthy();
  expect(installDisplayFirmware).toHaveBeenCalledWith({
    id: "verified-offer",
    displayId: "screen-id",
    connectionId: 71,
  });
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeTruthy();
  act(() =>
    sendProgress({ connectionId: 70, id: "verified-offer", phase: "reboot", progress: 100 })
  );
  expect(screen.getByRole("button", { name: "Downloading…" })).toBeTruthy();
  act(() =>
    sendProgress({ connectionId: 71, id: "verified-offer", phase: "install", progress: 100 })
  );
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
  expect(screen.queryByText(/Installed/)).toBeNull();
  act(() => sendProgress({ connectionId: 71, id: "verified-offer", phase: "reboot", progress: 0 }));
  expect(screen.getByRole("button", { name: "Waiting for Display…" })).toBeTruthy();
  await act(async () => finish());
  expect(screen.getByText("Firmware 0.7.0 Installed")).toBeTruthy();
});

it("lets the owner retry a failed check and reports a desktop compatibility requirement", async () => {
  vi.mocked(checkDisplayFirmware).mockRejectedValueOnce(new Error("Release service unavailable"));
  vi.mocked(checkDisplayFirmware).mockResolvedValueOnce({
    status: "requiresPlvs",
    minimumPlvs: "0.29.0",
  });
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  expect(await screen.findByText("Requires PLVS 0.29.0")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "View Update" })).toBeNull();
});

it("reports an unpublished update in the firmware version row", async () => {
  vi.mocked(checkDisplayFirmware).mockResolvedValue({ status: "noRelease" });
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  const status = await screen.findByText("No Update Published");
  const row = within(status.closest("[data-settings-row]"));
  expect(row.getByText("Firmware 0.6.0")).toBeTruthy();
  expect(row.getByRole("button", { name: "Check" }).hasAttribute("disabled")).toBe(false);
  expect(screen.queryByRole("button", { name: "Install from File…" })).toBeNull();
  expect(screen.queryByRole("button", { name: "View Update" })).toBeNull();
});

it("can check again after an available package fails to install", async () => {
  vi.mocked(checkDisplayFirmware)
    .mockResolvedValueOnce({
      status: "available",
      id: "withdrawn-offer",
      model: display.display.model,
      version: "0.7.0",
      notes: "",
    })
    .mockResolvedValueOnce({ status: "noRelease" });
  vi.mocked(onDisplayFirmwareProgress).mockResolvedValue(() => {});
  vi.mocked(installDisplayFirmware).mockRejectedValue(new Error("Package unavailable"));
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  fireEvent.click(await screen.findByRole("button", { name: "View Update" }));
  fireEvent.click(screen.getByRole("button", { name: "Install Firmware" }));
  expect(await screen.findByText(/Package unavailable/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  expect(await screen.findByText("No Update Published")).toBeTruthy();
});
