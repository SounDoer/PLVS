import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, sep } from "node:path";

import { describe, expect, it } from "vitest";

/** Every shared control and row must track the active Interface Size. */
const SRC = fileURLToPath(new URL("../..", import.meta.url));
const TALL = /(?<![\w-])(?:h|size)-(?:7|8|9|10|11|12)(?![\w-.])/g;

const ALLOWED = {
  "components/theme-editor/ThemePreview.jsx": ["h-9", "h-12"], // sample swatches and meters
};

function offenders(dir = SRC, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      offenders(path, out);
      continue;
    }
    if (!/\.jsx?$/.test(entry) || entry.includes(".test.")) continue;
    const relative = path.slice(SRC.length).split(sep).join("/");
    const allowed = new Set(ALLOWED[relative] ?? []);
    for (const token of readFileSync(path, "utf8").match(TALL) ?? []) {
      if (!allowed.has(token)) out.push(`${relative}: ${token}`);
    }
  }
  return out;
}

describe("control height contract", () => {
  it("sizes the shared controls from the control height token", () => {
    for (const file of ["./button.jsx", "./select.jsx"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source).toContain("h-[var(--ui-height-s)]");
      expect(source).not.toMatch(/(?<![\w-])h-6(?![\w-])/);
    }
  });

  it("sizes list rows and dropdown options from the same ladder", () => {
    const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

    expect(read("./row.jsx")).toContain("min-h-[var(--ui-height-m)]");
    expect(read("../ManagementRow.jsx")).toContain("min-h-[var(--ui-height-m)]");
    expect(read("./select.jsx")).toContain("min-h-[var(--ui-height-m)]");

    expect(read("./icon-action.jsx")).toContain("ICON_ACTION_CLASS");
    expect(read("./controlStyles.js")).toContain("size-[var(--ui-height-s)]");
  });

  it("sets no fixed height above 24px", () => {
    expect(offenders()).toEqual([]);
  });
});
