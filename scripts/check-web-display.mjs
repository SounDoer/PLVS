// Exercise the built guest without opening a listener or contacting a Workbench.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import process from "node:process";
import { chromium } from "playwright";
import { build } from "vite";
import { INTERFACE_SIZE_OPTIONS } from "../src/settings/defaults.js";
import { interfaceScale } from "../src/preferences/interfaceScale.js";
import { BUILTIN_THEMES_V2 } from "../src/theme/builtinThemesV2.js";
import { compileTheme } from "../src/theme/compileTheme.js";
import { displayLayout } from "../src/workspace/displayLayout.js";
import { projectConfig, projectView } from "../src/webDisplay/projectView.js";
import { historyPage } from "../src/webDisplay/visibleHistory.js";
import { encodePacket } from "../src/webDisplay/wire.js";

const sizes = [
  [320, 568],
  [390, 699],
  [844, 320],
  [1024, 768],
  [1440, 900],
];
const dark = BUILTIN_THEMES_V2["plvs-dark"];
const custom = {
  ...dark,
  id: "custom-test",
  name: "Studio",
  core: { ...dark.core, workspace: "#14192b", surface: "#283048" },
};
const tabs = ["program", "monitor"];
const state = displayLayout({
  tree: { type: "leaf", tabs, activeTab: tabs[0] },
  panelOrder: tabs,
  panelsById: Object.fromEntries(
    tabs.map((id) => [id, { id, moduleId: "stats", customTitle: id }])
  ),
});
const footer = {
  sourceLabel: "Studio Monitor · Multichannel Input",
  loudnessProfileName: "Broadcast Reference EBU R128",
  activePresetName: "Multichannel Studio Monitor Layout",
};
const summary = {
  fileName: "Field recording with a long name 1234567.wav",
  metadata: "Stereo · 48 kHz · 24 bit · 00:01:23",
  warnings: ["Test warning"],
  metrics: [
    { id: "integrated", label: "Integrated", value: "−21.0", unit: "LUFS" },
    { id: "range", label: "Loudness Range", value: "10.5", unit: "LU" },
  ],
};

// The publisher/receiver test covers field selection. Supply a complete baseline
// here so each layout is independent of incremental delivery and host timing.
function baseline(mode, theme, interfaceSize, generation, clock, autoHideControls = false) {
  const file = mode === "file";
  const data = {
    panelChromeData: {},
    metricsData: {},
    profile: { referenceLufs: -23, rules: [] },
    frameData: { channelCount: 2, peakLabelContext: {}, displayAudio: { integrated: -21 } },
    historyData: {
      sourceMode: file ? "file" : "live",
      running: !file,
      selectedOffset: mode === "snapshot" ? 0 : -1,
      histSourceList: [{ timestampMs: 100, m: -30, st: -33 }],
      historyMaxWindowSec: 600,
    },
  };
  const setup = projectConfig(state, data, {
    id: theme.id,
    custom: theme === custom ? theme : undefined,
    interfaceSize,
  });
  const { frame, history } = projectView(setup, data);
  frame.webTransport = {
    sourceLabel: file ? "File" : "Live",
    statusLabel: clock,
    chromeState: file ? "ready" : mode,
  };
  const labels = {
    autoHideControls,
    footer: file ? { ...footer, sourceLabel: "" } : footer,
    summary: file ? summary : null,
  };
  return Buffer.from(
    encodePacket({
      generation,
      config: setup.config,
      frame,
      sections: { webLabels: encodePacket(labels) },
      ...historyPage(history, new Map()).packet,
    })
  );
}

async function connectionScreen(page, title, retry) {
  await page.getByRole("heading", { name: title, exact: true }).waitFor();
  assert.equal(await page.getByRole("button").count(), retry ? 1 : 0, title);
  if (retry) await page.getByRole("button", { name: "Retry", exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    const problems = await page.locator("main").evaluate((main) => {
      const issues = [];
      if (main.scrollWidth > main.clientWidth) issues.push("horizontal overflow");
      if (!main.querySelector("img")?.naturalWidth) issues.push("missing brand");
      for (const el of main.querySelectorAll("img,h1,p,button")) {
        const r = el.getBoundingClientRect();
        if (
          !r.width ||
          !r.height ||
          r.left < 0 ||
          r.right > innerWidth ||
          r.top < 0 ||
          r.bottom > innerHeight
        )
          issues.push(el.tagName);
        if (
          el.matches("button") &&
          (!el.matches('[data-slot="button"]') ||
            !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)))
        )
          issues.push("Retry missing or covered");
      }
      return issues;
    });
    assert.deepEqual(problems, [], title + " " + width + "×" + height);
  }
}

