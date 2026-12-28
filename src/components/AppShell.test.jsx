/** @vitest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import { standIn } from "../testing/standIn.js";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../runtime/MeterRuntimeEngines.jsx", () => ({ MeterRuntimeEngines: () => null }));
vi.mock("./AppHeader.jsx", () => ({ AppHeader: () => <header /> }));
vi.mock("./FileAnalysisSummary.jsx", () => ({
  FileAnalysisSummary: () => <section aria-label="File Summary" />,
}));
vi.mock("./FileDropOverlay.jsx", () => ({ FileDropOverlay: () => null }));
vi.mock("../workspace/SplitLayout.jsx", () => ({ SplitLayout: () => null }));
vi.mock("../workspace/DragContext.jsx", () => ({
  DragProvider: ({ children }) => <>{children}</>,
}));
vi.mock("../workspace/WorkspaceContext.jsx", () => ({
  useWorkspaceStore: () => ({ moveTab: vi.fn(), addPanelAt: vi.fn() }),
}));
vi.mock("../dock/DockStrip.jsx", () => ({ DockStrip: () => null }));
vi.mock("./RecordingIndicator.jsx", () => ({ RecordingIndicator: () => null }));

import { AppShell } from "./AppShell.jsx";
import { Popover, PopoverContent } from "./ui/popover.jsx";

const baseFooter = {
  sourceLabel: "Output · Test Device",
  audioDrop: null,
  loudnessProfileName: null,
  activePresetName: "Default",
  hasUpdate: false,
};

// Every child these bundles are forwarded to is mocked above, so empty ones stand in for them.
/** @type {import("react").ComponentProps<typeof AppShell>} */
const baseProps = standIn({
  historyState: { sourceMode: "live", selectedOffset: -1 },
  runtimeEnginesProps: {},
  fileDropProps: {},
  focusView: { autoHideControls: false, compactPanels: false, borderless: false },
  focusControlsVisible: true,
  shellHandlers: {},
  headerProps: {},
  showFileAnalysisResult: false,
  fileSummaryProps: {},
});

it("dismisses a popover before the auto-hidden toolbar has appeared and keeps drag available", () => {
  const handleWindowDrag = vi.fn();
  const { container } = render(
    <AppShell
      {...baseProps}
      focusView={{ ...baseProps.focusView, autoHideControls: true }}
      focusControlsVisible={false}
      shellHandlers={{ ...baseProps.shellHandlers, handleWindowDrag }}
      footer={baseFooter}
    >
      <Popover defaultOpen>
        <PopoverContent>File details</PopoverContent>
      </Popover>
    </AppShell>
  );
  expect(screen.getByText("File details")).toBeTruthy();
  fireEvent.pointerDown(container.querySelector(".cursor-move"), { button: 0 });
  expect(screen.queryByText("File details")).toBeNull();
  expect(handleWindowDrag).toHaveBeenCalledOnce();
});

it("keeps File Summary available without revealing the auto-hidden toolbar on hover", () => {
  const showFocusControls = vi.fn();
  const props = {
    ...baseProps,
    historyState: { sourceMode: "file", selectedOffset: -1 },
    showFileAnalysisResult: true,
    focusView: { ...baseProps.focusView, autoHideControls: true },
    shellHandlers: { ...baseProps.shellHandlers, showFocusControls },
    footer: baseFooter,
  };
  const { rerender } = render(<AppShell {...props} focusControlsVisible={false} />);
  const summary = screen.getByRole("region", { name: "File Summary" });
  expect(screen.queryByRole("banner")).toBeNull();
  fireEvent.pointerOver(summary);
  expect(showFocusControls).not.toHaveBeenCalled();

  rerender(<AppShell {...props} focusControlsVisible />);
  expect(screen.getByRole("banner")).toBeTruthy();
  expect(screen.getByRole("region", { name: "File Summary" })).toBe(summary);
});

