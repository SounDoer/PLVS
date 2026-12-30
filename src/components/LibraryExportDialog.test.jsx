/** @vitest-environment jsdom */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LibraryExportDialog } from "./LibraryExportDialog.jsx";

const ITEMS = {
  loudness: [
    { id: "profile-a", name: "Profile A" },
    { id: "profile-b", name: "Profile B" },
  ],
  presets: [{ id: "preset-a", name: "Preset A", loudnessProfileActive: "off" }],
  themes: [],
};

describe("LibraryExportDialog", () => {
  it("starts with Library types and their available item counts", () => {
    render(<LibraryExportDialog open itemsByType={ITEMS} />);

    expect(screen.getByRole("dialog", { name: "Export Saved Items" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Loudness Profiles.*2/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Presets.*1/ })).toBeTruthy();
    expect(
      /** @type {HTMLButtonElement} */ (screen.getByRole("button", { name: /Themes.*0/ })).disabled
    ).toBe(true);
  });

  it("keeps a collapsed selection and partial save details when the retry is cancelled", async () => {
    const onExport = vi.fn().mockResolvedValueOnce("failed").mockResolvedValue("cancelled");
    const onClose = vi.fn();
    const props = { open: true, itemsByType: ITEMS, onExport, onClose };
    const detail = "Export incomplete. Only first.plvspreset saved.";
    const { rerender } = render(<LibraryExportDialog {...props} status={detail} />);
    const exportButton = screen.getByRole("button", { name: "Export…" });
    expect(exportButton.hasAttribute("disabled")).toBe(true);
    const all = screen.getByRole("checkbox", { name: "select all loudness profiles" });
    fireEvent.click(all);
    expect(screen.getByRole("checkbox", { name: "Profile B", checked: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Profile B" }));
    expect(/** @type {HTMLInputElement} */ (all).indeterminate).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Preset A" }));
    fireEvent.click(screen.getByRole("button", { name: /Presets/ }));
    expect(screen.queryByRole("checkbox", { name: "Preset A" })).toBeNull();
    expect(screen.getByText("2 Selected")).toBeTruthy();
    await act(async () => fireEvent.click(exportButton));
    rerender(<LibraryExportDialog {...props} status="" />);
    await act(async () => fireEvent.click(exportButton));
    expect(screen.getByRole("status").textContent).toBe(detail);
    expect(onExport).toHaveBeenCalledWith([
      { type: "presets", ids: ["preset-a"] },
      { type: "loudness", ids: ["profile-a"] },
    ]);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Presets/ }));
    expect(screen.getByRole("checkbox", { name: "Preset A", checked: true })).toBeTruthy();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("shows linked profiles without selecting a separate export, even when IDs match", async () => {
    const onExport = vi.fn().mockResolvedValue("cancelled");
    const itemsByType = {
      ...ITEMS,
      presets: [{ id: "profile-a", name: "Preset A", loudnessProfileActive: "profile:profile-a" }],
    };
    render(<LibraryExportDialog open itemsByType={itemsByType} onExport={onExport} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Preset A" }));
    expect(screen.getByText(/The Preset file includes Profile A/)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Profile A", checked: false })).toBeTruthy();
    expect(screen.getByText("1 Selected")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Export…" })));
    expect(onExport).toHaveBeenCalledWith([{ type: "presets", ids: ["profile-a"] }]);
  });

  it("passes the selected type and ids to export", async () => {
    const onExport = vi.fn().mockResolvedValue("written");
    const onClose = vi.fn();
    render(<LibraryExportDialog open itemsByType={ITEMS} onExport={onExport} onClose={onClose} />);

    const dialog = screen.getByRole("dialog", { name: "Export Saved Items" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Profile B" }));
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Export…" })));

    expect(onExport).toHaveBeenCalledWith([{ type: "loudness", ids: ["profile-b"] }]);
  });

  it("keeps the selection visible when the write fails and closes when the retry succeeds", async () => {
    const onExport = vi.fn().mockResolvedValueOnce("failed").mockResolvedValueOnce("written");
    const onClose = vi.fn();
    render(
      <LibraryExportDialog
        open
        itemsByType={ITEMS}
        status="Export failed"
        onExport={onExport}
        onClose={onClose}
      />
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Profile B" }));

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Export…" })));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("Export failed");
    expect(screen.getByRole("checkbox", { name: "Profile B", checked: true })).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Export…" })));
    expect(onExport.mock.calls).toEqual([
      [[{ type: "loudness", ids: ["profile-b"] }]],
      [[{ type: "loudness", ids: ["profile-b"] }]],
    ]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("notifies the user when a selection changes and keeps the available items checked", async () => {
    const onExport = vi.fn().mockResolvedValue("written");
    const { rerender } = render(
      <LibraryExportDialog open itemsByType={ITEMS} onExport={onExport} />
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Profile A" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Profile B" }));

    rerender(
      <LibraryExportDialog
        open
        itemsByType={{ loudness: [ITEMS.loudness[0]] }}
        onExport={onExport}
      />
    );
    expect(screen.getByRole("status").textContent).toMatch(
      /selected items are no longer available/
    );
    expect(screen.getByRole("checkbox", { name: "Profile A", checked: true })).toBeTruthy();
    expect(onExport).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Export…" })));
    expect(onExport).toHaveBeenCalledWith([{ type: "loudness", ids: ["profile-a"] }]);
  });
});
