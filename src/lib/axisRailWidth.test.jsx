/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AXIS_RAIL_CONTENT_VAR,
  reportAxisRailWidth,
  resetAxisRailWidths,
  withdrawAxisRailWidth,
} from "./axisRailWidth.js";
import { AxisRail } from "../components/panels/AxisRail.jsx";
import { ChannelLabelProbes, chartChannelName } from "../components/panels/ChannelLabel.jsx";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const railWidth = () => document.documentElement.style.getPropertyValue(AXIS_RAIL_CONTENT_VAR);

describe("axis rail width", () => {
  beforeEach(() => resetAxisRailWidths());

  it("takes the widest report, rounded up to a whole pixel", () => {
    reportAxisRailWidth("a", 12.2);
    reportAxisRailWidth("b", 21.4);
    expect(railWidth()).toBe("22px");
    reportAxisRailWidth("b", 8);
    expect(railWidth()).toBe("13px");
  });

  it("ignores sub-pixel noise just above a whole pixel", () => {
    reportAxisRailWidth("a", 20.005);
    expect(railWidth()).toBe("20px");
  });

  it("falls back to the preference width when the last rail withdraws", () => {
    reportAxisRailWidth("a", 30);
    reportAxisRailWidth("b", 10);
    withdrawAxisRailWidth("a");
    expect(railWidth()).toBe("10px");
    withdrawAxisRailWidth("b");
    expect(railWidth()).toBe("");
  });
});

describe("rails that size the shared column", () => {
  /** @type {HTMLDivElement} */
  let host;
  /** @type {import("react-dom/client").Root} */
  let root;

  beforeEach(() => {
    resetAxisRailWidths();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    // jsdom lays nothing out: give each label a width from its text.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      const text = this.getAttribute("data-channel-label-full") ?? this.textContent ?? "";
      return /** @type {DOMRect} */ ({ width: text.length * 7, height: 10, top: 0, left: 0 });
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("reports the widest channel name as charts show it, and gives it back on unmount", () => {
    act(() => root.render(<ChannelLabelProbes names={["L", "R", "LFE", "Ch 12"]} sizesRail />));
    expect(railWidth()).toBe("28px");
    act(() => root.render(<ChannelLabelProbes names={["L", "R"]} sizesRail />));
    expect(railWidth()).toBe("7px");
    act(() => root.render(<ChannelLabelProbes names={["L", "R", "LFE"]} />));
    expect(railWidth()).toBe("");
  });

  it("shows numbered channels without the space", () => {
    expect(chartChannelName("Ch 12")).toBe("Ch12");
    expect(chartChannelName("LFE")).toBe("LFE");
    expect(chartChannelName("Ch 1x")).toBe("Ch 1x");
  });

  it("keeps value axes out of it", () => {
    const ticks = [
      { key: 0, label: "0", frac: 0 },
      { key: -120, label: "-120", frac: 1 },
    ];
    act(() => root.render(<AxisRail axis="y" ticks={ticks} />));
    expect(railWidth()).toBe("");
  });
});
