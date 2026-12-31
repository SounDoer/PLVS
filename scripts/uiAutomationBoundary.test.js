import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EVENT_FIXTURES, validateWalkthroughManifest } from "./ui-visual-walkthrough-lib.mjs";
import { DEVELOPMENT_EVENT_FIXTURE_NAMES } from "../src/agentControl/developmentFixtureProtocol.js";

const scripts = dirname(fileURLToPath(import.meta.url));

describe("real PLVS visual automation boundary", () => {
  it("keeps browser automation out of product walkthroughs", async () => {
    const fixtureScripts = new Set([
      // A built guest with an intercepted page and synthetic WebSocket peer.
      "check-web-display.mjs",
      "desktop-perf-rig.mjs",
      "generate-sharesets-previews.mjs",
      "measure-surface-arm.mjs",
      "spectrogram-shimmer-probe.mjs",
      "waveform-shimmer-probe.mjs",
      "webview-cpu-profile.mjs",
      "webview-dom-count.mjs",
      "webview-draw-count.mjs",
      "webview-observability.mjs",
    ]);
    const files = (await readdir(scripts)).filter(
      (name) => name.endsWith(".mjs") && !fixtureScripts.has(name)
    );
    for (const name of files) {
      const source = await readFile(join(scripts, name), "utf8");
      expect(source, name).not.toMatch(
        /from ["']playwright["']|remote-debugging-port|\.connectOverCDP\(/
      );
    }
  });

  it("keeps walkthrough recovery semantic and non-forcing", async () => {
    const sources = await Promise.all(
      ["ui-visual-walkthrough.mjs", join("ui-walkthrough", "recovery.mjs")].map((name) =>
        readFile(join(scripts, name), "utf8")
      )
    );
    expect(sources.join("\n")).not.toMatch(
      /--force|querySelector|click\(|dispatchEvent|document\.|window\.__/
    );
  });

  it("keeps the ordinary product-surface example on the semantic walkthrough contract", async () => {
    const manifest = JSON.parse(
      await readFile(join(scripts, "ui-walkthrough", "product-surfaces.example.json"), "utf8")
    );
    expect(validateWalkthroughManifest(manifest)).toEqual([]);
    expect(manifest.scenarios.map(({ ui }) => ui.kind)).toEqual([
      "workspace",
      "settings",
      "panelSettings",
      "toolbarMenu",
      "toolbarMenu",
      "toolbarMenu",
      "toolbarMenu",
      "themeEditor",
      "loudnessProfileEditor",
      "feedback",
    ]);
  });

  it("keeps development-only exceptional surfaces on closed event fixtures", async () => {
    const manifest = JSON.parse(
      await readFile(join(scripts, "ui-walkthrough", "development-fixtures.example.json"), "utf8")
    );
    expect(validateWalkthroughManifest(manifest)).toEqual([]);
    const fixtureScenarios = manifest.scenarios.filter(({ ui }) => ui.kind === "eventFixture");
    expect([...new Set(fixtureScenarios.map(({ ui }) => ui.name))].sort()).toEqual(
      [...DEVELOPMENT_EVENT_FIXTURE_NAMES].sort()
    );
    for (const { ui } of fixtureScenarios) {
      expect(ui.action, ui.name).toBe(EVENT_FIXTURES[ui.name].action);
    }
    expect(manifest.scenarios.map(({ id }) => id)).toContain("file-analysis");
    expect(manifest.scenarios.map(({ ui }) => ui.kind)).toContain("themeEditor");
  });

  it.each(["dock-status", "dock-bottom-status"])(
    "keeps %s on the semantic status fixture contract",
    async (name) => {
      const manifest = JSON.parse(
        await readFile(join(scripts, "ui-walkthrough", `${name}.example.json`), "utf8")
      );
      expect(validateWalkthroughManifest(manifest)).toEqual([]);
      const fixtures = manifest.scenarios.filter(({ ui }) => ui.kind === "eventFixture");
      for (const { ui } of fixtures) {
        expect(ui.name).toMatch(/^status\./);
        expect(ui.action).toBe("reset");
      }
      expect(fixtures.find(({ ui }) => ui.name === "status.details").screenshot.target).toBe(
        "dock-editor"
      );
      expect(fixtures.find(({ ui }) => ui.name === "status.capture-failed").screenshot.target).toBe(
        "dock-header"
      );
    }
  );
});
