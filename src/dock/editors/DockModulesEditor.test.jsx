/** @vitest-environment jsdom */
import { hoverForTip, tabForTip } from "@/testing/dwell.js";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DockModulesEditor } from "./DockModulesEditor.jsx";

const BASE_PROPS = {
  modules: ["level", "spectrum"],
  onAdd: vi.fn(),
  onRemove: vi.fn(),
  onReorder: vi.fn(),
  onReset: vi.fn(),
  onOpenSettings: vi.fn(),
  panels: undefined,
  onRename: undefined,
  onHover: undefined,
};

describe("DockModulesEditor", () => {
  it("lists only added modules in their current order", () => {
    render(<DockModulesEditor {...BASE_PROPS} />);
    const rows = screen.getAllByTestId(/dock-panel-row-/);
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      "dock-panel-row-level",
      "dock-panel-row-spectrum",
    ]);
    expect(screen.queryByTestId("dock-panel-row-loudness")).toBeNull();
  });

  it("removes a module with an explicit row action", () => {
    const onRemove = vi.fn();
    render(<DockModulesEditor {...BASE_PROPS} onRemove={onRemove} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete Level Meter" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete Level Meter" }));
    expect(onRemove).toHaveBeenCalledWith("level");
  });

  it.each([
    ["Loudness", "loudness"],
    ["Spatial Scope", "spatial-scope"],
  ])("adds %s from the available modules list", (title, moduleId) => {
    const onAdd = vi.fn();
    render(<DockModulesEditor {...BASE_PROPS} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole("button", { name: "Add Panel" }));
    fireEvent.click(screen.getByRole("button", { name: title }));
    expect(onAdd).toHaveBeenCalledWith(moduleId);
    expect(screen.getByRole("button", { name: "Level Meter" })).toBeTruthy();
  });

  it("swaps to a full Add Panel view instead of expanding the current list, and Back returns to it", () => {
    render(<DockModulesEditor {...BASE_PROPS} />);
    fireEvent.click(screen.getByRole("button", { name: "Add Panel" }));

    expect(screen.getByText("Add Panel")).toBeTruthy();
    expect(screen.queryByTestId("dock-panel-row-level")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add Panel" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.getByTestId("dock-panel-row-level")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add Panel" })).toBeTruthy();
  });

  it("omits the removed Timecode module from the add list", () => {
    const onAdd = vi.fn();
    render(<DockModulesEditor {...BASE_PROPS} onAdd={onAdd} />);
    fireEvent.click(screen.getByRole("button", { name: "Add Panel" }));
    expect(screen.queryByRole("button", { name: "Timecode" })).toBeNull();
  });

  it("provides a dedicated drag handle for every added module", () => {
    render(<DockModulesEditor {...BASE_PROPS} />);
    expect(screen.getByRole("button", { name: "Reorder Level Meter" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reorder Spectrum" })).toBeTruthy();
  });

  it("reports the panel row currently hovered", () => {
    const onHover = vi.fn();
    render(<DockModulesEditor {...BASE_PROPS} onHover={onHover} />);
    const row = screen.getByTestId("dock-panel-row-spectrum");
    hoverForTip(row);
    fireEvent.mouseLeave(row);
    expect(onHover).toHaveBeenNthCalledWith(1, "spectrum");
    expect(onHover).toHaveBeenNthCalledWith(2, null);
  });

  it("opens settings only for modules with controls", () => {
    const onOpenSettings = vi.fn();
    render(
      <DockModulesEditor
        {...BASE_PROPS}
        modules={["level", "waveform"]}
        onOpenSettings={onOpenSettings}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Level Meter settings" }));
    expect(onOpenSettings).toHaveBeenCalledWith("level");
    expect(screen.getByText("Waveform")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Timecode settings" })).toBeNull();
  });

  it("shows themed tooltips for the module row icon actions", () => {
    render(<DockModulesEditor {...BASE_PROPS} />);

    const settings = screen.getByRole("button", { name: "Spectrum settings" });
    expect(settings.title).toBe("");
    hoverForTip(settings);
    expect(screen.getByRole("tooltip").textContent).toBe("Settings");
    fireEvent.pointerLeave(settings);

    const rename = screen.getByRole("button", { name: "Rename Spectrum" });
    hoverForTip(rename);
    expect(screen.getByRole("tooltip").textContent).toBe("Rename");
    fireEvent.click(rename);

    const save = screen.getByRole("button", { name: "Save Spectrum name" });
    tabForTip(save);
    expect(screen.getByRole("tooltip").textContent).toBe("Save");
    fireEvent.blur(save);

    const cancel = screen.getByRole("button", { name: "Cancel Spectrum rename" });
    hoverForTip(cancel);
    expect(screen.getByRole("tooltip").textContent).toBe("Cancel");
  });

  it("shows themed tooltips for Delete and Reset Layout", () => {
    render(<DockModulesEditor {...BASE_PROPS} />);

    const remove = screen.getByRole("button", { name: "Delete Spectrum" });
    hoverForTip(remove);
    expect(screen.getByRole("tooltip").textContent).toBe("Delete");
    fireEvent.pointerLeave(remove);

    const reset = screen.getByRole("button", { name: "Reset layout" });
    expect(reset.title).toBe("");
    hoverForTip(reset);
    expect(screen.getByRole("tooltip").textContent).toBe("Reset Layout");
  });

  it("exposes Waveform settings", () => {
    const onOpenSettings = vi.fn();
    render(
      <DockModulesEditor {...BASE_PROPS} modules={["waveform"]} onOpenSettings={onOpenSettings} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Waveform settings" }));
    expect(onOpenSettings).toHaveBeenCalledWith("waveform");
  });

  it("hides Vectorscope settings when there is no alternative channel pair", () => {
    const { rerender } = render(
      <DockModulesEditor
        {...BASE_PROPS}
        modules={["correlation"]}
        vectorscopeSettingsAvailable={false}
      />
    );
    expect(screen.queryByRole("button", { name: "Vectorscope settings" })).toBeNull();

    rerender(
      <DockModulesEditor {...BASE_PROPS} modules={["correlation"]} vectorscopeSettingsAvailable />
    );
    expect(screen.getByRole("button", { name: "Vectorscope settings" })).toBeTruthy();
  });

  it("orders row actions as settings, rename, and delete", () => {
    render(<DockModulesEditor {...BASE_PROPS} />);
    const row = screen.getByTestId("dock-panel-row-spectrum");
    expect(
      within(row)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label"))
    ).toEqual(["Reorder Spectrum", "Spectrum settings", "Rename Spectrum", "Delete Spectrum"]);
  });

  it("does not render a title close button", () => {
    render(<DockModulesEditor {...BASE_PROPS} />);
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  });

  it("confirms reset in a dialog opened from the Panels header", () => {
    const onReset = vi.fn();
    render(<DockModulesEditor {...BASE_PROPS} onReset={onReset} />);

    const trigger = screen.getByRole("button", { name: "Reset layout" });
    expect(trigger.closest("header")?.textContent).toBe("Panels");
    fireEvent.click(trigger);
    const dialog = screen.getByRole("alertdialog", { name: "Reset Panel Layout?" });
    expect(onReset).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reset Layout" }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
