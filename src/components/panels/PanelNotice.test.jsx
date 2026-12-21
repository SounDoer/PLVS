/** @vitest-environment jsdom */
import { render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { PanelNotice } from "./PanelNotice.jsx";

it.each([
  ["workspace", { "data-ui-panel": "spectrum" }, true],
  ["hidden title", { "data-ui-panel": "spectrum" }, false],
  ["Dock", { "data-panel-id": "dock-spectrum" }, false],
])("centres the notice on the complete %s panel", async (_, attributes, header) => {
  const tree = (notice) => (
    <div {...attributes} data-testid="panel">
      {header && <header>Spectrum</header>}
      <div className="relative overflow-hidden">
        <PanelNotice>{notice}</PanelNotice>
      </div>
    </div>
  );
  const { rerender } = render(tree(""));
  rerender(tree("History Is Off"));
  const overlay = screen.getByRole("status").parentElement;
  expect(overlay.parentElement).toBe(screen.getByTestId("panel"));
  rerender(tree(""));
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
});

it("restores the unavailable message after a refusal", () => {
  const tree = (notice) => <PanelNotice unavailable="3D Surface unavailable">{notice}</PanelNotice>;
  const { rerender } = render(tree("History Is Off"));
  expect(screen.getByRole("status").textContent).toBe("History Is Off");
  expect(screen.queryByText("3D Surface unavailable")).toBeNull();
  rerender(tree(""));
  expect(screen.getByRole("status").textContent).toBe("3D Surface unavailable");
});
