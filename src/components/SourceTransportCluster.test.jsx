/** @vitest-environment jsdom */
import { hoverForTip } from "@/testing/dwell.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SourceTransportCluster } from "./SourceTransportCluster.jsx";

const currentDir = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(currentDir, "SourceTransportCluster.jsx"), "utf8");

const baseState = {
  sourceLabel: "Live",
  statusLabel: "Ready",
  actionLabel: "START",
  chromeState: "ready",
  actionKind: "startLive",
};

describe("SourceTransportCluster", () => {
  it("switches transport shell and inherited text colors without animation", () => {
    expect(source).not.toMatch(/rounded-full p-0\.5 transition-/);
  });

  it("uses Font M throughout the transport pill", () => {
    expect(source).toMatch(/transport-pill[^"]*var\(--ui-font-m\)/);
    expect(source).not.toContain("var(--ui-font-mono)");
    expect(source).not.toContain("--ui-font-s");
    expect(source).not.toContain("text-[11px]");
    expect(source).not.toContain("text-[11.5px]");
    expect(source).not.toContain("text-xs");
  });

  it("uses semantic borders instead of hard-coded white tints", () => {
    expect(source).toContain("border-border");
    expect(source).not.toContain("border-white/");
  });

  it("keeps a solid primary accent for the ready action segment", () => {
    expect(source).toContain("bg-primary text-primary-foreground");
    expect(source).not.toContain("bg-primary/15 text-primary");
    expect(source).not.toContain("text-white");
    expect(source).not.toContain("var(--primary)_12%,transparent");
  });

  it("keeps ready chrome readable at minimum surface opacity", () => {
    expect(source).toContain("border border-border bg-secondary");
    expect(source).not.toContain("var(--secondary)_55%,transparent");
    expect(source).not.toContain("var(--border)_70%,transparent");
    expect(source).not.toContain("var(--primary)_var(--panel-opacity-control)");
    expect(source).not.toContain("var(--secondary)_var(--panel-opacity-control)");
  });

  it("keeps live and snapshot chrome readable at minimum surface opacity", () => {
    const css = readFileSync(join(currentDir, "../index.css"), "utf8");
    for (const name of ["live", "snapshot"]) {
      for (const [suffix, strength] of [
        ["surface", 10],
        ["active", 24],
        ["hover", 36],
        ["border", 50],
      ]) {
        expect(source).toContain(`var(--ui-${name}-${suffix})`);
        expect(css).toContain(
          `--ui-${name}-${suffix}: color-mix(in srgb, var(--ui-activity-${name}) ${strength}%, var(--secondary))`
        );
      }
    }
    expect(source).not.toMatch(/ui-activity-(?:live|snapshot)[^\n]*transparent/);
    expect(source).not.toContain("bg-background text-[color:var(--ui-activity-live)]");
    expect(source).not.toContain("bg-background text-[color:var(--ui-activity-snapshot)]");
  });

  it("uses compact header control sizing", () => {
    expect(source).toContain("h-[var(--ui-height-s)]");
    expect(source).toContain('data-label="LIVE"');
    expect(source).toContain('data-label="CANCEL"');
    expect(source).toContain("transport-clock-space");
    expect(source).toContain("font-semibold");
    expect(source).toContain("pl-3 pr-2");
    expect(source).toContain("px-1");
    expect(source).toContain("transport-action ml-1 h-full rounded-full px-2");
    expect(source).toContain("items-center justify-center gap-1");
    expect(source).not.toContain("w-[104px]");
    expect(source).not.toContain("w-[224px]");
    expect(source).not.toContain("min-w-[86px]");
    expect(source).not.toContain("max-w-[340px]");
    expect(source).not.toContain("h-8");
    expect(source).not.toContain("px-3.5");
  });

  it("renders source, status, and action as one continuous pill", () => {
    expect(source).toContain("relative inline-flex max-w-full items-center overflow-hidden");
    expect(source).toContain("h-[var(--ui-height-s)] rounded-full");
    expect(source).toContain("p-1");
    expect(source).toContain("rounded-full pl-3 pr-2");
    expect(source).not.toContain("relative inline-flex items-center gap-1.5");
    expect(source).not.toContain("h-[1em] w-px bg-current opacity-30");
    expect(source).not.toContain("border-l border-current/20");
    expect(source).not.toContain("rounded-xs px-3 text-[length:var(--ui-font-s)]");
  });

  it("allows the pill to shrink alongside the header actions", () => {
    expect(source).toContain("transport-pill");
    expect(source).toContain("transport-action-label");
  });
  it("sizes the source menu from content and trigger instead of a fixed width", () => {
    expect(source).toContain("min-w-[var(--radix-popover-trigger-width)]");
    expect(source).not.toContain("w-44");
    expect(source).not.toContain("w-72");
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
      expect(
        container.querySelector(".transport-clock-space").classList.contains("tabular-nums")
      ).toBe(true);
      expect(container.querySelector(".transport-status").classList.contains("tabular-nums")).toBe(
        true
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
    fireEvent.mouseLeave(label);
    Object.defineProperty(label, "scrollWidth", { value: 100 });
    hoverForTip(label);
    expect(screen.getByRole("tooltip").textContent).toBe("Ready");
    fireEvent.mouseLeave(label);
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
