/** @vitest-environment jsdom */
import { hoverForTip } from "@/testing/dwell.js";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ResetAction } from "./ResetAction.jsx";

it("stays visible but disabled while the controlled values use defaults", () => {
  render(<ResetAction label="Reset layout" isDefault onReset={vi.fn()} />);

  const reset = screen.getByRole("button", { name: "Reset layout" });
  expect(/** @type {HTMLButtonElement} */ (reset).disabled).toBe(true);
  hoverForTip(reset.parentElement);
  expect(screen.getByRole("tooltip").textContent).toBe("Using Defaults");
});

it("requires inline confirmation before resetting", () => {
  const onReset = vi.fn();
  render(<ResetAction label="Reset layout" onReset={onReset} />);

  fireEvent.click(screen.getByRole("button", { name: "Reset layout" }));
  expect(onReset).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm reset layout" }));
  expect(onReset).toHaveBeenCalledTimes(1);
});

it("keeps the original trigger as the confirmation state's size reference", () => {
  render(<ResetAction label="Reset layout" onReset={vi.fn()} />);

  const reset = screen.getByRole("button", { name: "Reset layout" });
  const slot = reset.closest("[data-reset-action]");

  fireEvent.click(reset);
  const confirmation = screen.getByRole("button", { name: "Confirm reset layout" }).parentElement;

  expect(slot.querySelector("[data-inline-confirm-sizer]")).toBeTruthy();
  expect(confirmation.closest("[data-reset-action]")).toBe(slot);
});

it("expands a compact slot before showing confirmation controls", () => {
  render(<ResetAction label="Reset layout" compact onReset={vi.fn()} />);

  const reset = screen.getByRole("button", { name: "Reset layout" });
  const slot = reset.closest("[data-reset-action]");
  expect(slot.getAttribute("data-compact")).toBe("true");
  expect(slot.hasAttribute("data-armed")).toBe(false);

  fireEvent.click(reset);
  const confirmation = screen.getByRole("button", { name: "Confirm reset layout" }).parentElement;
  expect(confirmation.closest("[data-reset-action]")).toBe(slot);
  expect(slot.getAttribute("data-armed")).toBe("true");
});
