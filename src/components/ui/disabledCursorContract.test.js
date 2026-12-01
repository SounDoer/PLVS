import { parse } from "postcss";
import { expect, it } from "vitest";

function disabledCursorLocations(css, file) {
  const violations = [];
  parse(css, { from: file }).walkDecls(/^cursor$/i, (decl) => {
    if (!/^(not-allowed|no-drop)$/i.test(decl.value.trim())) return;
    for (let parent = decl.parent; parent && parent.type !== "root"; parent = parent.parent) {
      if (parent.type !== "rule") continue;
      const selector = parent.selector.replace(/:not\([^()]*\)/g, "");
      if (/:disabled\b|\[(?:disabled\s*\]|aria-disabled\s*=\s*["']?true\b)/i.test(selector)) {
        violations.push(file + ":" + decl.source.start.line);
        break;
      }
    }
  });
  return violations;
}

it("uses the default pointer for disabled controls across desktop stylesheets", () => {
  const sheets = import.meta.glob("/src/**/*.css", {
    query: "?raw",
    import: "default",
    eager: true,
  });
  const violations = Object.entries(sheets).flatMap(([file, css]) =>
    disabledCursorLocations(css, file)
  );
  expect(violations).toEqual([]);
});

it("distinguishes disabled controls from active drop targets", () => {
  const css = [
    ".drop:not(:disabled) { cursor: no-drop }",
    ".field:disabled { cursor: not-allowed }",
    '[aria-disabled="true"] { &:hover { cursor: no-drop } }',
  ].join("\n");
  expect(disabledCursorLocations(css, "probe.css")).toEqual(["probe.css:2", "probe.css:3"]);
});
