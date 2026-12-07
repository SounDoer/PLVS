/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { ChannelLabel, ChannelLabelProbes } from "./ChannelLabel.jsx";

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
