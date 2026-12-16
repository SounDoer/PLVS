/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { BlockingEditorsProvider } from "../hooks/BlockingEditorsContext.jsx";
import { UiNavigationProvider, useUiNavigation } from "./UiNavigationContext.jsx";
import { locateUiTarget } from "./uiTargets.js";
import { readTargetScroll, scrollUiTarget, scrollTargetInfo } from "./uiScroll.js";

function fixture() {
  const box = document.createElement("div");
  box.dataset.uiTarget = "scroll:settings";
  box.style.overflowY = "auto";
  Object.defineProperties(box, { clientHeight: { value: 100 }, scrollHeight: { value: 500 } });
  box.getBoundingClientRect = () => new DOMRect(0, 10, 100, 100);
  const row = document.createElement("div");
  row.dataset.uiTarget = "setting:example";
  row.getBoundingClientRect = () => new DOMRect(0, 410 - box.scrollTop, 50, 20);
  box.append(row);
  document.body.append(box);
  return { box, row };
}
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});
describe("main WebView scroll navigation", () => {
  it("rejects hidden windows before no-op requests or scroll-start events", async () => {
    const { box } = fixture();
    const start = vi.fn();
    box.addEventListener("plvs-scroll-start", start);
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const target = "scroll:settings";
    for (const to of ["top", "bottom"]) {
      await expect(scrollUiTarget("ui.scroll", { target, to })).rejects.toMatchObject({
        reason: "uiTargetNotVisible",
      });
    }
    await expect(scrollUiTarget("ui.reveal", { target })).rejects.toMatchObject({
      reason: "uiTargetNotVisible",
    });
    expect(start).not.toHaveBeenCalled();
    expect(box.scrollTop).toBe(0);
  });
  it.each([1, 2])("rejects a window hidden on settlement frame %i", async (hideAt) => {
    const { box } = fixture();
    let frame = 0;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => frame === hideAt);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frame++;
      queueMicrotask(() => callback(performance.now()));
      return frame;
    });
    await expect(scrollUiTarget("ui.reveal", { target: "setting:example" })).rejects.toMatchObject({
      reason: "uiTargetNotVisible",
    });
    expect(box.scrollTop).toBe(320);
  });
  it("reports the actual range, clamps offsets and skips redundant moves", async () => {
    const { box } = fixture();
    const start = vi.fn();
    box.addEventListener("plvs-scroll-start", start);
    const move = (params) => scrollUiTarget("ui.scroll", { target: "scroll:settings", ...params });
    expect((await move({ percent: 50 })).scroll).toMatchObject({
      top: 200,
      maxTop: 400,
      clientHeight: 100,
      percent: 50,
    });
    expect((await move({ by: -300 })).scroll.top).toBe(0);
    expect((await move({ to: "top" })).changed).toBe(false);
    expect((await move({ to: "bottom", durationMs: 20 })).scroll.top).toBe(400);
    expect(readTargetScroll("setting:example").top).toBe(400);
    box.scrollTop = 400.4;
    expect(readTargetScroll("setting:example")).toMatchObject({ top: 400, percent: 100 });
    expect((await move({ to: "bottom" })).changed).toBe(false);
    expect(start).toHaveBeenCalledTimes(3);
  });
  it.each(["inert", "aria-hidden", "visibility", "document.hidden"])(
    "stops a reveal before the next movement when %s hides the target",
    async (mode) => {
      const { box } = fixture();
      let time = 0;
      vi.spyOn(performance, "now").mockImplementation(() => time);
      let tick;
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
        tick = callback;
        return 1;
      });
      const pending = scrollUiTarget("ui.reveal", { target: "setting:example", durationMs: 100 });
      time = 50;
      tick(time);
      await Promise.resolve();
      expect(box.scrollTop).toBe(160);
      if (mode === "document.hidden") vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      else if (mode === "visibility") box.style.visibility = "hidden";
      else box.setAttribute(mode, "true");
      time = 100;
      tick(time);
      await expect(pending).rejects.toMatchObject({ reason: "uiTargetNotVisible" });
      expect(box.scrollTop).toBe(160);
    }
  );
  it("reveals an offscreen row once and keeps focus untouched", async () => {
    const { box } = fixture();
    const reveal = () => scrollUiTarget("ui.reveal", { target: "setting:example" });
    expect((await reveal()).changed).toBe(true);
    expect(box.scrollTop).toBe(320);
    expect((await reveal()).changed).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });
  it("reveals a row inside a menu scaled by its zoom transition", async () => {
    const { box, row } = fixture();
    // At 95% scale the 100 px viewport covers 95 screen pixels; offsets stay in layout pixels.
    Object.defineProperty(box, "offsetHeight", { value: 100 });
    box.getBoundingClientRect = () => new DOMRect(0, 10, 95, 95);
    row.getBoundingClientRect = () => new DOMRect(0, 10 + (400 - box.scrollTop) * 0.95, 47.5, 19);
    await scrollUiTarget("ui.reveal", { target: "setting:example" });
    expect(box.scrollTop).toBeCloseTo(320, 6);
    expect(locateUiTarget("setting:example").visible).toBe(true);
  });
  it("discovers both axes and reveals a vertically clipped row inside a horizontal strip", async () => {
    const { box, row } = fixture();
    const strip = document.createElement("div");
    strip.dataset.uiTarget = "scroll:dock-strip";
    strip.style.overflowX = "auto";
    Object.defineProperties(strip, { clientWidth: { value: 100 }, scrollWidth: { value: 350 } });
    strip.getBoundingClientRect = () => new DOMRect(0, 0, 100, 120);
    document.body.append(strip);
    strip.append(box);
    row.getBoundingClientRect = () =>
      new DOMRect(250 - strip.scrollLeft, 410 - box.scrollTop, 50, 20);
    expect(scrollTargetInfo().map((entry) => entry.scroll.axes)).toEqual([["x"], ["y"]]);
    expect(locateUiTarget("setting:example").visible).toBe(false);
    await scrollUiTarget("ui.reveal", { target: "setting:example" });
    expect(strip.scrollLeft).toBe(200);
    expect(box.scrollTop).toBe(320);
    expect(locateUiTarget("setting:example").visible).toBe(true);
    const move = (params) =>
      scrollUiTarget("ui.scroll", { target: "scroll:dock-strip", ...params });
    expect((await move({ to: "right" })).scroll.percentX).toBe(100);
    expect((await move({ axis: "x", percent: 50 })).scroll.left).toBe(125);
    expect((await move({ axis: "x", by: -50 })).scroll.left).toBe(75);
    expect((await move({ to: "left" })).scroll.left).toBe(0);
    expect(box.scrollTop).toBe(320);
  });
  it("rejects stale requests, absent targets and hidden controls before motion", async () => {
    const { box, row } = fixture();
    const { result } = renderHook(() => useUiNavigation(), {
      wrapper: ({ children }) => (
        <BlockingEditorsProvider>
          <UiNavigationProvider getRevision={() => 3}>{children}</UiNavigationProvider>
        </BlockingEditorsProvider>
      ),
    });
    const move = (params) =>
      result.current.scrollTarget("ui.scroll", {
        target: "setting:example",
        by: 30,
        expectedRevision: 3,
        expectedUiGeneration: result.current.inspectUi().uiGeneration,
        ...params,
      });
    await expect(move({ expectedRevision: 2 })).rejects.toMatchObject({
      reason: "revisionConflict",
    });
    await expect(move({ expectedUiGeneration: 42 })).rejects.toMatchObject({
      reason: "uiGenerationConflict",
    });
    await expect(move({ target: "setting:unknown" })).rejects.toMatchObject({
      reason: "uiTargetNotFound",
    });
    row.style.visibility = "hidden";
    await expect(move({})).rejects.toMatchObject({ reason: "uiTargetNotVisible" });
    expect(box.scrollTop).toBe(0);
  });
});
