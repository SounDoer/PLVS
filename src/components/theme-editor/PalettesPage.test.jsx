/** @vitest-environment jsdom */
import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PalettesPage } from "./PalettesPage.jsx";
import { BUILTIN_THEMES_V2 } from "../../theme/builtinThemesV2.js";
import { applyPalettePreset } from "../../theme/palettePresets.js";

it("keeps a moving stop mounted and its progress aligned with the bounded track", () => {
  function Harness() {
    const [draft, setDraft] = useState(() => {
      const value = structuredClone(BUILTIN_THEMES_V2["plvs-dark"]);
      value.palettes.intensity.stops = [
        { position: 0, color: "#000000" },
        { position: 0.5, color: "#888888" },
        { position: 1, color: "#ffffff" },
      ];
      return value;
    });
    return (
      <PalettesPage
        draft={draft}
        onColor={vi.fn()}
        onStop={vi.fn()}
        onApplyPreset={vi.fn()}
        onStops={(stops) =>
          setDraft({
            ...draft,
            palettes: { ...draft.palettes, intensity: { ...draft.palettes.intensity, stops } },
          })
        }
      />
    );
  }
  render(<Harness />);
  const handle = screen.getByLabelText("Select stop 2");
  act(() => handle.focus());
  fireEvent.keyDown(handle, { key: "ArrowRight" });
  expect(document.activeElement).toBe(handle);
  expect(handle.style.left).toBe("51%");
  const input = screen.getByLabelText("Stop 2 position");
  fireEvent.change(input, { target: { value: "105" } });
  fireEvent.blur(input);
  expect(handle.style.left).toBe("99%");
  fireEvent.keyDown(handle, { key: "Delete" });
  expect(screen.queryByLabelText("Select stop 3")).toBeNull();
  fireEvent.click(screen.getByLabelText("Add Stop"));
  expect(screen.getByLabelText("Select stop 2").style.left).toBe("50%");
  expect(screen.getByLabelText("Select stop 2").style.backgroundColor).toBe("rgb(128, 128, 128)");
});

it("keeps Custom intensity stops across preset comparisons until Reset Custom", () => {
  function Harness() {
    const [draft, setDraft] = useState(() => structuredClone(BUILTIN_THEMES_V2["plvs-dark"]));
    const setIntensity = (intensity) =>
      setDraft((current) => ({
        ...current,
        palettes: { ...current.palettes, intensity },
      }));
    return (
      <PalettesPage
        draft={draft}
        onColor={vi.fn()}
        onStop={vi.fn()}
        onStops={(stops) => setIntensity({ presetId: null, stops })}
        onApplyPreset={(kind, presetId) => {
          if (kind === "intensity") setIntensity(applyPalettePreset(kind, presetId));
        }}
      />
    );
  }

  render(<Harness />);
  const addStop = screen.getByRole("button", { name: "Add Stop" });
  expect(addStop.parentElement.lastElementChild).toBe(addStop);
  expect(
    /** @type {HTMLButtonElement} */ (screen.getByLabelText("Reset Custom intensity palette"))
      .disabled
  ).toBe(true);

  fireEvent.click(addStop);
  expect(screen.getByRole("button", { name: "Select stop 12" })).toBeTruthy();
  expect(screen.getByLabelText("intensity palette preset").textContent).toContain("Custom");
  expect(
    /** @type {HTMLButtonElement} */ (screen.getByLabelText("Reset Custom intensity palette"))
      .disabled
  ).toBe(false);

  fireEvent.click(screen.getByLabelText("intensity palette preset"));
  fireEvent.click(screen.getByRole("option", { name: "Viridis" }));
  expect(screen.queryByRole("button", { name: "Select stop 12" })).toBeNull();

  fireEvent.click(screen.getByLabelText("intensity palette preset"));
  fireEvent.click(screen.getByRole("option", { name: "Custom" }));
  expect(screen.getByRole("button", { name: "Select stop 12" })).toBeTruthy();

  fireEvent.click(screen.getByLabelText("Reset Custom intensity palette"));
  fireEvent.click(screen.getByLabelText("Confirm reset Custom intensity palette"));
  expect(screen.queryByRole("button", { name: "Select stop 12" })).toBeNull();
  expect(screen.getByLabelText("intensity palette preset").textContent).toContain("Viridis");
  expect(
    /** @type {HTMLButtonElement} */ (screen.getByLabelText("Reset Custom intensity palette"))
      .disabled
  ).toBe(true);

  fireEvent.click(screen.getByLabelText("intensity palette preset"));
  expect(screen.queryByRole("option", { name: "Custom" })).toBeNull();
});

it("offers the shared PLVS reset for a customized Interface palette", () => {
  const draft = structuredClone(BUILTIN_THEMES_V2["plvs-dark"]);
  draft.palettes.interface = {
    ...draft.palettes.interface,
    presetId: null,
    success: "#000000",
  };
  const onApplyPreset = vi.fn();

  render(
    <PalettesPage
      draft={draft}
      onColor={vi.fn()}
      onStop={vi.fn()}
      onStops={vi.fn()}
      onApplyPreset={onApplyPreset}
    />
  );

  fireEvent.click(screen.getByLabelText("Reset interface palette to PLVS"));
  fireEvent.click(screen.getByLabelText("Confirm reset interface palette to PLVS"));
  expect(onApplyPreset).toHaveBeenCalledWith("interface", "interface-plvs");
});
