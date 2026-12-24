/** @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AppStatusPopover, AppStatusList } from "./AppStatus.jsx";
import { buildAppStatusItems } from "../lib/appStatus.js";
import { dockUpdateStatus } from "../dock/dockUpdateStatus.js";
import { firmwareStatus } from "../hardwareDisplay/firmware/useFirmwareUpdates.js";

describe("status details", () => {
  it("keeps configuration recovery in Status and offers restart only when available", () => {
    const onAction = vi.fn();
    const { rerender } = render(
      <AppStatusPopover
        items={buildAppStatusItems({ configurationRestart: "required" })}
        onAction={onAction}
      />
    );
    const summary = screen.getByRole("button", { name: "status: Restart Required" });
    fireEvent.click(summary);
    expect(screen.getByText("Configuration saved. Restart PLVS to finish.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restart PLVS" }));
    expect(onAction).toHaveBeenCalledWith("restart-configuration");

    rerender(
      <AppStatusPopover items={buildAppStatusItems({ configurationRestart: "restarting" })} />
    );
    fireEvent.click(screen.getByRole("button", { name: "status: Restarting PLVS…" }));
    expect(screen.queryByRole("button", { name: "Restart PLVS" })).toBeNull();

    rerender(<AppStatusPopover items={buildAppStatusItems()} />);
    expect(screen.queryByRole("button", { name: /status:/ })).toBeNull();
  });
  it("offers a check retry without a target and disappears once the check recovers", () => {
    const onAction = vi.fn();
    const items = buildAppStatusItems({
      update: dockUpdateStatus({
        updateInfo: { status: "unavailable", hasUpdate: false },
      }),
    });
    const { rerender } = render(<AppStatusPopover items={items} onAction={onAction} />);
    fireEvent.click(screen.getByRole("button", { name: "status: Update Check Failed" }));
    expect(screen.queryByRole("button", { name: "View Update Details" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check Again" }));
    expect(onAction).toHaveBeenCalledWith("check-update");
    expect(screen.queryByRole("region", { name: "status details" })).toBeNull();
    rerender(
      <AppStatusPopover
        items={buildAppStatusItems({
          update: dockUpdateStatus({ updateInfo: { status: "ok", hasUpdate: false } }),
        })}
        onAction={onAction}
      />
    );
    expect(screen.queryByRole("button", { name: /status:/ })).toBeNull();
  });

  it.each([false, true])("offers firmware check recovery in Status (Dock=%s)", (accessory) => {
    const onAction = vi.fn();
    const state = { device: { displayId: "A" }, error: "Key unavailable", errorStage: "check" };
    const items = buildAppStatusItems({ firmware: firmwareStatus(state) });
    const view = render(<AppStatusList accessory={accessory} items={items} onAction={onAction} />);
    expect(screen.getByText("Firmware Check Failed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check Again" }));
    expect(onAction).toHaveBeenCalledExactlyOnceWith("check-firmware");
    const saved = firmwareStatus({ ...state, offer: { id: "saved", ready: true } });
    view.rerender(
      <AppStatusList
        accessory={accessory}
        items={buildAppStatusItems({ firmware: saved })}
        onAction={onAction}
      />
    );
    expect(screen.getByText("Firmware Check Failed · Saved Update Ready")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View Update Details" }));
    expect(onAction).toHaveBeenLastCalledWith("firmware");
  });
  it("opens the complete list, routes actions, and restores trigger focus on Escape", async () => {
    const onAction = vi.fn();
    const items = buildAppStatusItems({
      layoutUnknown: true,
      update: { phase: "available", text: "Update Available" },
    });
    render(<AppStatusPopover items={items} onAction={onAction} />);
    // No hover tip: the details live in the list, which a narrow Dock toolbar cannot clip.
    fireEvent.mouseEnter(screen.getByRole("button", { name: /status:.*2 notices/i }));
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /status:.*2 notices/i }));
    expect(screen.getByRole("region", { name: "status details" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Channels" }));
    expect(onAction).toHaveBeenCalledWith("channels");
    fireEvent.click(screen.getByRole("button", { name: /status:.*2 notices/i }));
    fireEvent.click(screen.getByRole("button", { name: "View Update Details" }));
    expect(onAction).toHaveBeenCalledWith("update");
    const summary = screen.getByRole("button", { name: /status:.*2 notices/i });
    fireEvent.click(summary);
    const action = screen.getByRole("button", { name: "Open Channels" });
    action.focus();
    fireEvent.keyDown(action, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "status details" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(summary));
  });
  it("offers troubleshooting alongside the channel settings action", () => {
    const onHelp = vi.fn();
    render(<AppStatusList items={buildAppStatusItems({ layoutUnknown: true })} onHelp={onHelp} />);
    expect(screen.getByRole("button", { name: "Open Channels" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Troubleshooting" }));
    expect(onHelp).toHaveBeenCalledWith("channel-layout-unknown");
  });

  it("shows a possible interruption only in Status and dismisses it without clearing", () => {
    const onDismiss = vi.fn();
    const onClear = vi.fn();
    render(
      <AppStatusPopover
        items={buildAppStatusItems({ interruption: { count: 1, measurementId: 7 } })}
        onDismiss={onDismiss}
        onClear={onClear}
      />
    );
    expect(screen.queryByRole("region", { name: "status details" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "status: Possible Audio Interruption" }));
    expect(screen.getByText(/Some audio may be missing/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear Measurement" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledWith("audio-interruption", "7:1");
    expect(onClear).not.toHaveBeenCalled();
  });

  it("closes Status after the last dismissal without clearing the measurement", () => {
    const audioDrop = { chunks: 5, since: 0, version: 1 };
    const onDismiss = vi.fn();
    const onClear = vi.fn();
    const { rerender } = render(
      <AppStatusPopover
        items={buildAppStatusItems({ audioDrop })}
        onDismiss={onDismiss}
        onClear={onClear}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "status: Audio Dropped" }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledWith("audio-drop", "1");
    expect(onClear).not.toHaveBeenCalled();
    rerender(
      <AppStatusPopover
        items={buildAppStatusItems({ audioDrop, dismissed: { "audio-drop": "1" } })}
        onDismiss={onDismiss}
        onClear={onClear}
      />
    );
    expect(screen.queryByRole("button", { name: /^status/i })).toBeNull();
    expect(screen.queryByRole("region", { name: "status details" })).toBeNull();
    expect(onClear).not.toHaveBeenCalled();

    rerender(
      <AppStatusPopover
        items={buildAppStatusItems({
          audioDrop: { ...audioDrop, version: 2 },
          dismissed: { "audio-drop": "1" },
        })}
      />
    );
    expect(screen.getByRole("button", { name: "status: Audio Dropped" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "status details" })).toBeNull();
  });

  it("shows the remaining warning and keeps Clear Measurement available in its list", () => {
    const onClear = vi.fn();
    render(
      <AppStatusPopover
        items={buildAppStatusItems({
          audioDrop: { chunks: 5, since: 0, version: 1 },
          dismissed: { "audio-drop": "1" },
          layoutUnknown: true,
        })}
        onClear={onClear}
        onDismiss={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "status: Channel Layout Unknown" }));
    const details = within(screen.getByRole("region", { name: "status details" }));
    expect(details.getByText("Dismissed")).toBeTruthy();
    expect(details.queryByRole("button", { name: "Dismiss" })).toBeNull();
    fireEvent.click(details.getByRole("button", { name: "Clear Measurement" }));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it("shows full details in the shared list used by the Dock accessory", () => {
    render(
      <AppStatusList
        items={buildAppStatusItems({
          notice: {
            kind: "error",
            text: "Capture Stopped",
            details: "Reconnect the selected source.",
            requiresAttention: true,
          },
        })}
      />
    );
    expect(screen.getByText("Reconnect the selected source.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
