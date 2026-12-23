/** @vitest-environment jsdom */
import { hoverForTip } from "@/testing/dwell.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  FrameDataProvider,
  MetricsDataProvider,
  PanelInstanceProvider,
} from "../../workspace/AudioDataContext.jsx";
import * as hoverTip from "../HoverTip.jsx";
import { buildStatsMetrics } from "../../lib/statsCatalog.js";
import { StatsPanel } from "./StatsPanel.jsx";
import { settingsStore } from "../../persistence/index.js";
import { profileSelectionId } from "../../lib/loudnessProfileCatalog.js";
import { LoudnessProfileProvider } from "../../hooks/LoudnessProfileContext.jsx";
import { getStatsViewport } from "../../lib/statsViewport.js";

const TEST_PROFILE = {
  id: "test-profile",
  name: "Test profile",
  referenceLufs: -23,
  rules: [
    { metricId: "integrated", op: ">", value: -22.5, severity: "fail" },
    { metricId: "integrated", op: "<", value: -23.5, severity: "fail" },
    { metricId: "truePeak", op: ">", value: -1, severity: "fail" },
  ],
};

const statsMetrics = [
  {
    id: "momentary",
    label: "Momentary",
    shortLabel: "M",
    value: "-20.0",
    unit: "LUFS",
    hint: "Loudness over a 400ms window",
  },
  {
    id: "shortTerm",
    label: "Short-term",
    shortLabel: "ST",
    value: "-18.0",
    unit: "LUFS",
    hint: "Loudness over a 3s window",
  },
  {
    id: "integrated",
    label: "Integrated",
    shortLabel: "I",
    value: "-19.0",
    unit: "LUFS",
    hint: "Loudness over the whole program, gated below −70 LUFS",
  },
  {
    id: "lra",
    label: "Loudness Range",
    shortLabel: "LRA",
    value: "3.0",
    unit: "LU",
    hint: "LRA, loudness range over the whole program",
  },
  {
    id: "psr",
    label: "Short-term Dynamics",
    shortLabel: "PSR",
    value: "7.0",
    unit: "dB",
    hint: "PSR, Peak to Short-term loudness Ratio",
  },
  {
    id: "plr",
    label: "Integrated Dynamics",
    shortLabel: "PLR",
    value: "8.0",
    unit: "dB",
    hint: "PLR, Peak to Loudness Ratio",
  },
];

function renderPanel(visibleIds) {
  return renderStatsPanel({
    shared: { statsMetrics, dialogueActiveNow: true },
    panelControls: { statsVisibleIds: visibleIds },
  });
}

/** @param {{ shared: any, panelControls: Partial<import("@/workspace/types.js").PanelControls>, displayAudio?: any, panelId?: string }} options */
function statsPanelTree({ shared, panelControls, displayAudio, panelId }) {
  return (
    <LoudnessProfileProvider>
      <FrameDataProvider value={{ displayAudio }}>
        <MetricsDataProvider
          value={{
            ...shared,
          }}
        >
          <PanelInstanceProvider value={{ panelControls, panelId }}>
            <StatsPanel />
          </PanelInstanceProvider>
        </MetricsDataProvider>
      </FrameDataProvider>
    </LoudnessProfileProvider>
  );
}

function renderStatsPanel(options) {
  return render(statsPanelTree(options));
}

