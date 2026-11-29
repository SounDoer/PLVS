import { describe, expect, it } from "vitest";
import {
  getPanelAxisTicks,
  panelAxisTicksVersion,
  publishPanelAxisTicks,
  subscribePanelAxisTicks,
} from "./panelAxisTicks.js";

describe("panelAxisTicks", () => {
  it("keeps each panel's ticks and tells listeners only about real changes", () => {
    let heard = 0;
    const stop = subscribePanelAxisTicks(() => {
      heard += 1;
    });
    const before = panelAxisTicksVersion();
    publishPanelAxisTicks("spectrum-a", { value: [{ v: -12, lb: "-12" }] });
    publishPanelAxisTicks("spectrum-a", { value: [{ v: -12, lb: "-12" }] });
    expect(heard).toBe(1);
    expect(panelAxisTicksVersion()).toBe(before + 1);
    expect(getPanelAxisTicks("spectrum-a")).toEqual({ value: [{ v: -12, lb: "-12" }] });
    expect(getPanelAxisTicks("other")).toBeNull();
    stop();
  });
});
