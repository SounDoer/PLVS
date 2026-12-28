/** @vitest-environment jsdom */
import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PanelNotice, PanelTooSmall } from "./PanelNotice.jsx";

it("keeps the size notice below the header and hides incomplete words or lines", () => {
  let resize;
  let width = 65,
    height = 60;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    }
  );
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function () {
      return this.getAttribute("role") === "status"
        ? new DOMRect(0, 0, 65, 60)
        : new DOMRect(0, 0, width, height);
    });
  try {
    render(
      <div data-ui-panel="stats">
        <header>Stats</header>
        <div data-testid="content">
          <PanelTooSmall />
        </div>
      </div>
    );
    expect(screen.getByTestId("content").contains(screen.getByRole("status"))).toBe(true);
    for ([width, height] of [
      [64, 60],
      [65, 59],
      [66, 65],
    ]) {
      act(() => resize());
      expect(Boolean(screen.queryByRole("status"))).toBe(width >= 65 && height >= 60);
    }
  } finally {
    rect.mockRestore();
    vi.unstubAllGlobals();
  }
});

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
