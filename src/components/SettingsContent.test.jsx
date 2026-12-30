/** @vitest-environment jsdom */
import { hoverForTip } from "@/testing/dwell.js";
import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as webDisplay from "../ipc/webDisplayProbe.js";
import { SettingsContent } from "./SettingsContent.jsx";
import { SettingsSheetFrame, SettingsWindowFrame } from "./settings/SettingsFrames.jsx";
import { BlockingEditorsProvider } from "../hooks/BlockingEditorsContext.jsx";
import { UiNavigationProvider, useUiNavigation } from "../uiNavigation/UiNavigationContext.jsx";

beforeEach(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

function props() {
  return {
    settingsOpen: true,
    setSettingsOpen: vi.fn(),
    appearance: "system",
    setAppearanceMode: vi.fn(),
    fixedThemeSelectValue: "plvs-dark",
    setFixedThemeIdFromPicker: vi.fn(),
    channelCount: 2,
    channelLabelTokens: ["L", "R"],
    channelLabelHasOverride: false,
    selectedLayoutId: "stereo",
    setChannelLayout: vi.fn(),
    setChannelLabelToken: vi.fn(),
    resetChannelLabels: vi.fn(),
    appVersion: "0.24.1",
    latestVersion: undefined,
    releaseUrl: undefined,
    onResetConfiguration: vi.fn(),
    onOpenFeedback: vi.fn(),
    setAutostartEnabled: vi.fn(),
    autostartReady: true,
  };
}

describe("shared Settings content", () => {
  it.each([SettingsSheetFrame, SettingsWindowFrame])(
    "reviews the current Library before importing in %p",
    (Frame) => {
      const decide = vi.fn();
      const values = { ...props(), Frame, onDecideConfigurationImport: decide };
      const review = { id: 42, current: { Mixes: 2 }, backup: { Mixes: null } };
      const { rerender } = render(<SettingsContent {...values} />);
      rerender(<SettingsContent {...values} configurationReview={review} />);
      expect(screen.getByRole("row", { name: "Mixes 2 Keep Current" })).toBeTruthy();
      expect(
        screen.getByRole("button", {
          name: "Import and Restart",
          description: /saved Mixes unchanged/,
        })
      ).toBeTruthy();
      expect(screen.queryByText(/delete all saved Mixes/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(decide).toHaveBeenCalledWith(42, false);
      rerender(
        <SettingsContent
          {...values}
          configurationReview={{ ...review, id: 43, backup: { Mixes: 0 } }}
        />
      );
      expect(screen.getByRole("cell", { name: "0" })).toBeTruthy();
      expect(screen.queryByText("Keep Current")).toBeNull();
      expect(screen.getByText(/delete all saved Mixes/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Import and Restart" }));
      expect(decide).toHaveBeenLastCalledWith(43, true);
    }
  );
  it.each([
    ["normal", SettingsSheetFrame],
    ["Dock", SettingsWindowFrame],
  ])("uses the themed update-error tip in the %s frame", (_name, Frame) => {
    render(
      <SettingsContent
        {...props()}
        Frame={Frame}
        updateStatus="ok"
        hasUpdate
        latestVersion="2.0.0"
        updateActivity={{ readyVersion: "2.0.0", downloadError: "Disk full" }}
      />
    );
    const close = screen.getByRole("button", { name: "Close settings" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    hoverForTip(close);
    expect(screen.getByRole("tooltip").textContent).toBe("Close Settings");
    fireEvent.pointerLeave(close);

    const status = screen.getByText("Update Ready · Download Failed");
    expect(status.getAttribute("title")).toBeNull();
    hoverForTip(status);
    expect(screen.getByRole("tooltip").textContent).toBe("Disk full");
    fireEvent.pointerLeave(status);
    const summary = screen.getByText("Download Error Details");
    fireEvent.click(summary);
    expect(summary.parentElement.hasAttribute("open")).toBe(true);
    expect(summary.parentElement.textContent).toContain("Disk full");
  });

  it.each([
    ["normal", SettingsSheetFrame],
    ["Dock", SettingsWindowFrame],
  ])(
    "places Web above Hardware and dismisses the QR code before the %s frame",
    async (_name, Frame) => {
      const observe = vi.spyOn(webDisplay, "observeWebDisplay").mockImplementation((notify) => {
        notify({ available: true, running: true, url: "http://localhost/" });
        return () => {};
      });
      try {
        const values = props();
        render(<SettingsContent {...values} Frame={Frame} />);
        const web = screen.getByRole("switch", { name: "web display" });
        const hardware = screen.getByRole("switch", { name: "hardware display" });
        expect(
          web.compareDocumentPosition(hardware) & Node.DOCUMENT_POSITION_FOLLOWING
        ).toBeTruthy();
        const qr = screen.getByRole("button", { name: "web display qr code" });
        fireEvent.click(qr);
        await screen.findByRole("dialog", { name: "web display qr code" });
        fireEvent.keyDown(qr, { key: "Escape" });
        expect(screen.queryByRole("dialog", { name: "web display qr code" })).toBeNull();
        expect(values.setSettingsOpen).not.toHaveBeenCalled();
      } finally {
        observe.mockRestore();
      }
    }
  );

  it("renders identical settings sections and controls through both frames", () => {
    const values = props();
    const view = render(<SettingsContent {...values} Frame={SettingsSheetFrame} />);
    const sections = () =>
      [...document.querySelectorAll("[data-settings-section-id]")].map((node) =>
        node.getAttribute("data-settings-section-id")
      );
    const controls = () =>
      screen
        .getAllByRole("button")
        .map((node) => node.getAttribute("aria-label") ?? node.textContent);
    const normalSections = sections();
    const normalControls = controls();
    view.rerender(<SettingsContent {...values} Frame={SettingsWindowFrame} />);
    expect(sections()).toEqual(normalSections);
    expect(controls()).toEqual(normalControls);
    fireEvent.click(screen.getByRole("switch", { name: "Open at Login" }));
    expect(values.setAutostartEnabled).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Feedback" }));
    expect(values.onOpenFeedback).toHaveBeenCalledOnce();
  });

  it("keeps the stable window open on blur and closes through the shared close action", async () => {
    const values = props();
    function Host() {
      const [open, setOpen] = useState(true);
      return (
        <SettingsContent
          {...values}
          Frame={SettingsWindowFrame}
          settingsOpen={open}
          setSettingsOpen={setOpen}
        />
      );
    }
    render(<Host />);
    fireEvent.blur(window);
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("settles semantic section navigation in the stable window", async () => {
    let navigation;
    function Host() {
      navigation = useUiNavigation();
      const [open, setOpen] = useState(false);
      return (
        <SettingsContent
          {...props()}
          Frame={SettingsWindowFrame}
          settingsOpen={open}
          setSettingsOpen={setOpen}
        />
      );
    }
    render(
      <BlockingEditorsProvider>
        <UiNavigationProvider getRevision={() => 4}>
          <Host />
        </UiNavigationProvider>
      </BlockingEditorsProvider>
    );
    let pending;
    await act(async () => {
      pending = navigation.showSettings({
        section: "analysis",
        expectedRevision: 4,
        expectedUiGeneration: navigation.inspectUi().uiGeneration,
      });
      await Promise.resolve();
    });
    await pending;
    expect(document.activeElement?.getAttribute("data-settings-section-id")).toBe("analysis");
  });
  it("keeps a requested section in view while the content settles, until the user scrolls", async () => {
    const observers = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback) {
          this.callback = callback;
          this.disconnected = false;
          observers.push(this);
        }
        observe() {}
        disconnect() {
          this.disconnected = true;
        }
      }
    );
    const scrolls = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrolls;
    let navigation;
    function Host() {
      navigation = useUiNavigation();
      const [open, setOpen] = useState(false);
      return (
        <SettingsContent
          {...props()}
          Frame={SettingsWindowFrame}
          settingsOpen={open}
          setSettingsOpen={setOpen}
        />
      );
    }
    render(
      <BlockingEditorsProvider>
        <UiNavigationProvider getRevision={() => 4}>
          <Host />
        </UiNavigationProvider>
      </BlockingEditorsProvider>
    );
    let pending;
    await act(async () => {
      pending = navigation.showSettings({
        section: "about",
        expectedRevision: 4,
        expectedUiGeneration: navigation.inspectUi().uiGeneration,
      });
      await Promise.resolve();
    });
    await pending;
    const about = document.querySelector('[data-settings-section-id="about"]');
    expect(scrolls.mock.contexts.at(-1)).toBe(about);
    const count = scrolls.mock.calls.length;
    // Content above the section changes height after opening (an asynchronous status row).
    act(() => observers.filter((o) => !o.disconnected).forEach((o) => o.callback([])));
    expect(scrolls.mock.calls.length).toBe(count + 1);
    expect(scrolls.mock.contexts.at(-1)).toBe(about);
    fireEvent.wheel(document.querySelector("[data-settings-scroll]"));
    act(() => observers.filter((o) => !o.disconnected).forEach((o) => o.callback([])));
    expect(scrolls.mock.calls.length).toBe(count + 1);
    expect(observers.every((observer) => observer.disconnected)).toBe(true);
  });
});
