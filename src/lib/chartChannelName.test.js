import { describe, expect, it } from "vitest";
import { chartChannelName } from "./chartChannelName.js";

describe("chartChannelName", () => {
  it("shows a numbered channel as its number and leaves role names alone", () => {
    expect(chartChannelName("Ch 12")).toBe("12");
    expect(chartChannelName("Ch 1")).toBe("1");
    expect(chartChannelName("LFE")).toBe("LFE");
    expect(chartChannelName("Ltf")).toBe("Ltf");
    expect(chartChannelName("Ch 12 extra")).toBe("Ch 12 extra");
  });
});
