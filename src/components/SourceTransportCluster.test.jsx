/** @vitest-environment jsdom */
import { hoverForTip } from "@/testing/dwell.js";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SourceTransportCluster } from "./SourceTransportCluster.jsx";

const baseState = {
  sourceLabel: "Live",
  statusLabel: "Ready",
  actionLabel: "START",
  chromeState: "ready",
  actionKind: "startLive",
};

describe("SourceTransportCluster", () => {
  it("compacts the controls before hiding the clock and restores both when space returns", () => {
    const observers = new Map();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback) {
          this.callback = callback;
        }
        observe(element) {
          observers.set(element, this.callback);
        }
        unobserve(element) {
          observers.delete(element);
        }
        disconnect() {}
      }
    );
    try {
      const { container } = render(
        <SourceTransportCluster
          state={baseState}
          sourceMode="live"
          onSourceModeChange={vi.fn()}
          onPrimaryAction={vi.fn()}
        />
      );
      const sizing = container.querySelector('[data-label="LIVE"]').parentElement;
      expect(sizing.querySelector('[data-label="CANCEL"]')).toBeTruthy();
      const clock = sizing.querySelector('[data-label^="0"]');
      const content = screen.getByRole("button", { name: "START" }).parentElement;
      expect(content.contains(screen.getByText("Ready"))).toBe(true);
      expect(content.contains(screen.getByRole("button", { name: "Source: Live" }))).toBe(true);
      // The clock and two 24px icons need 128px. Full labels need 240px.
      vi.spyOn(sizing, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 240, 24));
      vi.spyOn(sizing.parentElement, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 240, 24)
      );
      vi.spyOn(clock, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 80, 24));
      const bounds = vi.spyOn(content, "getBoundingClientRect");
      for (const [width, compact, hidden] of /** @type {const} */ ([
        [240, false, false],
        [239, true, false],
        [128, true, false],
        [127, true, true],
        [240, false, false],
      ])) {
        bounds.mockReturnValue(new DOMRect(0, 0, width, 24));
        observers.get(content)();
        expect(content.hasAttribute("data-compact")).toBe(compact);
        expect(content.hasAttribute("data-hide-status")).toBe(hidden);
      }
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("reserves three hour digits and grows only for longer clocks", () => {
    const pill = (statusLabel) => (
      <SourceTransportCluster
        sourceMode="live"
        onPrimaryAction={vi.fn()}
        onSourceModeChange={vi.fn()}
        state={{ ...baseState, statusLabel }}
      />
    );
    const { container, rerender } = render(pill("Ready"));
    for (const [label, digits] of /** @type {const} */ ([
      ["Ready", 9],
      ["999:59:59", 9],
      ["1000:00:00", 10],
      ["10000:00:00", 11],
      ["00:00:00", 9],
    ])) {
      rerender(pill(label));
      expect(container.querySelector('[data-label^="0"]').getAttribute("data-label")).toBe(
        "0".repeat(digits - 6) + ":00:00"
      );
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it("renders source, status, and primary action", () => {
    render(
      <SourceTransportCluster
        state={baseState}
        sourceMode="live"
        onSourceModeChange={vi.fn()}
        onPrimaryAction={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: "Source: Live" })).toBeTruthy();
    expect(screen.getByText("Ready")).toBeTruthy();
    expect(screen.getByRole("button", { name: "START" })).toBeTruthy();
  });

  it("shows a themed status tip only when the label is clipped", () => {
    render(
      <SourceTransportCluster
        state={baseState}
        sourceMode="live"
        onSourceModeChange={vi.fn()}
        onPrimaryAction={vi.fn()}
      />
    );
    const label = screen.getByText("Ready");
    expect(label.hasAttribute("title")).toBe(false);
    Object.defineProperty(label, "clientWidth", { value: 80 });
    Object.defineProperty(label, "scrollWidth", { configurable: true, value: 80 });
    hoverForTip(label);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerLeave(label);
    Object.defineProperty(label, "scrollWidth", { value: 100 });
    hoverForTip(label);
    expect(screen.getByRole("tooltip").textContent).toBe("Ready");
    fireEvent.pointerLeave(label);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("fires the primary action with the derived action kind", () => {
    const onPrimaryAction = vi.fn();
    render(
      <SourceTransportCluster
        state={baseState}
        sourceMode="live"
        onSourceModeChange={vi.fn()}
        onPrimaryAction={onPrimaryAction}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "START" }));
    expect(onPrimaryAction).toHaveBeenCalledWith("startLive");
  });

  it("opens a source menu and switches to File", () => {
    const onSourceModeChange = vi.fn();
    render(
      <SourceTransportCluster
        state={baseState}
        sourceMode="live"
        onSourceModeChange={onSourceModeChange}
        onPrimaryAction={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Source: Live" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "FILE" }));
    expect(onSourceModeChange).toHaveBeenCalledWith("file");
  });

  it("renders compact source options without header or descriptions", () => {
    render(
      <SourceTransportCluster
        state={baseState}
        sourceMode="live"
        onSourceModeChange={vi.fn()}
        onPrimaryAction={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Source: Live" }));
    expect(screen.queryByText("Source")).toBeNull();
    expect(screen.queryByText("System playback / input monitoring")).toBeNull();
    expect(screen.queryByText("Analyze a local audio or video file")).toBeNull();
    expect(screen.getByRole("menuitemradio", { name: "LIVE" })).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: "FILE" })).toBeTruthy();
  });

  it("closes the source menu when clicking outside", async () => {
    render(
      <>
        <SourceTransportCluster
          state={baseState}
          sourceMode="live"
          onSourceModeChange={vi.fn()}
          onPrimaryAction={vi.fn()}
        />
        <button type="button">Outside</button>
      </>
    );

    fireEvent.click(screen.getByRole("button", { name: "Source: Live" }));
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.pointerDown(document.body);
    fireEvent.mouseDown(screen.getByRole("button", { name: "Outside" }));
    fireEvent.click(screen.getByRole("button", { name: "Outside" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("marks the current source in the menu", () => {
    render(
      <SourceTransportCluster
        state={{
          ...baseState,
          sourceLabel: "File",
          statusLabel: "No file",
          actionLabel: "ANALYZE",
        }}
        sourceMode="file"
        onSourceModeChange={vi.fn()}
        onPrimaryAction={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Source: File" }));
    expect(screen.getByRole("menuitemradio", { name: "FILE", checked: true })).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: "LIVE", checked: false })).toBeTruthy();
  });

  it.each(["horizontal", "dock"])("disables the %s primary action", (presentation) => {
    const onPrimaryAction = vi.fn();
    render(
      <SourceTransportCluster
        presentation={presentation}
        state={{
          sourceLabel: "File",
          statusLabel: "00:02:00",
          actionLabel: "REANALYZE",
          chromeState: "ready",
          actionKind: "reanalyzeFile",
          primaryActionDisabled: true,
        }}
        sourceMode="file"
        onSourceModeChange={vi.fn()}
        onPrimaryAction={onPrimaryAction}
      />
    );

    const action = screen.getByRole("button", { name: /^reanalyze$/i });
    expect(/** @type {HTMLButtonElement} */ (action).disabled).toBe(true);
    fireEvent.click(action);
    expect(onPrimaryAction).not.toHaveBeenCalled();
  });
});

describe("SourceTransportCluster sourceLocked", () => {
  it("renders the source label as static text when locked", () => {
    render(
      <SourceTransportCluster
        state={baseState}
        sourceMode="live"
        sourceLocked
        onSourceModeChange={vi.fn()}
        onPrimaryAction={vi.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: /source:/i })).toBeNull();
    expect(screen.getByText("Live")).toBeTruthy();
  });

  it("keeps the popover trigger when unlocked", () => {
    render(
      <SourceTransportCluster
        state={baseState}
        sourceMode="live"
        onSourceModeChange={vi.fn()}
        onPrimaryAction={vi.fn()}
      />
    );
    expect(screen.getByRole("button", { name: /source:/i })).toBeTruthy();
  });
});