// Runs in the guest. Check visible geometry and computed values, including
// intentional ellipses. An invisible copy used to fit metrics may be wider.
function inspectWorkspace({ mode, clock, scale, colors, labels }) {
  const problems = [];
  const check = (ok, reason) => {
    if (!ok) problems.push(reason);
  };
  const header = document.querySelector("header");
  const footer = document.querySelector("footer");
  const summary = document.querySelector('[aria-label="File Summary"]');
  const panel = document.querySelector("[data-leaf]");
  check(!!summary === (mode === "file"), "File Summary visibility");
  const color = (value) => {
    const sample = document.createElement("span");
    sample.style.color = value;
    document.body.append(sample);
    const result = getComputedStyle(sample).color;
    sample.remove();
    return result;
  };
  check(color("var(--background)") === color(colors.background), "workspace theme");
  check(
    getComputedStyle(document.body).backgroundColor === color("var(--ui-surface-workspace)"),
    "workspace surface"
  );
  check(
    getComputedStyle(header).backgroundColor === color("var(--ui-surface-panel)"),
    "Header surface"
  );
  check(
    getComputedStyle(footer).backgroundColor === getComputedStyle(header).backgroundColor,
    "Footer surface"
  );
  check(getComputedStyle(footer).fontSize === scale.fontS + "px", "Footer font");
  const status = Array.from(header.querySelectorAll("span")).find((el) => el.textContent === clock);
  check(
    status && status.clientWidth > 0 && status.scrollWidth <= status.clientWidth,
    "clipped clock"
  );
  check(getComputedStyle(status).fontSize === scale.fontM + "px", "clock font");
  if (mode !== "file")
    check(getComputedStyle(status).color === color(colors.activity), "transport accent");
  for (const [name, value] of Object.entries(labels)) {
    const label = Array.from(footer.children).find((el) => el.textContent === value);
    if (mode === "file" && name === "sourceLabel") check(!label, "Live source in File");
    else
      check(
        label?.clientWidth > 0 &&
          (label.scrollWidth <= label.clientWidth ||
            getComputedStyle(label).overflowX === "hidden"),
        name
      );
  }
  let bottom = 0;
  for (const el of [header, summary, panel, footer].filter(Boolean)) {
    const r = el.getBoundingClientRect();
    check(
      r.width > 0 &&
        r.height > 0 &&
        r.left >= 0 &&
        r.right <= innerWidth &&
        r.top >= bottom &&
        r.bottom <= innerHeight,
      el.tagName + " clipped or overlapping"
    );
    bottom = r.bottom;
  }
  check(!!panel, "missing panel");
  if (summary) {
    check(summary.textContent.includes("1234567.wav"), "missing file name");
    check(
      getComputedStyle(summary).backgroundColor === getComputedStyle(header).backgroundColor,
      "summary surface"
    );
    const visible = Array.from(summary.querySelectorAll("span")).find(
      (el) => el.textContent === "−21.0" && getComputedStyle(el).visibility === "visible"
    );
    if (visible) {
      const r = visible.getBoundingClientRect();
      const bounds = summary.getBoundingClientRect();
      check(
        r.left >= bounds.left &&
          r.right <= bounds.right &&
          r.width > 0 &&
          visible.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
        "clipped File result"
      );
    } else
      check(
        !!summary.querySelector('[aria-label*="−21.0 LUFS"]'),
        "missing File result or overflow label"
      );
  }
  check(
    footer.scrollWidth <= footer.clientWidth && header.scrollWidth <= header.clientWidth,
    "bar overflow"
  );
  // Truncated labels take keyboard focus to disclose their full text.
  const interactive =
    'button,input,select,textarea,a[href],[role="button"],[role="slider"],[role="combobox"],[role="switch"],[role="menuitem"],[contenteditable="true"]';
  for (const el of [header, footer, summary].filter(Boolean)) {
    for (const control of el.querySelectorAll(interactive)) {
      check(
        el === header && control.matches('button[aria-label="enter fullscreen"]'),
        "unexpected control " + control.outerHTML.slice(0, 100)
      );
    }
  }
  return problems;
}

