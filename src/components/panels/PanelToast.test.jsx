/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { PanelToast } from "./PanelToast.jsx";

it.each([
  ["workspace", { "data-ui-panel": "spectrum" }, true],
  ["hidden title", { "data-ui-panel": "spectrum" }, false],
  ["Dock", { "data-panel-id": "dock-spectrum" }, false],
])("centres the notice on the complete %s panel", (_, attributes, header) => {
  const tree = (notice) => (
    <div {...attributes} data-testid="panel">
      {header && <header>Spectrum</header>}
      <div className="relative overflow-hidden">
        <PanelToast>{notice}</PanelToast>
      </div>
    </div>
  );
  const { rerender } = render(tree(""));
  rerender(tree("History Is Off"));
  const overlay = screen.getByRole("status").parentElement;
  expect(overlay.parentElement).toBe(screen.getByTestId("panel"));
  expect(overlay.classList.contains("pointer-events-none")).toBe(true);
});
