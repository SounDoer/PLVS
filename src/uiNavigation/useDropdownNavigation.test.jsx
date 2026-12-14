/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, render, renderHook } from "@testing-library/react";
import { BlockingEditorsProvider, useBlockingEditor } from "../hooks/BlockingEditorsContext.jsx";
import { UiNavigationProvider, useUiNavigation, useUiSurface } from "./UiNavigationContext.jsx";
import { useDropdownNavigation } from "./useDropdownNavigation.js";
import { UiSurfaceScope } from "./uiSurfaceScope.jsx";
import { resetNavigationHold } from "./navigationHold.js";

function wrapper({ children }) {
  return (
    <BlockingEditorsProvider>
      <UiNavigationProvider getRevision={() => 2}>{children}</UiNavigationProvider>
    </BlockingEditorsProvider>
  );
}

describe("named dropdowns", () => {
  afterEach(() => {
    resetNavigationHold();
    vi.restoreAllMocks();
  });

  it("can open a dropdown inside its owning editor while unrelated targets remain blocked", async () => {
    const control = "mix-routing:input:0";
    const unrelated = "setting:channels.layout";
    const { result } = renderHook(
      () => {
        useBlockingEditor("sourceMix", true);
        useDropdownNavigation(unrelated);
        return {
          dropdown: useDropdownNavigation(control, { blockingEditorId: "sourceMix" }),
          navigation: useUiNavigation(),
        };
      },
      { wrapper }
    );
    const show = (target) =>
      result.current.navigation.showDropdown({
        control: target,
        expectedRevision: 2,
        expectedUiGeneration: result.current.navigation.inspectUi().uiGeneration,
      });
    await expect(show(unrelated)).rejects.toMatchObject({ reason: "uiConflict" });
    let pending;
    await act(async () => {
      pending = show(control);
      await Promise.resolve();
    });
    await expect(pending).resolves.toMatchObject({ surface: { target: { control } } });
    expect(result.current.dropdown.rootProps.open).toBe(true);
  });

  it("stays open when the agent's app takes focus back, and closes on the user's own input", async () => {
    const { result } = renderHook(
      () => ({
        dropdown: useDropdownNavigation("setting:appearance.interfaceSize"),
        navigation: useUiNavigation(),
      }),
      { wrapper }
    );
    /** @type {any} */
    let pending;
    await act(async () => {
      pending = result.current.navigation.showDropdown({
        control: "setting:appearance.interfaceSize",
        expectedRevision: 2,
        expectedUiGeneration: 0,
      });
      await Promise.resolve();
    });
    await pending;
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);

    // Radix Select asks to close on window blur.
    act(() => result.current.dropdown.rootProps.onOpenChange(false));
    expect(result.current.dropdown.rootProps.open).toBe(true);

    // Escape or a click elsewhere in PLVS arrives with the window focused.
    hasFocus.mockReturnValue(true);
    act(() => result.current.dropdown.rootProps.onOpenChange(false));
    expect(result.current.dropdown.rootProps.open).toBe(false);

    // Once the user has used the window, switching apps closes a dropdown again.
    act(() => result.current.dropdown.rootProps.onOpenChange(true));
    act(() => {
      document.dispatchEvent(new Event("pointerdown"));
    });
    hasFocus.mockReturnValue(false);
    act(() => result.current.dropdown.rootProps.onOpenChange(false));
    expect(result.current.dropdown.rootProps.open).toBe(false);
  });

  it("names the trigger and opens and closes through the owner's open state", async () => {
    const { result } = renderHook(
      () => ({
        dropdown: useDropdownNavigation("setting:appearance.interfaceSize"),
        navigation: useUiNavigation(),
      }),
      { wrapper }
    );
    expect(result.current.dropdown.triggerProps).toEqual({
      "data-ui-target": "setting:appearance.interfaceSize",
    });

    /** @type {any} */
    let pending;
    await act(async () => {
      pending = result.current.navigation.showDropdown({
        control: "setting:appearance.interfaceSize",
        expectedRevision: 2,
        expectedUiGeneration: 0,
      });
      await Promise.resolve();
    });
    const shown = await pending;
    expect(result.current.dropdown.rootProps.open).toBe(true);
    expect(shown.surface).toMatchObject({
      kind: "dropdown",
      target: { control: "setting:appearance.interfaceSize" },
    });

    await act(async () => {
      pending = result.current.navigation.closeSurface({
        surfaceId: shown.surface.surfaceId,
        expectedRevision: 2,
        expectedUiGeneration: result.current.navigation.inspectUi().uiGeneration,
      });
      await Promise.resolve();
    });
    await pending;
    expect(result.current.dropdown.rootProps.open).toBe(false);
  });

  it("closes with its parent while the parent's content is still animating out", async () => {
    /** @type {any} */
    const seen = {};
    function Dropdown() {
      seen.dropdown = useDropdownNavigation("panel-control:spectrum:spectrumPeakHold");
      return null;
    }
    function Menu() {
      const [open, setOpen] = useState(true);
      seen.navigation = useUiNavigation();
      useUiSurface({
        active: open,
        kind: "panelSettings",
        origin: "navigable",
        dismissible: true,
        supportedActions: ["close"],
        target: { panelId: "spectrum" },
        onClose: () => setOpen(false),
      });
      // Like a closing popover, the content stays mounted; only the scope reports the close.
      return (
        <UiSurfaceScope active={open}>
          <Dropdown />
        </UiSurfaceScope>
      );
    }
    render(<Menu />, { wrapper });

    /** @type {any} */
    let pending;
    await act(async () => {
      pending = seen.navigation.showDropdown({
        control: "panel-control:spectrum:spectrumPeakHold",
        expectedRevision: 2,
        expectedUiGeneration: seen.navigation.inspectUi().uiGeneration,
      });
      await Promise.resolve();
    });
    await pending;
    const kinds = () => seen.navigation.inspectUi().surfaces.map((surface) => surface.kind);
    expect(kinds()).toEqual(["panelSettings", "dropdown"]);

    const parent = seen.navigation
      .inspectUi()
      .surfaces.find((surface) => surface.kind === "panelSettings");
    await act(async () => {
      pending = seen.navigation.closeSurface({
        surfaceId: parent.surfaceId,
        expectedRevision: 2,
        expectedUiGeneration: seen.navigation.inspectUi().uiGeneration,
      });
      await Promise.resolve();
    });
    await pending;
    expect(seen.dropdown.rootProps.open).toBe(true);
    expect(kinds()).toEqual([]);
  });

  it("refuses an unnamed dropdown", async () => {
    const { result } = renderHook(
      () => ({ dropdown: useDropdownNavigation(undefined), navigation: useUiNavigation() }),
      { wrapper }
    );
    expect(result.current.dropdown.triggerProps).toEqual({});
    await expect(
      result.current.navigation.showDropdown({
        control: "setting:missing",
        expectedRevision: 2,
        expectedUiGeneration: 0,
      })
    ).rejects.toMatchObject({ reason: "surfaceUnavailable" });
  });
});