async function run(page) {
  const built = await build({
    configFile: "vite.web-display.config.js",
    logLevel: "error",
    build: { write: false },
  });
  const assets = new Map(built.output.map((o) => [o.fileName, o.code ?? o.source]));
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const file = url.pathname.slice(1) || "web-display.html";
    if (url.hostname !== "fixture.invalid" || !assets.has(file)) return route.abort();
    const contentType = file.endsWith(".html")
      ? "text/html"
      : file.endsWith(".js")
        ? "text/javascript"
        : file.endsWith(".css")
          ? "text/css"
          : "font/woff2";
    return route.fulfill({ contentType, body: Buffer.from(assets.get(file)) });
  });
  let next = Promise.withResolvers();
  await page.routeWebSocket("**/*", (ws) => {
    ws.onMessage(() => errors.push("unexpected browser command"));
    next.resolve(ws);
  });
  async function connected() {
    let timer;
    try {
      return await Promise.race([
        next.promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Missing viewer connection")), 5000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  // Keep automatic reconnects from racing the manual Retry check on slow runners.
  const start = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 1000));
  await page.goto("http://fixture.invalid/");
  await connectionScreen(page, "Incomplete Link", false);
  await page.goto("http://fixture.invalid/#" + "a".repeat(32));
  await connectionScreen(page, "Connecting to PLVS…", false);
  let socket = await connected();
  async function retry(code, title) {
    next = Promise.withResolvers();
    await socket.close({ code });
    await connectionScreen(page, title, true);
    await page.getByRole("button", { name: "Retry" }).click();
    await page.getByRole("heading", { name: "Connecting to PLVS…" }).waitFor();
    socket = await connected();
  }
  await retry(1011, "Unable to Join");
  await retry(4005, "Viewer Limit Reached");
  const hello = () => socket.send(JSON.stringify({ type: "hello", session: "fixture" }));
  hello();
  let generation = 0;
  for (const theme of [...Object.values(BUILTIN_THEMES_V2), custom]) {
    const { css } = compileTheme(theme);
    for (const { id } of INTERFACE_SIZE_OPTIONS) {
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        for (const mode of ["live", "snapshot", "file"]) {
          const clock = new Date(++generation * 1000).toISOString().slice(11, 19);
          socket.send(baseline(mode, theme, id, generation, clock));
          await page.getByText(clock, { exact: true }).waitFor();
          const issues = await page.evaluate(inspectWorkspace, {
            mode,
            clock,
            scale: interfaceScale(id),
            labels: footer,
            colors: { background: css["--background"], activity: css["--ui-activity-" + mode] },
          });
          assert.deepEqual(issues, [], [mode, theme.id, id, width, height].join(" "));
        }
      }
    }
  }
  await page.getByRole("tab").last().click();
  assert.equal(await page.getByRole("tab").last().getAttribute("aria-selected"), "true");
  await page.getByLabel("enlarge panel").click();
  await page.getByLabel("restore layout").click();
  socket.send(baseline("file", dark, "default", generation + 1, "00:10:00", true));
  await page.locator("header").waitFor({ state: "hidden" });
  await page.getByLabel("File Summary").waitFor();
  await page.mouse.move(50, 2);
  await page.getByText("00:10:00", { exact: true }).waitFor();
  await page.locator("footer").waitFor();
  await page.clock.fastForward(3100);
  await page.locator("footer").waitFor({ state: "hidden" });
  await page.getByLabel("File Summary").waitFor();
  await retry(1011, "Connection Lost");
  hello();
  await socket.close({ code: 4004 });
  await connectionScreen(page, "Sharing Ended", false);
  assert.deepEqual(errors, []);
  console.log(
    "Web Display passed:",
    6 * sizes.length,
    "connection layouts,",
    generation,
    "workspace layouts"
  );
}

const browser = await chromium.launch(
  process.argv.includes("--chrome") ? { channel: "chrome" } : {}
);
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await run(page);
} finally {
  await browser.close();
}