it("publishes the visible rows on scroll and releases the viewport when Stats closes", () => {
  let scrollTop = 0;
  let publishFrame;
  const ids = ["momentary", "shortTerm", "integrated"];
  const isList = (node) => node.hasAttribute("data-stats-viewport");
  const rect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function () {
    return isList(this) ? 40 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function () {
    return isList(this) ? 60 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockImplementation(function () {
    return isList(this) ? scrollTop : 0;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
    if (isList(this)) return new DOMRect(0, 0, 100, 40);
    if (this.matches("[data-stats-label], [data-stat-value]")) {
      const index = ids.indexOf(this.closest("[data-stats-row]")?.getAttribute("data-stats-row"));
      if (index >= 0) return new DOMRect(0, index * 20 - scrollTop + 2, 100, 16);
    }
    return rect.call(this);
  });
  vi.stubGlobal("requestAnimationFrame", (callback) => {
    publishFrame = callback;
    return 1;
  });
  const panelId = "stats-viewport-test";
  try {
    const { container, unmount } = renderStatsPanel({
      shared: { statsMetrics },
      panelControls: { statsVisibleIds: ids, statsOrder: ids },
      panelId,
    });
    expect(container.querySelector("[data-stats-viewport]").getAttribute("data-ui-target")).toBe(
      `scroll:stats:${panelId}`
    );
    expect(container.querySelector("[data-stats-row]").getAttribute("data-ui-target")).toBe(
      `stat:${panelId}:${ids[0]}`
    );
    expect(getStatsViewport(panelId)).toMatchObject({ ids, first: 0, count: 2, progress: 0 });
    scrollTop = 20;
    fireEvent.scroll(container.querySelector("[data-stats-viewport]"));
    act(() => publishFrame());
    expect(getStatsViewport(panelId)).toMatchObject({ first: 1, count: 2, progress: 1000 });
    unmount();
    expect(getStatsViewport(panelId)).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

function valueStatusFor(label) {
  const row = /** @type {HTMLElement} */ (screen.getByText(label).closest("div"));
  return /** @type {HTMLElement} */ (row.querySelector("[data-stat-value]")).dataset.loudnessStatus;
}

function labelWatchedFor(label) {
  return screen.getByText(label).parentElement.dataset.loudnessWatched;
}

/** @param {{ selection?: any, displayAudio: any, visibleIds: any[] }} options */
function renderWithProfile({ selection, displayAudio, visibleIds }) {
  if (selection) {
    settingsStore.patch({
      loudnessProfiles: { active: selection, profiles: [TEST_PROFILE] },
    });
  }
  return renderStatsPanel({
    shared: { statsMetrics, dialogueActiveNow: true },
    panelControls: { statsVisibleIds: visibleIds },
    displayAudio,
  });
}

afterEach(() => settingsStore.reset());

describe("StatsPanel", () => {
  it("renders only visible stats", () => {
    renderPanel(["integrated", "psr"]);

    expect(screen.getByText("Integrated")).toBeTruthy();
    expect(screen.getByText("Short-term Dynamics")).toBeTruthy();
    expect(screen.queryByText("Momentary")).toBeNull();
    expect(screen.queryByText("Short-term")).toBeNull();
  });

  it("exposes the hover hint for a visible metric", () => {
    renderPanel(["integrated"]);

    hoverForTip(screen.getByText("Integrated"));

    expect(screen.getByText("Loudness over the whole program, gated below −70 LUFS")).toBeTruthy();
  });

  it("renders an empty state when no stats are selected", () => {
    renderPanel([]);

    expect(screen.queryByText("Momentary")).toBeNull();
  });

  it("renders an empty state when visible stats are null", () => {
    renderPanel(null);

    expect(screen.getByText("No stats selected")).toBeTruthy();
    expect(screen.queryByText("Momentary")).toBeNull();
  });

  it("does not render metric rows as buttons", () => {
    renderPanel(["momentary"]);

    expect(screen.queryByRole("button", { name: /Momentary/ })).toBeNull();
    expect(screen.getByText("Momentary")).toBeTruthy();
  });

  it("keeps all names short while units are hidden and restores per-row fitting when widened", () => {
    let width = 170;
    let unitWidth = 40;
    let frame;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(170);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      if (this.hasAttribute("data-stats-row")) return new DOMRect(0, 0, width, 24);
      if (this.hasAttribute("data-stats-label-box")) return new DOMRect(4, 0, 0, 24);
      if (this.hasAttribute("data-stat-value")) return new DOMRect(0, 0, 60, 24);
      if (this.hasAttribute("data-stats-unit-text")) return new DOMRect(0, 0, unitWidth, 24);
      if (this.hasAttribute("data-stats-full"))
        return new DOMRect(0, 0, this.textContent === "Integrated" ? 50 : 65, 24);
      if (this.hasAttribute("data-stats-short")) return new DOMRect(0, 0, 22, 24);
      return new DOMRect();
    });
    vi.stubGlobal("requestAnimationFrame", (callback) => {
      frame = callback;
      return 1;
    });
    try {
      const { container } = renderStatsPanel({
        shared: { statsMetrics },
        panelControls: { statsVisibleIds: ["momentary", "integrated"] },
        panelId: "fit",
      });
      const list = container.querySelector("[data-stats-viewport]");
      expect(list.getAttribute("data-stats-mode")).toBe("full");
      const check = (nextWidth, expected) => {
        width = nextWidth;
        fireEvent.scroll(list);
        act(() => frame());
        expect(list.getAttribute("data-stats-mode")).toBe(expected);
      };
      const labels = () =>
        [...list.querySelectorAll("[data-stats-label]")].map((node) => node.textContent);
      check(155, "short");
      expect(labels()).toEqual(["M", "Integrated"]);
      check(150, "short");
      expect(labels()).toEqual(["M", "I"]);
      check(126, "short");
      expect(labels()).toEqual(["M", "I"]);
      check(125, "no-unit");
      expect(labels()).toEqual(["M", "I"]);
      check(115, "no-unit");
      expect(labels()).toEqual(["M", "I"]);
      check(155, "short");
      expect(labels()).toEqual(["M", "Integrated"]);
      unitWidth = 0;
      check(115, "short");
      expect(labels()).toEqual(["M", "Integrated"]);
      unitWidth = 40;
      check(70, "too-small");
      expect(screen.getByRole("status").textContent).toBe("Panel Too Small");
      expect(list.getAttribute("aria-hidden")).toBe("true");
      check(170, "full");
      expect(list.getAttribute("aria-hidden")).toBe("false");
      expect(screen.getByText("-20.0").style.width).toBe("5.5ch");
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("shows an active speaking-now dot when dialogueCoverage is visible and dialogueActiveNow is true", () => {
    renderStatsPanel({
      shared: {
        statsMetrics: [
          { id: "dialogueCoverage", label: "Dialogue Coverage", value: "62", unit: "%" },
        ],
        dialogueActiveNow: true,
      },
      panelControls: { statsVisibleIds: ["dialogueCoverage"] },
    });

    const dot = screen.getByTestId("dialogue-active-dot");
    expect(dot.getAttribute("data-active")).toBe("true");
    expect(
      dot.parentElement.previousElementSibling.querySelector("[data-stats-label]").textContent
    ).toBe("Dialogue Coverage");
  });

  it("renders visible metrics in statsOrder, ignoring hidden ids", () => {
    renderStatsPanel({
      shared: { statsMetrics },
      panelControls: {
        statsVisibleIds: ["momentary", "integrated", "psr"],
        statsOrder: ["psr", "lra", "integrated", "momentary", "shortTerm"],
      },
    });

    const labels = screen
      .getAllByText(/Momentary|Integrated|Short-term Dynamics/)
      .map((el) => el.textContent);
    expect(labels).toEqual(["Short-term Dynamics", "Integrated", "Momentary"]);
  });

  it("leaves layout warnings to the shared status area", () => {
    renderStatsPanel({
      shared: { statsMetrics, dialogueActiveNow: false },
      panelControls: { statsVisibleIds: ["integrated"] },
      displayAudio: { integrated: -20, loudnessLayoutKnown: false },
    });
    expect(screen.queryByTestId("loudness-layout-marker")).toBeNull();
  });

  it("does not mark stats while the layout is known", () => {
    renderStatsPanel({
      shared: { statsMetrics, dialogueActiveNow: false },
      panelControls: { statsVisibleIds: ["integrated"] },
      displayAudio: { integrated: -20, loudnessLayoutKnown: true },
    });
    expect(screen.queryByTestId("loudness-layout-marker")).toBeNull();
  });

  it("does not mark stats when only non-loudness stats are visible", () => {
    const metricsWithCorrelation = [
      ...statsMetrics,
      {
        id: "correlation",
        label: "Correlation",
        shortLabel: "Corr",
        value: "0.50",
        unit: "",
        hint: "Correlation",
      },
    ];
    renderStatsPanel({
      shared: { statsMetrics: metricsWithCorrelation, dialogueActiveNow: false },
      panelControls: { statsVisibleIds: ["correlation"] },
      displayAudio: { correlation: 0.5, loudnessLayoutKnown: false },
    });
    expect(screen.queryByTestId("loudness-layout-marker")).toBeNull();
  });
});

describe("StatsPanel profile status colours", () => {
  const inRange = {
    integrated: -23,
    shortTerm: -18,
    stMax: -20,
    tpMax: -6,
    momentary: -20,
    lra: 3,
  };

  it("skips unchanged rows but updates a warning across a rounded threshold", () => {
    settingsStore.patch({
      loudnessProfiles: { active: profileSelectionId(TEST_PROFILE.id), profiles: [TEST_PROFILE] },
    });
    const rows = vi.spyOn(hoverTip, "HoverTip");
    const frame = (integrated, momentary) => {
      const displayAudio = { ...inRange, integrated, momentary };
      return statsPanelTree({
        shared: { statsMetrics: buildStatsMetrics(displayAudio) },
        panelControls: { statsVisibleIds: ["integrated", "momentary"] },
        displayAudio,
      });
    };
    try {
      const { rerender } = render(frame(-22.51, -20));
      expect(valueStatusFor("Integrated")).toBe("ok");
      rows.mockClear();
      rerender(frame(-22.52, -20.01));
      expect(rows).not.toHaveBeenCalled();
      rerender(frame(-22.52, -21));
      expect(rows).toHaveBeenCalledTimes(1);
      expect(screen.getByText("-21.0")).toBeTruthy();
      rows.mockClear();
      rerender(frame(-22.49, -21));
      expect(rows).not.toHaveBeenCalled();
      expect(screen.getByText("-22.5")).toBeTruthy();
      expect(valueStatusFor("Integrated")).toBe("ok");
      rerender(frame(-22.4, -21));
      expect(rows).toHaveBeenCalledTimes(1);
      expect(screen.getByText("-22.4")).toBeTruthy();
      expect(valueStatusFor("Integrated")).toBe("fail");
    } finally {
      rows.mockRestore();
    }
  });

  it("judges the visible approximate number and waits when Live has no reliable number", () => {
    settingsStore.patch({
      loudnessProfiles: { active: profileSelectionId(TEST_PROFILE.id), profiles: [TEST_PROFILE] },
    });
    const frame = (integrated, precisionLimited) => {
      const displayAudio = { ...inRange, integrated, precisionLimited };
      return statsPanelTree({
        shared: { statsMetrics: buildStatsMetrics(displayAudio) },
        panelControls: { statsVisibleIds: ["integrated"] },
        displayAudio,
      });
    };
    const { rerender } = render(frame(-22.49, 1));
    expect(screen.getByText("≈-22.5")).toBeTruthy();
    expect(valueStatusFor("Integrated")).toBe("ok");
    rerender(frame(-22.4, 1));
    expect(valueStatusFor("Integrated")).toBe("fail");
    rerender(frame(-Infinity, 1));
    expect(screen.getByText("≈ —")).toBeTruthy();
    expect(valueStatusFor("Integrated")).toBe("pending");
    rerender(frame(-23, 0));
    expect(screen.getByText("-23.0")).toBeTruthy();
    expect(valueStatusFor("Integrated")).toBe("ok");
  });

  it("colours nothing while the profile is Off", () => {
    settingsStore.patch({ loudnessProfiles: { active: "off", profiles: [TEST_PROFILE] } });
    renderWithProfile({ displayAudio: inRange, visibleIds: ["integrated"] });

    expect(valueStatusFor("Integrated")).toBe("off");
    expect(labelWatchedFor("Integrated")).toBe("false");
  });

  it("keeps a watched, in-range value white but brightens its label", () => {
    renderWithProfile({
      selection: profileSelectionId(TEST_PROFILE.id),
      displayAudio: inRange,
      visibleIds: ["integrated"],
    });

    expect(valueStatusFor("Integrated")).toBe("ok");
    expect(labelWatchedFor("Integrated")).toBe("true");
  });

  it("fails a value outside the profile's band", () => {
    renderWithProfile({
      selection: profileSelectionId(TEST_PROFILE.id),
      displayAudio: { ...inRange, integrated: -18 },
      visibleIds: ["integrated"],
    });

    expect(valueStatusFor("Integrated")).toBe("fail");
    expect(labelWatchedFor("Integrated")).toBe("true");
  });

  it("warns while Integrated is not yet ready", () => {
    renderWithProfile({
      selection: profileSelectionId(TEST_PROFILE.id),
      displayAudio: { ...inRange, integrated: -Infinity },
      visibleIds: ["integrated"],
    });

    expect(valueStatusFor("Integrated")).toBe("pending");
  });

  it("leaves an unwatched metric's value white and its label muted", () => {
    // The test profile carries no LRA rule, so it does not watch it.
    renderWithProfile({
      selection: profileSelectionId(TEST_PROFILE.id),
      displayAudio: { ...inRange, lra: 40 },
      visibleIds: ["integrated", "lra"],
    });

    expect(valueStatusFor("Loudness Range")).toBe("off");
    expect(labelWatchedFor("Loudness Range")).toBe("false");
  });

  it("mutes the label of a metric the active profile never names", () => {
    // The test profile has no rule for Momentary, so it is not in the profile document.
    renderWithProfile({
      selection: profileSelectionId(TEST_PROFILE.id),
      displayAudio: inRange,
      visibleIds: ["integrated", "momentary"],
    });

    expect(valueStatusFor("Momentary")).toBe("off");
    expect(labelWatchedFor("Momentary")).toBe("false");
  });
});
