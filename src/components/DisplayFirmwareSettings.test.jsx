/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DisplayFirmwareSettings } from "./SettingsContent.jsx";
import {
  checkDisplayFirmware,
  installOnlineDisplayFirmware,
  onDisplayFirmwareProgress,
} from "../ipc/hardwareDisplay.js";

vi.mock("../ipc/hardwareDisplay.js", async (importOriginal) => ({
  ...(await importOriginal()),
  checkDisplayFirmware: vi.fn(),
  installOnlineDisplayFirmware: vi.fn(),
  onDisplayFirmwareProgress: vi.fn(),
}));

const display = {
  firmwareUpdate: { connectionId: 71 },
  display: { id: "screen-id", model: "guition-jc1060p470c-i-w-y-lcd2", firmware: "0.6.0" },
};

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
  vi.mocked(installOnlineDisplayFirmware).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );

  render(<DisplayFirmwareSettings status={display} />);
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  expect(checkDisplayFirmware).toHaveBeenCalledWith({ displayId: "screen-id", connectionId: 71 });
  const action = await screen.findByRole("button", { name: "View Update" });
  const row = within(action.closest("[data-settings-row]"));
  expect(row.getByText("Firmware 0.6.0")).toBeTruthy();
  expect(row.getByRole("status").textContent).toBe("v0.7.0 Available");
  fireEvent.click(action);
  expect(screen.getByText(/Improve reconnection/)).toBeTruthy();
  expect(installOnlineDisplayFirmware).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Install Firmware" }));
  expect(await screen.findByText("Downloading…")).toBeTruthy();
  expect(installOnlineDisplayFirmware).toHaveBeenCalledWith({
    id: "verified-offer",
    displayId: "screen-id",
    connectionId: 71,
  });
  act(() => sendProgress([70, 100]));
  expect(screen.getByText("Downloading…")).toBeTruthy();
  act(() => sendProgress([71, 100]));
  expect(screen.getByText("Waiting for Display…")).toBeTruthy();
  await act(async () => finish());
  expect(screen.getByText("Firmware 0.7.0 Installed")).toBeTruthy();
});

it("lets the owner retry a failed check and reports a desktop compatibility requirement", async () => {
  vi.mocked(checkDisplayFirmware).mockRejectedValueOnce(new Error("Release service unavailable"));
  vi.mocked(checkDisplayFirmware).mockResolvedValueOnce({
    status: "requiresPlvs",
    minimumPlvs: "0.29.0",
  });
  render(<DisplayFirmwareSettings status={display} />);
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  expect(await screen.findByText("Requires PLVS 0.29.0")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "View Update" })).toBeNull();
});

it("reports an unpublished update in the firmware version row", async () => {
  vi.mocked(checkDisplayFirmware).mockResolvedValue({ status: "noRelease" });
  render(<DisplayFirmwareSettings status={display} />);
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
  vi.mocked(installOnlineDisplayFirmware).mockRejectedValue(new Error("Package unavailable"));
  render(<DisplayFirmwareSettings status={display} />);
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  fireEvent.click(await screen.findByRole("button", { name: "View Update" }));
  fireEvent.click(screen.getByRole("button", { name: "Install Firmware" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  expect(await screen.findByText("No Update Published")).toBeTruthy();
});
