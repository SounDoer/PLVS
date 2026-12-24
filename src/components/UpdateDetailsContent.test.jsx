/** @vitest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UpdateDetailsContent, updateDetailsChoices } from "./UpdateDetailsContent.jsx";

function props(overrides = {}) {
  return {
    releaseNotes: "### Changes\n- Offline update support",
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    onRestart: vi.fn(),
    openExternalUrl: vi.fn(),
    ...overrides,
  };
}

describe("shared update details", () => {
  it("renders without a dialog or application provider and skips a ready update without installing", async () => {
    const callbacks = props({ ready: true });
    render(<UpdateDetailsContent {...callbacks} />);
    expect(await screen.findByRole("heading", { name: "Changes" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip This Time" }));
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
    expect(callbacks.onConfirm).not.toHaveBeenCalled();
    expect(callbacks.onRestart).not.toHaveBeenCalled();
  });

  it("uses the host confirmation callback and locks both actions during installation", () => {
    const callbacks = props();
    const view = render(<UpdateDetailsContent {...callbacks} />);
    fireEvent.click(screen.getByRole("button", { name: "Update and Restart" }));
    expect(callbacks.onConfirm).toHaveBeenCalledTimes(1);
    view.rerender(<UpdateDetailsContent {...callbacks} installStatus="installing" />);
    fireEvent.click(screen.getByRole("button", { name: "Updating..." }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(callbacks.onConfirm).toHaveBeenCalledTimes(1);
    expect(callbacks.onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(false);
  });

  it("requires local confirmation for the named display and cannot retry a detached install", () => {
    const firmware = {
      name: 'Guition ESP32-P4 7"',
      serial: "Unit A",
      currentVersion: "0.1.0",
      phase: "idle",
    };
    const callbacks = props({ firmware, targetVersion: "0.1.1", ready: true });
    const view = render(<UpdateDetailsContent {...callbacks} />);
    expect(screen.getByText(/Guition ESP32-P4 7" · Unit A/)).toBeTruthy();
    expect(screen.getByText(/PLVS Firmware 0.1.0 → 0.1.1/)).toBeTruthy();
    expect(
      updateDetailsChoices({
        ...callbacks,
        firmware,
        installStatus: "idle",
        installationSupported: true,
        downloading: false,
        manualDownloadUrl: null,
      })
    ).toMatchObject({ none: expect.any(String) });
    fireEvent.click(screen.getByRole("button", { name: "Install Firmware" }));
    expect(callbacks.onConfirm).toHaveBeenCalledTimes(1);
    view.rerender(
      <UpdateDetailsContent
        {...callbacks}
        firmware={{ ...firmware, phase: "install" }}
        installStatus="installing"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Installing…" }));
    expect(callbacks.onConfirm).toHaveBeenCalledTimes(1);
    view.rerender(
      <UpdateDetailsContent
        {...callbacks}
        firmware={{ ...firmware, detached: true }}
        installStatus="install-error"
        error="Display disconnected"
      />
    );
    expect(screen.queryByRole("button", { name: "Install Firmware" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
    expect(callbacks.onRestart).not.toHaveBeenCalled();
  });

  it("shows background download progress without treating it as an error", () => {
    const callbacks = props({ downloading: true, downloadProgress: 0.4 });
    render(<UpdateDetailsContent {...callbacks} />);
    const download = /** @type {HTMLButtonElement} */ (
      screen.getByRole("button", { name: "Downloading..." })
    );
    const cancel = /** @type {HTMLButtonElement} */ (
      screen.getByRole("button", { name: "Cancel" })
    );
    expect(download.disabled).toBe(true);
    expect(cancel.disabled).toBe(false);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("40");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("delegates restart retry without starting another installation", () => {
    const callbacks = props({ installStatus: "restart-error" });
    render(<UpdateDetailsContent {...callbacks} />);
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(callbacks.onRestart).toHaveBeenCalledTimes(1);
    expect(callbacks.onConfirm).not.toHaveBeenCalled();
  });

  it("does not offer a manual download without an exact public release URL", () => {
    render(<UpdateDetailsContent {...props({ installStatus: "install-error" })} />);
    expect(screen.queryByRole("button", { name: "Download Manually" })).toBeNull();
  });
});
