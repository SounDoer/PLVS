/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { ChannelLabel, ChannelLabelProbes, chartChannelName } from "./ChannelLabel.jsx";

describe("chartChannelName", () => {
  it("shows a numbered channel as its number and leaves role names alone", () => {
    expect(chartChannelName("Ch 12")).toBe("12");
    expect(chartChannelName("Ch 1")).toBe("1");
    expect(chartChannelName("LFE")).toBe("LFE");
    expect(chartChannelName("Ltf")).toBe("Ltf");
    expect(chartChannelName("Ch 12 extra")).toBe("Ch 12 extra");
  });
});

describe("ChannelLabel", () => {
  it("renders the chart name", () => {
    const { container } = render(<ChannelLabel text="Ch 64" rail />);
    expect(container.firstElementChild.firstElementChild.textContent).toBe("64");
  });

  it("measures the chart name in its probes", () => {
    const { container } = render(<ChannelLabelProbes names={["Ch 12", "LFE"]} />);
    const names = [...container.querySelectorAll("[data-channel-label-full]")].map((probe) =>
      probe.getAttribute("data-channel-label-full")
    );
    expect(names).toEqual(["12", "LFE"]);
  });
});
