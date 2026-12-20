/** @vitest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { SettingsRangeInput, SettingsNumberInput } from "./SettingsWidgets.jsx";

describe("Settings numeric drafts", () => {
  it("keeps room for the signed limit while editing", () => {
    render(
      <SettingsNumberInput ariaLabel="number" value={5} min={-100.5} max={10} onCommit={vi.fn()} />
    );
    const input = screen.getByLabelText("number");
    expect(input.style.width).toBe("calc(6ch + 18px)");
    fireEvent.change(input, { target: { value: "-" } });
    expect(input.style.width).toBe("calc(6ch + 18px)");
  });
  it("cancels a range edit without committing on blur", () => {
    const commit = vi.fn();
    render(
      <SettingsRangeInput
        suffix="dB"
        minAriaLabel="minimum"
        maxAriaLabel="maximum"
        minValue={-60}
        maxValue={0}
        onCommit={commit}
      />
    );
    const input = screen.getByLabelText("minimum");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "-40" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(/** @type {HTMLInputElement} */ (input).value).toBe("-60");
    expect(commit).not.toHaveBeenCalled();
  });
  it("does not commit an empty number as zero", () => {
    const commit = vi.fn();
    render(<SettingsNumberInput ariaLabel="number" value={5} min={0} max={10} onCommit={commit} />);
    const input = screen.getByLabelText("number");
    fireEvent.change(input, { target: { value: " " } });
    fireEvent.blur(input);
    expect(/** @type {HTMLInputElement} */ (input).value).toBe("5");
    expect(commit).not.toHaveBeenCalled();
  });
  it("restores an empty range bound instead of changing it to zero", () => {
    const commit = vi.fn();
    render(
      <SettingsRangeInput
        suffix="dB"
        minAriaLabel="minimum"
        maxAriaLabel="maximum"
        minValue={-60}
        maxValue={0}
        onCommit={commit}
      />
    );
    const input = screen.getByLabelText("minimum");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(/** @type {HTMLInputElement} */ (input).value).toBe("-60");
    expect(commit).not.toHaveBeenCalled();
  });
});
