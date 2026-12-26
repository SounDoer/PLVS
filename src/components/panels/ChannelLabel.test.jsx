/** @vitest-environment jsdom */
import { hoverForTip } from "@/testing/dwell.js";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ChannelLabel, ChannelLabelProbes } from "./ChannelLabel.jsx";

describe("ChannelLabel", () => {
  it("renders the chart name", () => {
    const { container } = render(<ChannelLabel text="Ch 64" rail />);
    expect(container.firstElementChild.textContent).toBe("64");
    hoverForTip(container.firstElementChild);
    expect(screen.getByRole("tooltip").textContent).toBe("Ch 64");
  });

  it("only opens a tip when a rail name exceeds the space available to its text", () => {
    const { container } = render(<ChannelLabel text="LFE" rail />);
    const label = container.firstElementChild;
    const clip = label.firstElementChild;
    const text = clip.firstElementChild;
    vi.spyOn(clip, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 26, 12));
    const textRect = vi.spyOn(text, "getBoundingClientRect");
    textRect.mockReturnValue(new DOMRect(0, 0, 22, 12));
    hoverForTip(label);
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.pointerLeave(label);
    textRect.mockReturnValue(new DOMRect(0, 0, 26.25, 12));
    hoverForTip(label);
    expect(screen.getByRole("tooltip").textContent).toBe("LFE");
  });

  it("measures the chart name in its probes", () => {
    const { container } = render(<ChannelLabelProbes names={["Ch 12", "LFE"]} />);
    const names = [...container.querySelectorAll("[data-channel-label-full]")].map((probe) =>
      probe.getAttribute("data-channel-label-full")
    );
    expect(names).toEqual(["12", "LFE"]);
  });
});