describe("AppShell footer", () => {
  it("restores released history only when the user asks and disables a duplicate task", () => {
    const restore = vi.fn();
    const props = { pending: false, disabled: false, onRestore: restore };
    const { rerender } = render(
      <AppShell {...baseProps} footer={baseFooter} fileHistoryRestore={props} />
    );
    expect(screen.getByText(/Whole-file results are still available/)).toBeTruthy();
    expect(restore).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Restore History" }));
    expect(restore).toHaveBeenCalledOnce();
    rerender(
      <AppShell
        {...baseProps}
        footer={baseFooter}
        fileHistoryRestore={{ ...props, pending: true, disabled: true }}
      />
    );
    expect(screen.getByRole("status").textContent).toContain("Preparing browsing history");
    fireEvent.click(screen.getByRole("button", { name: "Restore History" }));
    expect(restore).toHaveBeenCalledOnce();
  });
  it("keeps updates out of the permanent footer", () => {
    render(
      <AppShell
        {...baseProps}
        headerProps={standIn({
          statusItems: [
            { id: "update", kind: "update", text: "Update Available", details: "Update Available" },
          ],
        })}
        footer={baseFooter}
      />
    );
    expect(screen.queryByText(/Update Available/)).toBeNull();
    expect(screen.getByText("Source")).toBeTruthy();
  });

  it("marks only the main workspace as History while a snapshot is selected", () => {
    const { rerender } = render(
      <AppShell
        {...baseProps}
        historyState={{ sourceMode: "live", selectedOffset: 2 }}
        footer={baseFooter}
      />
    );
    expect(
      document.querySelector('[data-visual-capture-surface="main"]')?.hasAttribute("data-history")
    ).toBe(true);

    rerender(
      <AppShell
        {...baseProps}
        historyState={{ sourceMode: "live", selectedOffset: -1 }}
        footer={baseFooter}
      />
    );
    expect(
      document.querySelector('[data-visual-capture-surface="main"]')?.hasAttribute("data-history")
    ).toBe(false);

    rerender(
      <AppShell
        {...baseProps}
        historyState={{ sourceMode: "file", selectedOffset: 2 }}
        footer={baseFooter}
      />
    );
    expect(
      document.querySelector('[data-visual-capture-surface="main"]')?.hasAttribute("data-history")
    ).toBe(false);
  });
  it("keeps layout warnings and audio-drop conditions out of the footer", () => {
    render(
      <AppShell
        {...baseProps}
        headerProps={standIn({
          statusItems: [
            {
              id: "channel-layout",
              kind: "warning",
              text: "Channel Layout Unknown",
              details: "Loudness uses channels 1–2.",
            },
          ],
        })}
        footer={baseFooter}
      />
    );
    expect(screen.queryByText(/Channel Layout Unknown/i)).toBeNull();
    expect(screen.queryByText(/Audio Dropped/i)).toBeNull();
  });

  it("shows the preset item only while a preset is active", () => {
    const { rerender } = render(<AppShell {...baseProps} footer={baseFooter} />);
    expect(screen.getByText("Preset")).toBeTruthy();
    expect(screen.getByText("Default")).toBeTruthy();

    rerender(<AppShell {...baseProps} footer={{ ...baseFooter, activePresetName: null }} />);
    expect(screen.queryByText("Preset")).toBeNull();
  });
});

it("keeps Settings ownership mounted while switching normal and Dock presentations", () => {
  const mounted = vi.fn();
  const unmounted = vi.fn();
  function Owner() {
    useEffect(() => {
      mounted();
      return unmounted;
    }, []);
    return null;
  }
  const view = render(<AppShell {...baseProps} footer={baseFooter} settingsOverlays={<Owner />} />);
  view.rerender(
    <AppShell {...baseProps} footer={baseFooter} docked settingsOverlays={<Owner />} />
  );
  view.rerender(<AppShell {...baseProps} footer={baseFooter} settingsOverlays={<Owner />} />);
  expect(mounted).toHaveBeenCalledOnce();
  expect(unmounted).not.toHaveBeenCalled();
});
