import { describe, expect, it } from "vitest";

import { canvasCssScale } from "./canvasCssScale.js";

function sizedCanvas({ width, height, clientWidth, clientHeight }) {
  return { width, height, clientWidth, clientHeight };
}

describe("canvasCssScale", () => {
  it("reads each axis from the canvas, so a capped axis keeps its own scale", () => {
    const canvas = sizedCanvas({ width: 300, height: 160, clientWidth: 300, clientHeight: 80 });
    expect(canvasCssScale(canvas)).toEqual({ x: 1, y: 2 });
  });

  it("falls back to 1 before the canvas has a CSS size", () => {
    const canvas = sizedCanvas({ width: 300, height: 150, clientWidth: 0, clientHeight: 0 });
    expect(canvasCssScale(canvas)).toEqual({ x: 1, y: 1 });
  });
});
