import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, sep } from "node:path";

import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
function sourceFiles(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    if (!/\.jsx?$/.test(entry) || entry.includes(".test.")) return [];
    return [
      { relative: path.slice(SRC.length).split(sep).join("/"), source: readFileSync(path, "utf8") },
    ];
  });
}
const files = sourceFiles(SRC);

/** Every shared control and row must track the active Interface Size. */

const TALL = /(?<![\w-])(?:h|size)-(?:7|8|9|10|11|12|\[(?:2[5-9]|[3-9]\d|\d{3,})px\])(?![\w-.])/g;

const ALLOWED = {
  "components/theme-editor/ThemePreview.jsx": ["h-9", "h-12"], // sample swatches and meters
};

function heightViolations() {
  const out = [];
  for (const { relative, source } of files) {
    const allowed = new Set(ALLOWED[relative] ?? []);
    for (const token of source.match(TALL) ?? []) {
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
    expect(heightViolations()).toEqual([]);
  });
});

/**
 * State feedback never animates: a hover, press, selection or validity change switches colour,
 * fill, border, opacity and shadow at once. Dedicated cues such as Locate own their keyframes
 * and reduced-motion fallback in index.css. See docs/design-system/foundations.md#motion.
 *
 * Before this rule the app carried about forty colour transitions at four different durations,
 * none of which a "reduce motion" system preference could switch off.
 */

const STATE_FEEDBACK_TRANSITION =
  /(?<![\w-])transition-(?:colors|all|shadow|\[[^\]\s]*(?:color|shadow|opacity)[^\]\s]*\])(?![\w-])/g;
const DURATION = /(?<![\w-])duration-(?:\[[^\]]+\]|\d+)(?![\w-])/g;
const OPACITY_TRANSITION = /(?<![\w-])transition-opacity(?![\w-])/g;

function motionViolations() {
  const out = [];
  for (const { relative, source } of files) {
    const found = [
      ...Array.from(source.matchAll(/className\s*=\s*["'\x60]([^"'\x60]*)["'\x60]/g)).flatMap(
        ([, classes]) => classes.split(/\s+/).filter((token) => token === "transition")
      ),
      ...(source.match(STATE_FEEDBACK_TRANSITION) ?? []),
      ...(source.match(DURATION) ?? []),
      ...(source.match(OPACITY_TRANSITION) ?? []),
    ];
    for (const token of found) out.push(`${relative}: ${token}`);
  }
  return out;
}

describe("motion contract", () => {
  it("animates no state feedback and sets no ad hoc duration", () => {
    expect(motionViolations()).toEqual([]);
  });

  it("lets pointer input pass through the Workbench Locate cue", () => {
    const lifecycle = readFileSync(
      new URL("../../hooks/AppLifecycleContext.jsx", import.meta.url),
      "utf8"
    );
    expect(lifecycle).toMatch(/workbench-locate\s+pointer-events-none\b/);
  });

  it("switches CSS motion off for a reduce-motion preference", () => {
    const css = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
    const rule = css.match(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}/)?.[0] ?? "";

    expect(rule).toMatch(/\*,\s*\*::before,\s*\*::after/);
    expect(rule).toContain("transition-duration: 0.01ms !important");
    expect(rule).toContain("animation-duration: 0.01ms !important");
  });
});

/**
 * Keep padding, margins and gaps on the 4px grid. See docs/design-system/foundations.md#spacing-and-shape.
 * Tailwind's half steps (`px-1.5` is 6px, `gap-0.5` is 2px) and one-pixel gaps
 * had accumulated to about a hundred and fifty uses in two dozen spellings.
 *
 * The Dock strip is exempt: its spacing is the responsive set in `dock/dockTokens.css`, which
 * steps with the strip's height rather than with this grid. The Dock editors are not exempt; they
 * are ordinary settings surfaces.
 */

