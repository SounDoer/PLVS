/** @vitest-environment jsdom */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MODULE_CATALOG } from "../../workspace/moduleCatalog.js";
import { MODULE_REGISTRY } from "../../workspace/registry.jsx";
import { PANEL_ICONS } from "./panelIcons.jsx";

describe("custom panel iconography", () => {
  it("provides a dedicated icon for every catalog module in exact catalog order", () => {
    expect(Object.keys(PANEL_ICONS)).toEqual(Object.keys(MODULE_CATALOG));
    for (const [id, Icon] of Object.entries(PANEL_ICONS)) {
      expect(MODULE_REGISTRY[id].Icon).toBe(Icon);
    }
  });

  it("renders every panel icon on Lucide's 24x24 round stroke-2 single-tone contract", () => {
    for (const [id, Icon] of Object.entries(PANEL_ICONS)) {
      const { container } = render(<Icon data-caller-prop="panel-header" />);
      const svg = container.querySelector("svg");

      expect(svg, `${id} should render an <svg>`).not.toBeNull();
      expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(svg?.getAttribute("fill")).toBe("none");
      expect(svg?.getAttribute("stroke")).toBe("currentColor");
      expect(svg?.getAttribute("stroke-width")).toBe("2");
      expect(svg?.getAttribute("stroke-linecap")).toBe("round");
      expect(svg?.getAttribute("stroke-linejoin")).toBe("round");
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      expect(svg?.getAttribute("data-panel-icon")).toBe(id);
      expect(svg?.getAttribute("data-caller-prop")).toBe("panel-header");
      expect(svg?.getAttribute("width")).toBeNull();
      expect(svg?.getAttribute("height")).toBeNull();

      for (const child of svg?.querySelectorAll("*") ?? []) {
        expect(child.getAttribute("stroke-opacity"), `${id} must remain single-tone`).toBeNull();
        expect(child.getAttribute("opacity"), `${id} must remain single-tone`).toBeNull();
      }
    }
  });
});
