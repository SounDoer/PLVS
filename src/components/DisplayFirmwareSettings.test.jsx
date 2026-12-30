/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useFirmwareUpdates } from "../hardwareDisplay/firmware/useFirmwareUpdates.js";
import { firmwareDetails } from "./UpdateSurfaces.jsx";
import { UpdateDialog } from "./UpdateDialog.jsx";
import { DisplayFirmwareSettings } from "./SettingsContent.jsx";
import {
  cachedDisplayFirmware,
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

function Harness({ target = display, preferences = null, showSettings = true, eligible = true }) {
  const controls = useFirmwareUpdates(target, preferences, true, eligible);
  const details = controls.state.details ? firmwareDetails(controls.state) : null;
  return (
    <>
      {showSettings && (
        <DisplayFirmwareSettings
          status={target}
          summary={controls.summary}
          onRequest={controls.request}
        />
      )}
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

it("shows only the Dev identity and version for a performance build", () => {
  const target = { ...display, display: { ...display.display, firmwareBuild: "dev/performance" } };
  render(<DisplayFirmwareSettings status={target} />);
  expect(screen.getByText("Firmware Dev 0.6.0")).toBeTruthy();
});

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
  expect(screen.getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(false);
  expect(screen.queryByText(/^\d+%$/)).toBeNull();
  for (const [phase, progress] of [
    ["download", 1],
    ["download", 100],
    ["install", 0],
    ["install", 37],
    ["install", 100],
  ]) {
    act(() => sendProgress({ connectionId: 71, id: "verified-offer", phase, progress }));
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(String(progress));
    expect(screen.getByText(`${progress}%`)).toBeTruthy();
  }
  expect(screen.getByText("Updating Firmware…")).toBeTruthy();
  expect(screen.queryByText(/Installed/)).toBeNull();
  act(() =>
    sendProgress({ connectionId: 71, id: "verified-offer", phase: "reboot", progress: 100 })
  );
  expect(screen.getByRole("button", { name: "Waiting for Display…" })).toBeTruthy();
  expect(screen.getByText("Restarting…")).toBeTruthy();
  expect(
    screen.getByRole("progressbar", { name: "Restarting…" }).hasAttribute("aria-valuenow")
  ).toBe(false);
  expect(screen.queryByText(/^\d+%$/)).toBeNull();
  await act(async () => finish());
  expect(screen.getByText("Firmware 0.7.0 Installed")).toBeTruthy();
});

it("reports a cache read failure on first connection as a check failure and lets the owner retry", async () => {
  vi.mocked(cachedDisplayFirmware).mockRejectedValueOnce(new Error("Firmware key unavailable"));
  vi.mocked(checkDisplayFirmware).mockResolvedValueOnce({ status: "upToDate" });
  render(<Harness />);
  expect((await screen.findByRole("alert")).textContent).toBe("Check Failed");
  expect(screen.queryByRole("button", { name: "View Update" })).toBeNull();
  expect(checkDisplayFirmware).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  expect(await screen.findByText("Up to Date")).toBeTruthy();
  expect(installDisplayFirmware).not.toHaveBeenCalled();
});

it("lets the owner retry a failed check and reports a desktop compatibility requirement", async () => {
  vi.mocked(checkDisplayFirmware).mockRejectedValueOnce(new Error("Release service unavailable"));
  vi.mocked(checkDisplayFirmware).mockResolvedValueOnce({
    status: "requiresPlvs",
    minimumPlvs: "0.29.0",
  });
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Check Failed");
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

it.each(["restore", "other control", "outside click", "wheel", "different connection"])(
  "handles keyboard focus after a failed replacement while the saved offer is checked (%s)",
  async (scenario) => {
    const saved = {
      status: "available",
      id: "saved",
      model: display.display.model,
      version: "0.7.0",
      notes: "",
      ready: true,
    };
    let restore;
    vi.mocked(cachedDisplayFirmware)
      .mockResolvedValueOnce(saved)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            restore = resolve;
          })
      )
      .mockResolvedValue(saved);
    vi.mocked(checkDisplayFirmware).mockResolvedValueOnce({
      ...saved,
      id: "replacement",
      ready: false,
      version: "0.8.0",
    });
    vi.mocked(installDisplayFirmware).mockRejectedValueOnce({
      stage: "download",
      message: "Offline",
    });
    const controls = (target) => (
      <>
        <button type="button">Elsewhere</button>
        <Harness target={target} eligible={false} />
      </>
    );
    const view = render(controls(display));
    await screen.findByText("v0.7.0 Ready");
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await screen.findByText("v0.8.0 Available");
    const opener = screen.getByRole("button", { name: "View Update" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Install Firmware" }));
    await screen.findByText(/Offline/);
    const dialog = screen.getByRole("dialog");
    fireEvent.wheel(dialog, { deltaY: 100 });
    fireEvent.pointerDown(dialog);
    fireEvent.keyDown(document.body, { key: "Escape" });
    await screen.findByText("Checking…");
    expect(screen.queryByRole("button", { name: "View Update" })).toBeNull();
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    if (scenario === "other control") elsewhere.focus();
    if (scenario === "outside click") fireEvent.pointerDown(document.body);
    if (scenario === "wheel") fireEvent.wheel(document.body, { deltaY: 240 });
    if (scenario === "different connection") {
      view.rerender(controls({ ...display, firmwareUpdate: { connectionId: 72 } }));
    }
    await act(async () => restore(saved));
    await screen.findByText("v0.7.0 Ready");
    const restored = screen.getByRole("button", { name: "View Update" });
    if (scenario === "restore") expect(document.activeElement).toBe(restored);
    else if (scenario === "other control") expect(document.activeElement).toBe(elsewhere);
    else expect(document.activeElement).not.toBe(restored);
    expect(installDisplayFirmware).toHaveBeenCalledTimes(1);
  }
);

it.each(["none", "pointerdown", "wheel", "keydown", "focus"])(
  "handles interaction in Settings before the remote firmware dialog closes (%s)",
  async (input) => {
    const request = vi.fn(async () => true);
    const row = (summary) => (
      <DisplayFirmwareSettings
        status={display}
        summary={{ displayId: display.display.id, connectionId: 71, id: "new", ...summary }}
        onRequest={request}
      />
    );
    const view = render(row({ downloading: true }));
    const opener = screen.getByRole("button", { name: "View Update" });
    opener.focus();
    fireEvent.click(opener);
    opener.blur();
    view.rerender(row({ failed: true }));
    if (input === "pointerdown") fireEvent.pointerDown(document.body);
    if (input === "wheel") fireEvent.wheel(document.body, { deltaY: 100 });
    if (input === "keydown") fireEvent.keyDown(document.body, { key: "Tab" });
    if (input === "focus") {
      const check = screen.getByRole("button", { name: "Try Again" });
      check.focus();
      check.blur();
    }
    view.rerender(row({ failed: true, checking: true }));
    expect(opener.hasAttribute("disabled")).toBe(true);
    expect(document.activeElement).not.toBe(opener);
    view.rerender(row({ failed: true, id: "saved" }));
    expect(document.activeElement === opener).toBe(input === "none");
    expect(request).toHaveBeenCalledTimes(1);
  }
);

it("offers retry or Cancel then Check after a confirmed firmware download fails", async () => {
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
  vi.mocked(installDisplayFirmware).mockRejectedValue({
    stage: "download",
    message: "Package unavailable",
  });
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  fireEvent.click(await screen.findByRole("button", { name: "View Update" }));
  fireEvent.click(screen.getByRole("button", { name: "Install Firmware" }));
  expect(await screen.findByText(/Package unavailable/)).toBeTruthy();
  expect(within(screen.getByRole("dialog")).getByText("Firmware Download Failed")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Install Firmware" }));
  expect(await screen.findByText(/Package unavailable/)).toBeTruthy();
  expect(installDisplayFirmware).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(await screen.findByText("Not Checked")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  expect(await screen.findByText("No Update Published")).toBeTruthy();
});

it.each([
  [true, "cache", "Firmware Cache Error"],
  [true, "check", "Firmware Check Failed"],
  [false, "install", "Firmware Update Failed"],
  [false, "reboot", "Firmware Update Failed"],
])(
  "uses the native result without progress events (ready=%s, stage=%s)",
  async (ready, stage, label) => {
    vi.mocked(checkDisplayFirmware).mockResolvedValueOnce({
      status: "available",
      id: "confirmed",
      model: display.display.model,
      version: "0.7.0",
      notes: "",
      ready,
    });
    vi.mocked(onDisplayFirmwareProgress).mockRejectedValueOnce(new Error("No listener"));
    vi.mocked(installDisplayFirmware).mockRejectedValueOnce({ stage, message: "Native failure" });
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    fireEvent.click(await screen.findByRole("button", { name: "View Update" }));
    fireEvent.click(screen.getByRole("button", { name: "Install Firmware" }));
    const alert = await within(screen.getByRole("dialog")).findByRole("alert");
    expect(within(alert).getByText(label)).toBeTruthy();
    expect(alert.textContent).toContain("Native failure");
    expect(alert.textContent).not.toContain("Saved Update Ready");
  }
);

it.each([
  ["0.7.0", false],
  ["0.6.0", true],
])(
  "slices cumulative notes from the connected firmware %s even for a fix on the other board",
  async (installed, skipped) => {
    const target = { ...display, display: { ...display.display, firmware: installed } };
    vi.mocked(checkDisplayFirmware).mockResolvedValueOnce({
      status: "available",
      id: "shared-release",
      model: target.display.model,
      version: "0.8.0",
      ready: true,
      notes: [
        "## [0.8.0]",
        "- Fixed touch on the 10.1-inch display only.",
        "## [0.7.0]",
        "- Improved reconnects on both boards.",
        "## [0.6.0]",
        "- Already installed changes.",
      ].join("\n"),
    });
    render(<Harness target={target} />);
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    fireEvent.click(await screen.findByRole("button", { name: "View Update" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(await dialog.findByText(/Fixed touch on the 10.1-inch display only/)).toBeTruthy();
    expect(Boolean(dialog.queryByText(/Improved reconnects on both boards/))).toBe(skipped);
    expect(dialog.queryByText(/Already installed changes/)).toBeNull();
    expect(dialog.getByText(/Guition ESP32-P4 7" · screen-id/)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Skip This Time" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("v0.8.0 Ready")).toBeTruthy();
    expect(installDisplayFirmware).not.toHaveBeenCalled();
  }
);

it("retires an open confirmation when the selected USB unit changes while Settings is closed", async () => {
  vi.mocked(checkDisplayFirmware).mockResolvedValueOnce({
    status: "available",
    id: "first-screen-only",
    model: display.display.model,
    version: "0.7.0",
    notes: "First display",
  });
  const view = render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  fireEvent.click(await screen.findByRole("button", { name: "View Update" }));
  view.rerender(<Harness showSettings={false} />);
  expect(screen.getByRole("dialog")).toBeTruthy();
  const replacement = {
    firmwareUpdate: { connectionId: 72 },
    display: { ...display.display, id: "second-screen" },
  };
  view.rerender(<Harness target={replacement} showSettings={false} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(<Harness target={replacement} />);
  expect(screen.getByText("Not Checked")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "View Update" })).toBeNull();
  expect(installDisplayFirmware).not.toHaveBeenCalled();
});

it("keeps the twelve-hour check with the driving Workbench while Settings is closed and stops on disconnect", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  const preferences = { choiceMade: true, autoCheck: true, autoDownload: false };
  // Native deduplication measures the twelve hours from the saved response.
  let savedAt;
  const twelveHours = 12 * 60 * 60 * 1000;
  const received = [];
  vi.mocked(checkDisplayFirmware).mockImplementation(async () => {
    if (savedAt !== undefined && Date.now() - savedAt < twelveHours) return null;
    await new Promise((resolve) => setTimeout(resolve, 3000));
    savedAt = Date.now();
    received.push(savedAt);
    return { status: "upToDate" };
  });
  const view = render(<Harness preferences={preferences} />);
  try {
    await act(async () => {});
    expect(checkDisplayFirmware).toHaveBeenCalledExactlyOnceWith({
      displayId: "screen-id",
      connectionId: 71,
      automatic: true,
    });
    view.rerender(<Harness preferences={preferences} showSettings={false} />);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(received).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(twelveHours - 1));
    expect(checkDisplayFirmware).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(checkDisplayFirmware).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(received).toHaveLength(2);
    view.rerender(
      <Harness
        preferences={preferences}
        target={{ display: null, firmwareUpdate: null }}
        showSettings={false}
      />
    );
    await act(async () => vi.advanceTimersByTimeAsync(twelveHours));
    expect(checkDisplayFirmware).toHaveBeenCalledTimes(2);
    expect(installDisplayFirmware).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});
