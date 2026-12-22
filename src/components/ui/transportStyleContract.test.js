import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("../SourceTransportCluster.jsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../../index.css", import.meta.url), "utf8");

// A utility must belong to the same style declaration as its peers. Their order is immaterial.
const declarations = Array.from(source.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`/g), (match) =>
  (match[1] ?? match[2] ?? match[3]).split(/\s+/)
);
function expectGroup(...tokens) {
  expect(declarations).toContainEqual(expect.arrayContaining(tokens));
}

describe("transport control design rules", () => {
  it("switches shell and inherited text colors without animation", () => {
    for (const tokens of declarations) {
      if (
        tokens.includes("transport-pill") ||
        tokens.includes("inline-flex") ||
        tokens.includes("border")
      ) {
        expect(tokens).not.toContainEqual(
          expect.stringMatching(/^transition(?:$|-all$|-colors$|-\[.*color)/)
        );
      }
    }
  });

  it("uses Font M throughout the transport pill", () => {
    expectGroup("transport-pill", "text-[length:var(--ui-font-m)]");
    expectGroup("font-semibold", "gap-1", "text-[length:var(--ui-font-m)]");
    expect(source).not.toMatch(/--ui-font-(?:mono|s)|text-\[11(?:\.5)?px\]|text-xs/);
  });

  it("uses semantic borders instead of hard-coded white tints", () => {
    expectGroup("border", "border-border");
    expect(source).not.toContain("border-white/");
  });

  it("keeps a solid primary accent for the ready action segment", () => {
    expectGroup("bg-primary", "text-primary-foreground");
    expect(source).not.toMatch(/bg-primary\/|text-white|--primary\)_12%,transparent/);
  });

  it("keeps ready chrome readable at minimum surface opacity", () => {
    expectGroup("border", "border-border", "bg-secondary");
    expect(source).not.toMatch(/--panel-opacity-control|--(?:secondary|border)\)_\d+%,transparent/);
  });

  it.each(["live", "snapshot"])("keeps %s chrome readable at minimum surface opacity", (name) => {
    const text = `text-[color:var(--ui-activity-${name})]`;
    expectGroup(
      text,
      `border-[color:var(--ui-${name}-border)]`,
      `bg-[color:var(--ui-${name}-surface)]`
    );
    expectGroup(
      text,
      `bg-[color:var(--ui-${name}-active)]`,
      `hover:bg-[color:var(--ui-${name}-hover)]`
    );
    expect(declarations).not.toContainEqual(expect.arrayContaining([text, "bg-background"]));
    for (const [suffix, strength] of [
      ["surface", 10],
      ["active", 24],
      ["hover", 36],
      ["border", 50],
    ]) {
      expect(css).toContain(
        `--ui-${name}-${suffix}: color-mix(in srgb, var(--ui-activity-${name}) ${strength}%, var(--secondary))`
      );
    }
  });

  it("uses compact header control sizing", () => {
    expectGroup("transport-pill", "h-[var(--ui-height-s)]");
    expectGroup("transport-clock-space", "px-1");
    expectGroup("transport-source", "font-semibold", "pl-3", "pr-2");
    expectGroup("transport-action", "ml-1", "h-full", "rounded-full", "px-2");
    expectGroup("items-center", "justify-center", "gap-1");
    for (const size of ["w-[104px]", "w-[224px]", "min-w-[86px]", "max-w-[340px]", "h-8", "px-3.5"])
      expect(declarations.flat()).not.toContain(size);
  });

  it("keeps source, status and action on one continuous pill", () => {
    expectGroup("relative", "inline-flex", "max-w-full", "items-center", "overflow-hidden");
    expectGroup("transport-pill", "rounded-full");
    expectGroup("transport-source", "rounded-full", "pl-3", "pr-2");
    expectGroup("transport-action-label");
    expectGroup("transport-source-label");
    for (const divider of [
      ["inline-flex", "gap-1.5"],
      ["w-px", "bg-current"],
      ["border-l", "border-current/20"],
      ["rounded-xs", "px-3"],
    ])
      expect(declarations).not.toContainEqual(expect.arrayContaining(divider));
  });

  it("sizes the source menu from content and trigger instead of a fixed width", () => {
    expectGroup("min-w-[var(--radix-popover-trigger-width)]", "w-auto", "p-1");
    expect(declarations.flat()).not.toContain("w-44");
    expect(declarations.flat()).not.toContain("w-72");
  });
});