const PROPERTY = "(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|gap-x|gap-y|space-x|space-y)";
const OFF_GRID = new RegExp(
  `(?<![\\w\\[\\]-])(?:[a-z-]+:)*-?${PROPERTY}-(?:\\d+\\.5|px|\\[-?[\\d.]+px\\])(?![\\w.-])`,
  "g"
);
const CLASS_STRING = /"[^"\n]*"|'[^'\n]*'|`[^`]*`/g;

function spacingViolations() {
  const out = [];
  for (const { relative, source } of files) {
    if (relative.startsWith("dock/") && !relative.startsWith("dock/editors/")) continue;
    for (const literal of source.match(CLASS_STRING) ?? []) {
      for (const token of literal.match(OFF_GRID) ?? []) out.push(`${relative}: ${token}`);
    }
  }
  return out;
}

describe("spacing class contract", () => {
  it("uses no padding, margin or gap between the 4px steps", () => {
    expect(spacingViolations()).toEqual([]);
  });
});

/**
 * Everything that floats above the workspace takes its z-index from `layers.js`. Numbers written
 * in place had drifted to 50, 60/61, 70/71, 90/91 and 100, each one chosen to beat whatever its
 * author had seen last. Values below 50 are a panel's own internal stacking and stay local.
 */

const LAYERS_FILE = "components/ui/layers.js";
const Z_INDEX = /\bz-(?:\[(\d+)\]|(\d+))(?![\w-])/g;

function floatingLayerLiterals() {
  const out = [];
  for (const { relative, source } of files) {
    if (relative === LAYERS_FILE) continue;

    for (const match of source.matchAll(Z_INDEX)) {
      if (Number(match[1] ?? match[2]) >= 50) out.push(`${relative}: ${match[0]}`);
    }
  }
  return out;
}

describe("layers contract", () => {
  it("writes floating-layer z-index values only in layers.js", () => {
    expect(floatingLayerLiterals()).toEqual([]);
  });
});

/**
 * Two rungs off `--radius` plus the pill — see docs/design-system/foundations.md#spacing-and-shape. The ladder is
 * unenforceable by eye: `rounded` and `rounded-sm` are two pixels apart, so a
 * wrong rung never looks wrong enough for anyone to notice, and the app had
 * drifted to eight distinct radii before this was written down.
 */
const ALLOWED_RADII = new Set(["rounded-xs", "rounded-md", "rounded-full"]);

/** Any `rounded*` utility, including the side-scoped and arbitrary-value forms. */
const RADIUS = /\brounded(?:-(?:t|b|l|r|tl|tr|bl|br))?(?:-[a-z0-9[\]()\-_.%]+)?\b/g;

const LOOKS_LIKE_CLASSES =
  /(?:flex|px-|py-|p-|text-|border|items-|gap-|size-|h-|w-|absolute|relative|inline)/;

function classStrings() {
  const out = [];
  for (const { relative, source } of files) {
    for (const literal of source.match(CLASS_STRING) ?? []) {
      // Skip prose, which uses the word "rounded" for rounding numbers.
      if (LOOKS_LIKE_CLASSES.test(literal) || /\brounded-/.test(literal))
        out.push([relative, literal]);
    }
  }
  return out;
}

describe("radius contract", () => {
  it("spends only the rungs the ladder defines", () => {
    const offenders = {};

    for (const [path, literal] of classStrings()) {
      for (const match of literal.matchAll(RADIUS)) {
        // A side-scoped rung carries its side: rounded-t-md is the md rung.
        const rung = match[0].replace(/^rounded-(?:t|b|l|r|tl|tr|bl|br)-/, "rounded-");
        if (ALLOWED_RADII.has(rung)) continue;
        offenders[match[0]] = [...new Set([...(offenders[match[0]] ?? []), path])];
      }
    }

    // `rounded` compiles to a literal that ignores --radius; `rounded-[8px]`
    // copies today's value of a token into the source. Both opt out of the
    // ladder without looking like they do.
    expect(offenders).toEqual({});
  });
});
