/** @vitest-environment jsdom */
import { hoverForTip } from "@/testing/dwell.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SourceTransportCluster } from "./SourceTransportCluster.jsx";

const currentDir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(currentDir, "../index.css"), "utf8");

const baseState = {
  sourceLabel: "Live",
  statusLabel: "Ready",
  actionLabel: "START",
  chromeState: "ready",
  actionKind: "startLive",
};

function renderTransport(state = baseState) {
  const { container } = render(
    <SourceTransportCluster
      state={state}
      sourceMode="live"
      onSourceModeChange={vi.fn()}
      onPrimaryAction={vi.fn()}
    />
  );
  return {
    pill: container.querySelector(".transport-pill"),
    trigger: screen.getByRole("button", { name: "Source: Live" }),
    action: screen.getByRole("button", { name: state.actionLabel }),
  };
}

function expectClasses(element, ...classes) {
  expect(Array.from(element.classList)).toEqual(expect.arrayContaining(classes));
}

function classTokens(root) {
  return [root, ...root.querySelectorAll("[class]")].flatMap((node) => Array.from(node.classList));
}

describe("SourceTransportCluster", () => {
  it("switches transport shell and inherited text colors without animation", () => {
    const { pill } = renderTransport();
    expect(Array.from(pill.classList)).not.toContainEqual(
      expect.stringMatching(/^transition(?:$|-all$|-colors$|-\[.*color)/)
    );
  });

  it("uses Font M throughout the transport pill", () => {
    const { pill, action } = renderTransport();
    for (const element of [pill, action]) expectClasses(element, "text-[length:var(--ui-font-m)]");
    expect(classTokens(pill)).not.toContainEqual(
      expect.stringMatching(/--ui-font-(?:mono|s)|text-\[11(?:\.5)?px\]|text-xs/)
    );
  });

  it("uses semantic borders instead of hard-coded white tints", () => {
    const { pill } = renderTransport();
    expectClasses(pill, "border-border");
    expect(classTokens(pill)).not.toContainEqual(expect.stringMatching(/border-white\//));
  });

  it("keeps a solid primary accent for the ready action segment", () => {
    const { action } = renderTransport();
    expectClasses(action, "bg-primary", "text-primary-foreground");
    expect(classTokens(action)).not.toContainEqual(
      expect.stringMatching(/bg-primary\/|text-white|--primary\)_12%,transparent/)
    );
  });

  it("keeps ready chrome readable at minimum surface opacity", () => {
    const { pill } = renderTransport();
    expectClasses(pill, "border", "border-border", "bg-secondary");
    expect(classTokens(pill)).not.toContainEqual(
      expect.stringMatching(/--panel-opacity-control|--(?:secondary|border)\)_\d+%,transparent/)
    );
  });

  it.each([
    ["live", "STOP", "stopLive"],
    ["snapshot", "LIVE", "returnToLive"],
  ])("keeps %s chrome readable at minimum surface opacity", (name, actionLabel, actionKind) => {
    const { pill, action } = renderTransport({
      ...baseState,
      chromeState: name,
      statusLabel: "00:01:00",
      actionLabel,
      actionKind,
    });
    const text = `text-[color:var(--ui-activity-${name})]`;
    expectClasses(
      pill,
      text,
      `border-[color:var(--ui-${name}-border)]`,
      `bg-[color:var(--ui-${name}-surface)]`
    );
    expectClasses(
      action,
      text,
      `bg-[color:var(--ui-${name}-active)]`,
      `hover:bg-[color:var(--ui-${name}-hover)]`
    );
    for (const element of [pill, action]) {
      expect(element.classList.contains("bg-background")).toBe(false);
      expect(element.className).not.toMatch(/ui-activity-(?:live|snapshot)[^ ]*transparent/);
    }
    for (const [suffix, strength] of [
      ["surface", 10],
      ["active", 24],
      ["hover", 36],
      ["border", 50],
    ]) {
      expect(css).toContain(
        `--ui-${name}-${suffix}: color-mix(in srgb, var(--ui-activity-${name}) ${strength}%, var(--secondary))`
      );
    }
  });

  it("uses compact header control sizing", () => {
    const { pill, trigger, action } = renderTransport();
    expectClasses(pill, "h-[var(--ui-height-s)]");
    expectClasses(pill.querySelector('[data-label="LIVE"]'), "pl-3", "pr-2");
    expectClasses(pill.querySelector('[data-label="CANCEL"]'), "px-2");
    expectClasses(pill.querySelector(".transport-clock-space"), "px-1");
    expectClasses(trigger, "font-semibold", "pl-3", "pr-2");
    expectClasses(
      action,
      "transport-action",
      "ml-1",
      "h-full",
      "rounded-full",
      "px-2",
      "items-center",
      "justify-center",
      "gap-1"
    );
    const tokens = classTokens(pill);
    for (const size of ["w-[104px]", "w-[224px]", "min-w-[86px]", "max-w-[340px]", "h-8", "px-3.5"])
      expect(tokens).not.toContain(size);
  });

  it("renders source, status, and action as one continuous pill", () => {
    const { pill, trigger, action } = renderTransport();
    expectClasses(
      pill,
      "relative",
      "inline-flex",
      "max-w-full",
      "items-center",
      "overflow-hidden",
      "rounded-full"
    );
    expectClasses(trigger, "rounded-full", "pl-3", "pr-2");
    for (const segment of [trigger, screen.getByText("Ready"), action])
      expect(pill.contains(segment)).toBe(true);
    const tokens = classTokens(pill);
    for (const divider of ["gap-1.5", "w-px", "border-l", "border-current/20", "rounded-xs"])
      expect(tokens).not.toContain(divider);
  });

  it("allows the pill to shrink alongside the header actions", () => {
    const { pill, trigger, action } = renderTransport();
    expectClasses(pill, "max-w-full");
    expect(trigger.querySelector(".transport-source-label").textContent).toBe("Live");
    expect(action.querySelector(".transport-action-label").textContent).toBe("START");
  });

  it("sizes the source menu from content and trigger instead of a fixed width", () => {
    const { trigger } = renderTransport();
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu");
    expectClasses(menu, "min-w-[var(--radix-popover-trigger-width)]", "w-auto", "p-1");
    expect(menu.classList.contains("w-44")).toBe(false);
    expect(menu.classList.contains("w-72")).toBe(false);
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
