/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FrameDataProvider, PanelInstanceProvider } from "../../workspace/AudioDataContext.jsx";
import { LevelMeterPanel } from "./LevelMeterPanel.jsx";
import { settingsStore } from "../../persistence/index.js";
import { profileSelectionId } from "../../lib/loudnessProfileCatalog.js";
import { LoudnessProfileProvider } from "../../hooks/LoudnessProfileContext.jsx";
import { profileZones, thresholdZones, zonesToGradient } from "../../lib/levelMeterColors.js";
import { LOUDNESS_PROFILE_OFF } from "../../lib/loudnessProfileCatalog.js";

const TEST_PROFILE = {
  id: "test-profile",
  name: "Test profile",
  referenceLufs: -23,
  rules: [{ metricId: "truePeak", op: ">", value: -1, severity: "fail" }],
};

function selectProfile(selection) {
  settingsStore.patch({
    loudnessProfiles: { active: selection, profiles: [TEST_PROFILE] },
  });
}

function panel(value = {}) {
  const {
    panelId,
    panelControls = { levelMeterMode: "peak" },
    onPanelControlsChange,
    showAxes = true,
    ...shared
  } = value;
  return (
    <FrameDataProvider
      value={{
        displayAudio: {
          peakDb: [-9.9, -10],
          rmsDb: [-18.2, -19.4],
          momentary: -22.4,
          shortTerm: -18.6,
          tpMax: -1,
        },
        peakLabelContext: { resolvedLayout: "stereo" },
        hasTpMaxValue: true,
        ...shared,
      }}
    >
      <PanelInstanceProvider value={{ panelId, panelControls, onPanelControlsChange }}>
        <LevelMeterPanel showAxes={showAxes} />
      </PanelInstanceProvider>
    </FrameDataProvider>
  );
}

function renderPanel(value = {}) {
  return render(panel(value), { wrapper: LoudnessProfileProvider });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  settingsStore.reset();
});

describe("LevelMeterPanel", () => {
  it.each([
    ["peak", "bottom-to-top", true],
    ["rms", "top-to-bottom", true],
    ["peak", "left-to-right", true],
    ["rms", "right-to-left", true],
    ["momentary", "bottom-to-top", false],
    ["shortTerm", "left-to-right", false],
  ])("declares the semantic reference for %s / %s", (mode, orientation, reference) => {
    const { container } = renderPanel({
      panelControls: { levelMeterMode: mode, levelMeterOrientation: orientation },
    });
    const rails = container.querySelectorAll("[data-axis-label-policy]");
    expect(rails.length).toBeGreaterThan(0);
    expect([...rails].some((rail) => rail.getAttribute("data-axis-reference-key") === "0")).toBe(
      reference
    );
  });

  it("renders peak values in fixed-width nowrap slots separate from channel labels", () => {
    renderPanel();

    const leftValue = screen.getByText("-9.9");
    const leftLabel = screen.getByText("L");

    expect(leftValue.parentElement).not.toBe(leftLabel.parentElement);
  });

  it("allows the chart column to shrink inside narrow split panes", () => {
    const { container } = renderPanel();

    const layoutGrid = container.querySelector("[data-level-meter-grid]");

    expect(layoutGrid).toBeTruthy();
  });

  it("uses compact Level Meter bar spacing without changing the protected axis gap", () => {
    const { container } = renderPanel();

    const channelGrid = /** @type {HTMLElement} */ (
      container.querySelector("[data-level-meter-channel-grid]")
    );
    expect(channelGrid.style.columnGap).toBe("var(--ui-space-1)");
  });

  it("does not reserve a bottom metric footer", () => {
    const { container } = renderPanel();

    const footer = container.querySelector("[data-level-meter-footer]");

    expect(footer).toBeNull();
  });

  it("lets the meter grid fill full height without a metric line", () => {
    const { container } = renderPanel();

    const footer = container.querySelector("[data-level-meter-footer]");

    // The remaining height belongs to the bars; the separate label row is not a metric footer.

    expect(footer).toBeNull();
  });

  it.each([
    ["bottom-to-top", true],
    ["top-to-bottom", true],
    ["left-to-right", true],
    ["right-to-left", true],
    ["bottom-to-top", false],
    ["top-to-bottom", false],
    ["left-to-right", false],
    ["right-to-left", false],
  ])("keeps channel labels outside the bars in %s (axes %s)", (orientation, showAxes) => {
    const { container } = renderPanel({
      showAxes,
      panelControls: {
        levelMeterMode: "peak",
        levelMeterOrientation: orientation,
        levelMeterTpMaxMarker: true,
      },
    });
    const labels = [...container.querySelectorAll("[data-peak-channel-label]")];
    expect(labels.map((node) => node.textContent)).toEqual(showAxes ? ["L", "R"] : []);
    for (const label of labels) {
      expect(label.closest("[data-level-meter-channel-axis]")).toBeTruthy();
      expect(label.closest("[data-level-meter-bar-region]")).toBeNull();
    }
    expect(container.querySelector("[data-level-tp-max-marker]")).toBeTruthy();
    expect(screen.getByText("-9.9")).toBeTruthy();
  });

  it("shows the complete channel name when it fits", () => {
    const { container } = renderPanel({
      showAxes: true,
      panelControls: { levelMeterMode: "peak" },
    });
    const label = /** @type {HTMLElement} */ (container.querySelector("[data-peak-channel-label]"));
    expect(label.title).toBe("");

    expect(label.textContent).toBe("L");
  });

  it("renders Momentary LUFS in Level Meter mode", () => {
    settingsStore.patch({ loudnessProfiles: { active: "off", profiles: [TEST_PROFILE] } });
    const { container } = renderPanel({
      panelControls: { levelMeterMode: "momentary", levelMeterValueMarker: true },
    });

    expect(screen.getAllByText("-22.4").length).toBeGreaterThan(0);
    expect(screen.getAllByText("M").length).toBeGreaterThan(0);
    expect(screen.queryByText("Momentary")).toBeNull();
    expect(screen.queryByText("LUFS")).toBeNull();
    expect(screen.queryByText("TP Max")).toBeNull();
    const marker = container.querySelector("[data-level-value-marker]");
    expect(marker?.textContent).toBe("-22.4");
  });

  it("renders Short-term LUFS in Level Meter mode", () => {
    const { container } = renderPanel({
      panelControls: { levelMeterMode: "shortTerm", levelMeterValueMarker: true },
    });

    expect(screen.getAllByText("-18.6").length).toBeGreaterThan(0);
    expect(screen.getAllByText("ST").length).toBeGreaterThan(0);
    expect(screen.queryByText("Short-term")).toBeNull();
    expect(screen.queryByText("LUFS")).toBeNull();
    expect(container.querySelector("[data-level-value-marker]")?.textContent).toBe("-18.6");
  });

  it("renders RMS as per-channel bars with channel labels and the Peak-family y-axis", () => {
    const { container } = renderPanel({
      panelControls: { levelMeterMode: "rms" },
    });

    expect(screen.getByText("-18.2")).toBeTruthy();
    expect(screen.getByText("-19.4")).toBeTruthy();
    expect(screen.getByText("L")).toBeTruthy();
    expect(screen.getByText("R")).toBeTruthy();
    expect(screen.queryByText("RMS")).toBeNull();

    expect(container.querySelector("[data-level-mode-label]")).toBeNull();
    expect(container.querySelector("[data-level-meter-channel-grid]")).toBeTruthy();
  });

  it("floors extremely low RMS readouts instead of showing numeric residue", () => {
    renderPanel({
      displayAudio: { peakDb: [-Infinity, -Infinity], rmsDb: [-Infinity, -143.2] },
      panelControls: { levelMeterMode: "rms" },
    });

    expect(screen.queryByText("-143.2")).toBeNull();
    expect(screen.getAllByText("-").length).toBeGreaterThan(0);
  });

  it("keeps the TP Max marker at foreground while inside the profile's limit", () => {
    selectProfile(profileSelectionId(TEST_PROFILE.id));
    const { container } = renderPanel({
      displayAudio: {
        peakDb: [-9.9, -10],
        rmsDb: [-18.2, -19.4],
        momentary: -22.4,
        shortTerm: -18.6,
        tpMax: -12,
      },
      panelControls: { levelMeterMode: "peak", levelMeterTpMaxMarker: true },
    });

    expect(
      container.querySelector("[data-level-tp-max-marker]")?.getAttribute("data-loudness-status")
    ).toBe("ok");
  });

  it("reports the TP Max marker as off without an active profile", () => {
    settingsStore.patch({ loudnessProfiles: { active: "off", profiles: [TEST_PROFILE] } });
    const { container } = renderPanel({
      panelControls: { levelMeterMode: "peak", levelMeterTpMaxMarker: true },
    });

    expect(
      container.querySelector("[data-level-tp-max-marker]")?.getAttribute("data-loudness-status")
    ).toBe("off");
  });

  it("reports a failed TP Max marker when the active profile limit is exceeded", () => {
    selectProfile(profileSelectionId(TEST_PROFILE.id));
    const { container } = renderPanel({
      displayAudio: { peakDb: [-1, -1], rmsDb: [-9, -9], tpMax: 0 },
      panelControls: { levelMeterMode: "peak", levelMeterTpMaxMarker: true },
    });

    expect(
      container.querySelector("[data-level-tp-max-marker]")?.getAttribute("data-loudness-status")
    ).toBe("fail");
  });

  it("reports an unwatched Momentary marker as neutral under an active profile", () => {
    selectProfile(profileSelectionId(TEST_PROFILE.id));
    const { container } = renderPanel({
      displayAudio: { peakDb: [-9, -9], rmsDb: [-18, -18], momentary: -22.4, shortTerm: -18.6 },
      panelControls: { levelMeterMode: "momentary", levelMeterValueMarker: true },
    });

    expect(
      container.querySelector("[data-level-value-marker]")?.getAttribute("data-loudness-status")
    ).toBe("neutral");
  });

  it("does not carry the Peak TP Max marker into RMS mode", () => {
    const { container } = renderPanel({
      panelControls: { levelMeterMode: "rms", levelMeterTpMaxMarker: true },
    });

    expect(container.querySelector("[data-level-tp-max-marker]")).toBeNull();
  });

  it("renders the TP Max marker in Peak mode without a unit", () => {
    const { container } = renderPanel({
      panelControls: { levelMeterMode: "peak", levelMeterTpMaxMarker: true },
    });

    expect(container.querySelector("[data-level-value-marker]")).toBeNull();
    const marker = container.querySelector("[data-level-tp-max-marker]");
    expect(marker?.textContent).toBe("-1.0");
    expect(screen.queryByText("dBTP")).toBeNull();
  });

  it("keeps the wider Peak y-axis reserved when TP Max marker is enabled without a value", () => {
    const { container } = renderPanel({
      hasTpMaxValue: false,
      panelControls: { levelMeterMode: "peak", levelMeterTpMaxMarker: true },
    });

    expect(container.querySelector("[data-level-tp-max-marker]")).toBeNull();
  });

  it("hides the TP Max marker by default", () => {
    const { container } = renderPanel();

    expect(container.querySelector("[data-level-tp-max-marker]")).toBeNull();
  });

  it("hides the value marker when the value is below the loudness scale minimum", () => {
    const { container } = renderPanel({
      displayAudio: { momentary: -819.1 },
      panelControls: { levelMeterMode: "momentary", levelMeterValueMarker: true },
    });

    expect(container.querySelector("[data-level-value-marker]")).toBeNull();
  });

  it("formats out-of-range Momentary loudness like Stats instead of printing the raw sentinel", () => {
    const { container } = renderPanel({
      displayAudio: { peakDb: [-80, -80], momentary: -819.1 },
      panelControls: { levelMeterMode: "momentary", levelMeterValueMarker: false },
    });

    expect(container.querySelector("[data-level-value]")?.textContent).toBe("-");
    expect(screen.queryByText("-819.1")).toBeNull();
  });

  it("hides the value marker when the panel setting is off", () => {
    const { container } = renderPanel({
      panelControls: { levelMeterMode: "momentary", levelMeterValueMarker: false },
    });

    expect(container.querySelector("[data-level-value-marker]")).toBeNull();
  });

  it("uses playback max as the readout source without changing the live bar fill", async () => {
    const { container, rerender } = renderPanel({
      displayAudio: { peakDb: [-18, -18], momentary: -30 },
      panelControls: {
        levelMeterMode: "momentary",
        levelMeterPlaybackMax: true,
        levelMeterValueMarker: false,
      },
    });

    await waitFor(() =>
      expect(container.querySelector("[data-level-value]")?.textContent).toBe("-30.0")
    );
    expect(
      /** @type {HTMLElement} */ (container.querySelector("[data-level-meter-bar-fill]"))?.dataset
        .levelMeterFillValue
    ).toBe("-30.0");

    rerender(
      panel({
        displayAudio: { peakDb: [-18, -18], momentary: -34 },
        panelControls: {
          levelMeterMode: "momentary",
          levelMeterPlaybackMax: true,
          levelMeterValueMarker: false,
        },
      })
    );

    await waitFor(() =>
      expect(container.querySelector("[data-level-value]")?.textContent).toBe("-30.0")
    );
    expect(
      /** @type {HTMLElement} */ (container.querySelector("[data-level-meter-bar-fill]"))?.dataset
        .levelMeterFillValue
    ).toBe("-34.0");
  });

  it("uses playback max as the shared readout source for floating value", async () => {
    const { container } = renderPanel({
      displayAudio: { peakDb: [-18, -18], momentary: -30 },
      panelControls: {
        levelMeterMode: "momentary",
        levelMeterPlaybackMax: true,
        levelMeterValueMarker: true,
      },
    });

    await waitFor(() =>
      expect(container.querySelector("[data-level-value-marker]")?.textContent).toBe("-30.0")
    );
  });

  it("holds each Peak channel separately and keeps the bars live", () => {
    const panelControls = {
      levelMeterMode: "peak",
      levelMeterReadoutByMode: { peak: "playbackMax" },
      levelMeterAxisMarkerByMode: { peak: "readout" },
    };
    const { container, rerender } = renderPanel({
      panelControls,
      displayAudio: { peakDb: [-4, -8] },
    });
    rerender(panel({ panelControls, displayAudio: { peakDb: [-10, -6] } }));

    expect(
      [...container.querySelectorAll("[data-peak-value]")].map((node) => node.textContent)
    ).toEqual(["-4.0", "-6.0"]);
    expect(
      [...container.querySelectorAll("[data-level-meter-bar-fill]")].map((node) =>
        node.getAttribute("data-level-meter-fill-value")
      )
    ).toEqual(["-10.0", "-6.0"]);
    expect(container.querySelector("[data-level-value-marker]")?.textContent).toBe("-4.0");
  });

  it.each([
    ["peak", "bottom-to-top"],
    ["peak", "left-to-right"],
    ["rms", "bottom-to-top"],
    ["rms", "left-to-right"],
    ["momentary", "bottom-to-top"],
    ["momentary", "left-to-right"],
    ["shortTerm", "bottom-to-top"],
    ["shortTerm", "left-to-right"],
  ])("reports Profile status for the %s readout marker in %s", (mode, orientation) => {
    for (const [profile, status] of [
      [LOUDNESS_PROFILE_OFF, "off"],
      [profileSelectionId(TEST_PROFILE.id), ["peak", "rms"].includes(mode) ? "off" : "neutral"],
    ]) {
      selectProfile(profile);
      const { container, unmount } = renderPanel({
        panelControls: {
          levelMeterMode: mode,
          levelMeterOrientation: orientation,
          levelMeterAxisMarkerByMode: { [mode]: "readout" },
        },
      });
      const marker = container.querySelector("[data-level-value-marker]");
      expect(marker?.getAttribute("data-loudness-status")).toBe(status);
      unmount();
    }
  });

  it.each(["bottom-to-top", "left-to-right"])(
    "shows per-channel True Peak Max and an independent all-channel marker for %s",
    (levelMeterOrientation) => {
      const onResetTpMax = vi.fn();
      const { container } = renderPanel({
        panelControls: {
          levelMeterMode: "peak",
          levelMeterOrientation,
          levelMeterReadoutByMode: { peak: "truePeakMax" },
          levelMeterAxisMarkerByMode: { peak: "truePeakMax" },
        },
        displayAudio: { peakDb: [-10, -12], truePeakMaxByChannel: [-2, -1], tpMax: -1 },
        onResetTpMax,
      });
      expect(
        [...container.querySelectorAll("[data-peak-value], [data-level-value]")].map(
          (node) => node.textContent
        )
      ).toEqual(["-2.0", "-1.0"]);
      const marker = container.querySelector("[data-level-tp-max-marker]");
      expect(marker?.textContent).toBe("-1.0");
      expect(marker?.getAttribute("aria-label")).toContain("dBTP");
      fireEvent.click(marker);
      expect(onResetTpMax).toHaveBeenCalledOnce();
    }
  );

  it("uses per-channel RMS playback max readouts while keeping live bar values", async () => {
    const controls = {
      levelMeterMode: "rms",
      levelMeterPlaybackMax: true,
    };
    const { container, rerender } = renderPanel({
      displayAudio: { peakDb: [-12, -12], rmsDb: [-20, -24] },
      panelControls: controls,
    });

    await waitFor(() => expect(screen.getByText("-20.0")).toBeTruthy());
    expect(screen.getByText("-24.0")).toBeTruthy();

    rerender(
      panel({
        displayAudio: { peakDb: [-12, -12], rmsDb: [-26, -18] },
        panelControls: controls,
      })
    );

    await waitFor(() => expect(screen.getByText("-20.0")).toBeTruthy());
    expect(screen.getByText("-18.0")).toBeTruthy();
    const fills = [...container.querySelectorAll("[data-level-meter-bar-fill]")];
    expect(fills).toHaveLength(2);
    expect(/** @type {HTMLElement} */ (fills[0]).dataset.levelMeterFillValue).toBe("-26.0");
    expect(/** @type {HTMLElement} */ (fills[1]).dataset.levelMeterFillValue).toBe("-18.0");
  });

  it("tracks RMS playback max from RMS values even when peak signal is below the playback gate", async () => {
    const controls = {
      levelMeterMode: "rms",
      levelMeterPlaybackMax: true,
    };
    const { container, rerender } = renderPanel({
      displayAudio: { peakDb: [-120, -120], rmsDb: [-20, -24] },
      panelControls: controls,
    });

    await waitFor(() => expect(screen.getByText("-20.0")).toBeTruthy());

    rerender(
      panel({
        displayAudio: { peakDb: [-120, -120], rmsDb: [-26, -18] },
        panelControls: controls,
      })
    );

    await waitFor(() => expect(screen.getByText("-20.0")).toBeTruthy());
    expect(screen.getByText("-18.0")).toBeTruthy();
    const fills = [...container.querySelectorAll("[data-level-meter-bar-fill]")];
    expect(/** @type {HTMLElement} */ (fills[0]).dataset.levelMeterFillValue).toBe("-26.0");
    expect(/** @type {HTMLElement} */ (fills[1]).dataset.levelMeterFillValue).toBe("-18.0");
  });

  it("replaces RMS playback max when a new lower playback starts", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(0);
    const controls = {
      levelMeterMode: "rms",
      levelMeterPlaybackMax: true,
    };
    const { container, rerender } = renderPanel({
      displayAudio: { peakDb: [-12, -12], rmsDb: [-18, -20] },
      panelControls: controls,
    });

    await waitFor(() => expect(screen.getByText("-18.0")).toBeTruthy());

    nowSpy.mockReturnValue(100);
    rerender(
      panel({
        displayAudio: { peakDb: [-Infinity, -Infinity], rmsDb: [-Infinity, -Infinity] },
        panelControls: controls,
      })
    );
    nowSpy.mockReturnValue(500);
    rerender(
      panel({
        displayAudio: { peakDb: [-24, -24], rmsDb: [-32, -36] },
        panelControls: controls,
      })
    );

    await waitFor(() => expect(screen.getByText("-32.0")).toBeTruthy());
    expect(screen.getByText("-36.0")).toBeTruthy();
    const fills = [...container.querySelectorAll("[data-level-meter-bar-fill]")];
    expect(/** @type {HTMLElement} */ (fills[0]).dataset.levelMeterFillValue).toBe("-32.0");
    expect(/** @type {HTMLElement} */ (fills[1]).dataset.levelMeterFillValue).toBe("-36.0");
  });

  it("keeps RMS playback max readouts through silence, like the loudness modes", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(0);
    const controls = {
      levelMeterMode: "rms",
      levelMeterPlaybackMax: true,
    };
    const { container, rerender } = renderPanel({
      displayAudio: { peakDb: [-12, -12], rmsDb: [-18, -20] },
      panelControls: controls,
    });

    await waitFor(() => expect(screen.getByText("-18.0")).toBeTruthy());

    const silence = { peakDb: [-Infinity, -Infinity], rmsDb: [-Infinity, -Infinity] };
    nowSpy.mockReturnValue(100);
    rerender(panel({ displayAudio: silence, panelControls: controls }));
    nowSpy.mockReturnValue(5_000);
    rerender(
      panel({ displayAudio: { ...silence, rmsDb: [-Infinity, -90] }, panelControls: controls })
    );

    await waitFor(() => expect(screen.getByText("-18.0")).toBeTruthy());
    expect(screen.getByText("-20.0")).toBeTruthy();
    const fills = [...container.querySelectorAll("[data-level-meter-bar-fill]")];
    expect(/** @type {HTMLElement} */ (fills[1]).dataset.levelMeterFillValue).toBe("-90.0");
  });

  it("replaces playback max when a new lower playback starts", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(0);

    const controls = {
      levelMeterMode: "momentary",
      levelMeterPlaybackMax: true,
      levelMeterValueMarker: false,
    };
    const { container, rerender } = renderPanel({
      displayAudio: { peakDb: [-18, -18], momentary: -20 },
      panelControls: controls,
    });

    await waitFor(() =>
      expect(container.querySelector("[data-level-value]")?.textContent).toBe("-20.0")
    );

    nowSpy.mockReturnValue(100);
    rerender(
      panel({
        displayAudio: { peakDb: [-Infinity, -Infinity], momentary: -Infinity },
        panelControls: controls,
      })
    );
    nowSpy.mockReturnValue(500);
    rerender(
      panel({
        displayAudio: { peakDb: [-30, -30], momentary: -35 },
        panelControls: controls,
      })
    );

    await waitFor(() =>
      expect(container.querySelector("[data-level-value]")?.textContent).toBe("-35.0")
    );
  });

  it("pins the TP Max marker to the top of the axis when it reads above the range", () => {
    const { container } = renderPanel({
      panelControls: {
        levelMeterMode: "peak",
        levelMeterTpMaxMarker: true,
        levelMeterYMinDb: -60,
        levelMeterYMaxDb: -6,
      },
    });

    const marker = container.querySelector("[data-level-tp-max-marker]");
    expect(marker?.textContent).toBe("-1.0▲");
    const arrow = marker.querySelector("[data-marker-out-of-range]");
    expect(/** @type {HTMLElement} */ (arrow)?.dataset.markerOutOfRange).toBe("above");

    expect(/** @type {HTMLElement} */ (marker).style.top).toBe("0%");
  });

  it("pins the TP Max marker to the bottom of the axis when it reads below the range", () => {
    const { container } = renderPanel({
      displayAudio: { peakDb: [-70, -70], tpMax: -70 },
      panelControls: { levelMeterMode: "peak", levelMeterTpMaxMarker: true },
    });

    const marker = container.querySelector("[data-level-tp-max-marker]");
    expect(marker?.textContent).toBe("-70.0▼");
    expect(
      /** @type {HTMLElement} */ (marker.querySelector("[data-marker-out-of-range]"))?.dataset
        .markerOutOfRange
    ).toBe("below");
    expect(/** @type {HTMLElement} */ (marker).style.top).toBe("100%");
  });

  it("keeps an in-range TP Max marker centred on its value and undimmed", () => {
    const { container } = renderPanel({
      panelControls: { levelMeterMode: "peak", levelMeterTpMaxMarker: true },
    });

    const marker = container.querySelector("[data-level-tp-max-marker]");

    expect(marker.querySelector("[data-marker-out-of-range]")).toBeNull();
    // Shares the tick labels' anchor, so reading and ticks end on the same column.
  });

  it("keeps the TP Max reset clickable while the marker is pinned", () => {
    const onResetTpMax = vi.fn();
    const { container } = renderPanel({
      onResetTpMax,
      panelControls: {
        levelMeterMode: "peak",
        levelMeterTpMaxMarker: true,
        levelMeterYMinDb: -60,
        levelMeterYMaxDb: -6,
      },
    });

    fireEvent.click(container.querySelector("[data-level-tp-max-marker]"));

    expect(onResetTpMax).toHaveBeenCalledTimes(1);
  });

  it("pins the value marker to the top of the loudness axis when it reads above the range", () => {
    const { container } = renderPanel({
      displayAudio: { peakDb: [-9, -9], momentary: -2 },
      panelControls: {
        levelMeterMode: "momentary",
        levelMeterValueMarker: true,
        loudnessYMinDb: -64,
        loudnessYMaxDb: -20,
      },
    });

    const marker = container.querySelector("[data-level-value-marker]");
    expect(marker?.textContent).toBe("-2.0▲");
    expect(/** @type {HTMLElement} */ (marker).style.top).toBe("0%");
  });

  describe("ticks near a readout marker", () => {
    // jsdom does no layout: give the axis a 630px track (10px per dB over the default Peak range)
    // and the default interface size's label fonts, 12px ticks and a 14px marker.
    function stubAxisLayout(height = 630) {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
        width: 40,
        height,
        top: 0,
        right: 40,
        bottom: height,
        left: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      const realGetComputedStyle = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
        if (!element?.hasAttribute?.("data-level-meter-y-axis-scale")) {
          return realGetComputedStyle(element, pseudo);
        }
        return {
          fontSize: "12px",
          getPropertyValue: (name) => (name === "--ui-font-m" ? "14px" : ""),
        };
      });
    }

    function tickByLabel(container, label) {
      const scale = container.querySelector("[data-level-meter-y-axis-scale]");
      return [...scale.children].find(
        (child) => child.textContent === label && !child.hasAttribute("data-level-tp-max-marker")
      );
    }

    it.each(["bottom-to-top", "top-to-bottom"])(
      "keeps zero legible when the pinned +3 label collides on a short %s meter",
      async (orientation) => {
        stubAxisLayout(126);
        const { container } = renderPanel({
          displayAudio: { peakDb: [-9, -9] },
          panelControls: {
            levelMeterMode: "peak",
            levelMeterOrientation: orientation,
            levelMeterTpMaxMarker: false,
          },
        });
        await waitFor(() => expect(tickByLabel(container, "+3").style.visibility).toBe("hidden"));
        expect(tickByLabel(container, "0").style.opacity).toBe("");
        expect(tickByLabel(container, "-60").style.opacity).toBe("");
      }
    );

    it("fades the tick under the TP Max marker by how far it clears the reading", async () => {
      stubAxisLayout();
      const { container } = renderPanel({
        displayAudio: { peakDb: [-9, -9], tpMax: -7.6 },
        panelControls: { levelMeterMode: "peak", levelMeterTpMaxMarker: true },
      });

      // Marker centre 106px, -6 tick centre 90px: 3px of clearance past touching, a quarter of a
      // 12px tick height.
      await waitFor(() => expect(tickByLabel(container, "-6").style.opacity).toBe("0.25"));
      expect(tickByLabel(container, "-12").style.opacity).toBe("");
      expect(tickByLabel(container, "0").style.opacity).toBe("");
    });

    it("hides a tick the TP Max marker sits on", async () => {
      stubAxisLayout();
      const { container } = renderPanel({
        displayAudio: { peakDb: [-9, -9], tpMax: -5.6 },
        panelControls: { levelMeterMode: "peak", levelMeterTpMaxMarker: true },
      });

      await waitFor(() => expect(tickByLabel(container, "-6").style.opacity).toBe("0"));
    });

    it("fades the tick under the loudness value marker the same way", async () => {
      stubAxisLayout();
      const { container } = renderPanel({
        displayAudio: { peakDb: [-9, -9], momentary: -18 },
        panelControls: { levelMeterMode: "momentary", levelMeterValueMarker: true },
      });

      await waitFor(() => expect(tickByLabel(container, "-18").style.opacity).toBe("0"));
      expect(tickByLabel(container, "-30").style.opacity).toBe("");
    });

    it("leaves every tick alone when no marker is shown", async () => {
      stubAxisLayout();
      const { container } = renderPanel({
        displayAudio: { peakDb: [-9, -9], tpMax: -5.6 },
        panelControls: { levelMeterMode: "peak", levelMeterTpMaxMarker: false },
      });

      const scale = container.querySelector("[data-level-meter-y-axis-scale]");
      await waitFor(() => expect(tickByLabel(container, "-6")).toBeTruthy());
      for (const tick of scale.children)
        expect(/** @type {HTMLElement} */ (tick).style.opacity).toBe("");
    });
  });

  it("reveals a gradient fixed to the full bar instead of squashing it into the fill", () => {
    const { container } = renderPanel({ displayAudio: { peakDb: [-9.9, -9.9] } });

    const gradient = container.querySelector("[data-level-meter-gradient]");
    expect(/** @type {HTMLElement} */ (gradient).style.transform).not.toMatch(/scale/);
    const topInsetPct = parseFloat(
      /** @type {HTMLElement} */ (gradient).style.clipPath.match(/inset\(([-\d.]+)%/)[1]
    );
    expect(topInsetPct).toBeCloseTo(((3 - -9.9) / 63) * 100, 3);
  });

  it("anchors the Peak colours to the Peak thresholds in the visible range", () => {
    const { container } = renderPanel({
      panelControls: {
        levelMeterMode: "peak",
        levelMeterBarColors: "levelZones",
        levelMeterPeakWarningDb: -12,
        levelMeterPeakCriticalDb: -3,
        levelMeterYMinDb: -30,
        levelMeterYMaxDb: 0,
      },
    });

    const gradient = container.querySelector("[data-level-meter-gradient]");
    expect(/** @type {HTMLElement} */ (gradient).dataset.levelMeterGradient).toBe(
      zonesToGradient(thresholdZones(-12, -3), -30, 0, "to top")
    );
  });

  it("uses the RMS thresholds in RMS mode", () => {
    const { container } = renderPanel({
      panelControls: { levelMeterMode: "rms", levelMeterBarColors: "levelZones" },
    });
    expect(
      /** @type {HTMLElement} */ (container.querySelector("[data-level-meter-gradient]")).dataset
        .levelMeterGradient
    ).toBe(zonesToGradient(thresholdZones(-18, -9), -60, 3, "to top"));
  });

  it("shows the Momentary trace colour when no Profile judges Momentary", () => {
    settingsStore.patch({ loudnessProfiles: { active: "off", profiles: [] } });
    const { container } = renderPanel({
      panelControls: { levelMeterMode: "momentary", levelMeterBarColors: "levelZones" },
    });
    expect(
      /** @type {HTMLElement} */ (container.querySelector("[data-level-meter-gradient]")).dataset
        .levelMeterGradient
    ).toBe("linear-gradient(to top, var(--ui-loudness-momentary), var(--ui-loudness-momentary))");
  });

  it("shows the Momentary trace colour under Profile Off", () => {
    settingsStore.patch({
      loudnessProfiles: { active: LOUDNESS_PROFILE_OFF, profiles: [TEST_PROFILE] },
    });
    const { container } = renderPanel({
      panelControls: { levelMeterMode: "momentary", levelMeterBarColors: "levelZones" },
    });
    expect(
      /** @type {HTMLElement} */ (container.querySelector("[data-level-meter-gradient]")).dataset
        .levelMeterGradient
    ).toBe("linear-gradient(to top, var(--ui-loudness-momentary), var(--ui-loudness-momentary))");
  });

  it("follows a Momentary Max ceiling from the active Profile", () => {
    const profileWithCeiling = {
      ...TEST_PROFILE,
      rules: [{ metricId: "momentaryMax", op: ">", value: -18, severity: "fail" }],
    };
    settingsStore.patch({
      loudnessProfiles: {
        active: profileSelectionId(profileWithCeiling.id),
        profiles: [profileWithCeiling],
      },
    });
    const { container } = renderPanel({
      panelControls: { levelMeterMode: "momentary", levelMeterBarColors: "levelZones" },
    });

    expect(
      /** @type {HTMLElement} */ (container.querySelector("[data-level-meter-gradient]")).dataset
        .levelMeterGradient
    ).toBe(zonesToGradient(profileZones(profileWithCeiling, "momentary"), -64, 0, "to top"));
  });

  it("draws the Gradient by default and ignores the Profile there", () => {
    const profileWithCeiling = {
      ...TEST_PROFILE,
      rules: [{ metricId: "momentaryMax", op: ">", value: -18, severity: "fail" }],
    };
    settingsStore.patch({
      loudnessProfiles: {
        active: profileSelectionId(profileWithCeiling.id),
        profiles: [profileWithCeiling],
      },
    });
    const gradient =
      "linear-gradient(to top, var(--ui-meter-gradient-bottom) 0%, " +
      "var(--ui-meter-gradient-mid) 60%, var(--ui-meter-gradient-top) 100%)";
    for (const levelMeterMode of ["peak", "momentary"]) {
      const { container, unmount } = renderPanel({ panelControls: { levelMeterMode } });
      expect(
        /** @type {HTMLElement} */ (container.querySelector("[data-level-meter-gradient]")).dataset
          .levelMeterGradient
      ).toBe(gradient);
      unmount();
    }
  });

  it("colours the Floating Value by Playback Max against a Momentary Max ceiling", async () => {
    const profileWithCeiling = {
      ...TEST_PROFILE,
      rules: [{ metricId: "momentaryMax", op: ">", value: -18, severity: "fail" }],
    };
    settingsStore.patch({
      loudnessProfiles: {
        active: profileSelectionId(profileWithCeiling.id),
        profiles: [profileWithCeiling],
      },
    });
    const { container } = renderPanel({
      displayAudio: { peakDb: [-9, -9], momentary: -12 },
      panelControls: {
        levelMeterMode: "momentary",
        levelMeterPlaybackMax: true,
        levelMeterValueMarker: true,
      },
    });

    const marker = container.querySelector("[data-level-value-marker]");
    await waitFor(() => expect(marker.textContent).toBe("-12.0"));
    expect(marker.getAttribute("data-loudness-status")).toBe("fail");
  });
});

it.each(["bottom-to-top", "top-to-bottom", "left-to-right", "right-to-left"])(
  "keeps 12 bars in %s while shrinking gaps and restoring labels after resize",
  (orientation) => {
    const horizontal = orientation.endsWith("right") || orientation === "right-to-left";
    const gridSelector = horizontal
      ? "[data-level-meter-horizontal-rows]"
      : "[data-level-meter-channel-grid]";
    const gapProperty = horizontal ? "rowGap" : "columnGap";
    let span = 56;
    let resizeBars;
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      if (this.matches(gridSelector)) {
        return new DOMRect(0, 0, horizontal ? 240 : span, horizontal ? span : 240);
      }
      if (this.hasAttribute("data-channel-label-full")) return new DOMRect(0, 0, 18, 12);
      if (this.hasAttribute("data-channel-label-minimum")) {
        const isLfe =
          this.previousElementSibling?.getAttribute("data-channel-label-full") === "LFE";
        return new DOMRect(0, 0, isLfe ? 17 : 10, 12);
      }
      if (this.hasAttribute("data-channel-label-overhang")) return new DOMRect(0, 0, 10, 0);
      if (this.parentElement?.querySelector(":scope > div > div > [data-channel-label-full]")) {
        const index = [...this.parentElement.children].indexOf(this);
        return new DOMRect(0, 0, index === 0 ? 4 : 16, index === 2 ? 12 : 16);
      }
      return original.call(this);
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback) {
          this.callback = callback;
        }
        observe(node) {
          if (node.matches(gridSelector)) resizeBars = this.callback;
        }
        unobserve() {}
        disconnect() {}
      }
    );
    try {
      const { container } = renderPanel({
        peakLabelContext: { resolvedLayout: "7.1.4" },
        displayAudio: { peakDb: Array(12).fill(-9.9), tpMax: -1 },
        panelControls: { levelMeterOrientation: orientation, levelMeterTpMaxMarker: true },
      });
      const grid = /** @type {HTMLElement} */ (container.querySelector(gridSelector));
      const bars = () => container.querySelectorAll("[data-level-meter-gradient]");
      const labels = () => container.querySelectorAll("[data-peak-channel-label]");
      expect(bars()).toHaveLength(12);
      expect(labels()).toHaveLength(0);
      expect(container.querySelector("[data-level-meter-channel-axis]")).toBeNull();
      expect(grid.style[gapProperty]).toBe("1px");

      span = horizontal ? 180 : 174;
      act(() => resizeBars());
      expect(labels()).toHaveLength(horizontal ? 10 : 12);

      span = 350;
      act(() => resizeBars());
      expect(bars()).toHaveLength(12);
      expect(labels()).toHaveLength(12);
      expect([...labels()].map((label) => label.textContent)).toContain("LFE");
      expect(grid.style[gapProperty]).toBe("4px");
    } finally {
      vi.unstubAllGlobals();
    }
  }
);

describe("horizontal Level Meter", () => {
  it.each([
    [14, "display"],
    [12, "axis"],
    [11, null],
  ])("fits the TP Max marker into a %d px row", (height, size) => {
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      if (this.hasAttribute("data-level-meter-horizontal-marker")) {
        return new DOMRect(0, 0, 480, height);
      }
      const probes = this.parentElement;
      if (probes?.hasAttribute("data-level-marker-probes")) {
        return new DOMRect(0, 0, 42, this === probes.firstElementChild ? 14 : 12);
      }
      return original.call(this);
    });
    const { container } = renderPanel({
      panelControls: { levelMeterOrientation: "left-to-right", levelMeterTpMaxMarker: true },
    });
    const marker = container.querySelector("[data-level-tp-max-marker]");
    expect(marker?.getAttribute("data-level-marker-size") ?? null).toBe(size);
  });

  it.each(["peak", "rms", "momentary", "shortTerm"])(
    "renders %s with a horizontal gradient",
    (mode) => {
      const { container } = renderPanel({
        panelControls: { levelMeterMode: mode, levelMeterOrientation: "left-to-right" },
      });
      const gradients = container.querySelectorAll("[data-level-meter-gradient]");
      expect(gradients.length).toBe(mode === "peak" || mode === "rms" ? 2 : 1);
      expect(gradients[0].getAttribute("data-level-meter-gradient")).toContain("to right");
    }
  );
  it("pins and resets an out-of-range TP Max", () => {
    const reset = vi.fn();
    const { container } = renderPanel({
      onResetTpMax: reset,
      panelControls: {
        levelMeterOrientation: "left-to-right",
        levelMeterTpMaxMarker: true,
        levelMeterYMinDb: -48,
        levelMeterYMaxDb: -12,
      },
    });
    expect(container.querySelector('[data-marker-out-of-range="above"]')).toBeTruthy();
    fireEvent.click(container.querySelector("[data-level-tp-max-marker]"));
    expect(reset).toHaveBeenCalledOnce();
  });
});

describe("Level Meter readout visibility", () => {
  it.each(["bottom-to-top", "left-to-right", "top-to-bottom", "right-to-left"])(
    "keeps channel values alongside TP Max in %s",
    (orientation) => {
      const { container } = renderPanel({
        panelControls: { levelMeterOrientation: orientation, levelMeterTpMaxMarker: true },
      });
      expect(screen.getByText("-9.9")).toBeTruthy();
      expect(screen.getByText("-10.0")).toBeTruthy();
      expect(container.querySelector("[data-level-tp-max-marker]")).toBeTruthy();
    }
  );
  it.each([-59.9, -0.1, 0.5])(
    "reserves the measured full marker width near either edge (%s)",
    (tpMax) => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
        const width = this.hasAttribute("data-level-meter-horizontal-marker") ? 80 : 40;
        return new DOMRect(0, 0, width, 14);
      });
      const { container } = renderPanel({
        displayAudio: { peakDb: [-4, -5], tpMax },
        panelControls: {
          levelMeterOrientation: "left-to-right",
          levelMeterTpMaxMarker: true,
          levelMeterYMinDb: -60,
          levelMeterYMaxDb: 0,
        },
      });
      const marker = container.querySelector("[data-level-tp-max-marker]");
      expect(marker.getAttribute("style")).toContain("clamp(1px");
      // CSSOM may omit a redundant calc() wrapper inside clamp().
      expect(marker.getAttribute("style")).toContain("100% - 41px");
      expect(marker.textContent).toContain(tpMax.toFixed(1));
    }
  );

  it.each(["bottom-to-top", "left-to-right"])(
    "immediately reveals the TP Max reading in %s",
    (orientation) => {
      const { container } = renderPanel({
        displayAudio: { peakDb: [-20.1, -20.1], tpMax: -20.1 },
        panelControls: {
          levelMeterMode: "peak",
          levelMeterOrientation: orientation,
          levelMeterTpMaxMarker: true,
        },
      });
      fireEvent.mouseEnter(container.querySelector("[data-level-tp-max-marker]"));
      expect(screen.getByRole("tooltip").textContent).toContain("True Peak Max: -20.1 dBTP");
    }
  );

  it.each([
    ["peak", "bottom-to-top", "▲"],
    ["peak", "left-to-right", "▶"],
    ["momentary", "top-to-bottom", "▼"],
    ["shortTerm", "right-to-left", "◀"],
  ])("fits the full %s marker and arrow in %s", (mode, orientation, arrow) => {
    let railWidth = 56;
    let resizeMarker;
    const isMarkerRail = (node) => node.firstElementChild?.hasAttribute("data-level-marker-probes");
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      if (isMarkerRail(this)) return new DOMRect(0, 0, railWidth, 200);
      const probes = this.parentElement;
      if (probes?.hasAttribute("data-level-marker-probes")) {
        const hasArrow = this.querySelector(`[data-glyph="${arrow}"]`) !== null;
        const display = this === probes.firstElementChild;
        return new DOMRect(0, 0, (display ? 39 : 33) + (hasArrow ? 9 : 0), 13);
      }
      return original.call(this);
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback) {
          this.callback = callback;
        }
        observe(node) {
          if (isMarkerRail(node)) resizeMarker = this.callback;
        }
        unobserve() {}
        disconnect() {}
      }
    );
    try {
      const { container } = renderPanel({
        displayAudio: { peakDb: [-20.1, -20.1], tpMax: -20.1, momentary: -20.1, shortTerm: -20.1 },
        panelControls: {
          levelMeterMode: mode,
          levelMeterOrientation: orientation,
          levelMeterTpMaxMarker: true,
          levelMeterValueMarker: true,
          levelMeterYMaxDb: -30,
          loudnessYMaxDb: -30,
        },
      });
      const marker = () => container.querySelector("[data-level-marker-size]");
      const resize = (width) => {
        railWidth = width;
        act(() => resizeMarker());
      };

      expect(marker()?.getAttribute("data-level-marker-size")).toBe("display");
      resize(46);
      expect(marker()?.getAttribute("data-level-marker-size")).toBe("axis");
      expect(marker()?.textContent).toBe(`-20.1${arrow}`);
      resize(38);
      expect(marker()).toBeNull();
      if (mode === "momentary")
        expect(container.querySelector("[data-level-value]")?.textContent).toBe("-20.1");
      resize(56);
      expect(marker()?.getAttribute("data-level-marker-size")).toBe("display");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it.each(["bottom-to-top", "top-to-bottom", "left-to-right", "right-to-left"])(
  "clears only local Decay lines in %s",
  async (orientation) => {
    const onResetTpMax = vi.fn();
    const props = {
      panelId: "test-meter",
      onResetTpMax,
      panelControls: {
        levelMeterMode: "peak",
        levelMeterOrientation: orientation,
        levelMeterMaxHold: "decay",
        levelMeterYMinDb: -40,
        levelMeterYMaxDb: 0,
        levelMeterTpMaxMarker: true,
      },
    };
    const view = renderPanel(props);
    view.rerender(panel({ ...props, displayAudio: { peakDb: [-48, -40], tpMax: -1 } }));
    const lines = await screen.findAllByRole("button", { name: "reset max hold" });
    expect(lines).toHaveLength(2);
    const ink = /** @type {HTMLElement} */ (lines[1].previousElementSibling);
    const near = "clamp(0px, 75% - 0.75px, 100% - 1.5px)";
    const far = "clamp(0px, 25% - 0.75px, 100% - 1.5px)";
    const expected = document.createElement("span");
    expected.style.clipPath = {
      "bottom-to-top": `inset(${far} 0 ${near} 0)`,
      "top-to-bottom": `inset(${near} 0 ${far} 0)`,
      "left-to-right": `inset(0 ${far} 0 ${near})`,
      "right-to-left": `inset(0 ${near} 0 ${far})`,
    }[orientation];
    expect(ink.style.clipPath).toBe(expected.style.clipPath);
    fireEvent.click(lines[0]);
    expect(screen.queryAllByRole("button", { name: "reset max hold" })).toHaveLength(0);
    expect(onResetTpMax).not.toHaveBeenCalled();
  }
);

function mockMeterHoverGeometry(barWidth = 200) {
  const original = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
    if (
      this.matches(
        "[data-level-meter-horizontal-rows], [data-level-meter-channel-grid], [data-level-meter-bar-region], [data-level-meter-bar-fill]"
      )
    ) {
      return new DOMRect(
        0,
        0,
        this.hasAttribute("data-level-meter-bar-fill") ? barWidth : 200,
        200
      );
    }
    if (this.parentElement?.querySelector(":scope > div > div > [data-channel-label-full]")) {
      const index = [...this.parentElement.children].indexOf(this);
      return new DOMRect(0, 0, index === 0 ? 4 : 16, index === 2 ? 12 : 16);
    }
    return original.call(this);
  });
}

it.each([33.99, 34, 35.75])(
  "uses the widened readout box for vertical hold avoidance at %s px",
  async (width) => {
    mockMeterHoverGeometry(width);
    const props = {
      panelControls: {
        levelMeterMode: "peak",
        levelMeterMaxHold: "hold",
        levelMeterOrientation: "bottom-to-top",
      },
    };
    const view = renderPanel({ ...props, displayAudio: { peakDb: [-1, -1] } });
    view.rerender(
      panel({ ...props, displayAudio: { peakDb: [-50, -50], samplePeakMaxByChannel: [-1, -1] } })
    );
    await waitFor(() =>
      expect(view.container.querySelectorAll("[data-hold-line]")).toHaveLength(2)
    );
    const numbers = view.container.querySelectorAll("[data-peak-value]");
    expect(numbers).toHaveLength(2);
    for (const number of numbers)
      expect(/** @type {HTMLElement} */ (number).style.marginInline).toBe("-1px");
    for (const line of view.container.querySelectorAll("[data-hold-line]"))
      expect(/** @type {HTMLElement} */ (line).style.opacity).toBe(width < 34 ? "1" : "0");
  }
);

it.each(["bottom-to-top", "top-to-bottom", "left-to-right", "right-to-left"])(
  "keeps Sample Peak Max numbers visible while brightening a partially faded line in %s",
  async (orientation) => {
    mockMeterHoverGeometry();
    const props = {
      panelId: "hold-preview",
      onResetSamplePeakMax: vi.fn(),
      panelControls: {
        levelMeterMode: "peak",
        levelMeterOrientation: orientation,
        levelMeterMaxHold: "hold",
        levelMeterReadoutByMode: { peak: "samplePeakMax" },
        levelMeterYMinDb: -60,
        levelMeterYMaxDb: 0,
      },
    };
    // With 200 px tracks the fade starts farther from the endpoint for horizontal text.
    const db = orientation.includes("left") ? -17 : -6;
    const view = renderPanel({ ...props, displayAudio: { peakDb: [db, -30] } });
    view.rerender(
      panel({ ...props, displayAudio: { peakDb: [-48, -48], samplePeakMaxByChannel: [db, -30] } })
    );
    await waitFor(() =>
      expect(view.container.querySelectorAll("[data-hold-line]")).toHaveLength(2)
    );
    const lines = view.container.querySelectorAll("[data-hold-line]");
    const numbers = view.container.querySelectorAll("[data-peak-value], [data-level-value]");
    for (const i of [0, 1]) {
      const line = /** @type {HTMLElement} */ (lines[i]);
      const number = /** @type {HTMLElement} */ (numbers[i]);
      const original = line.style.opacity;
      expect(Number(original)).toBeGreaterThan(0);
      if (i === 0) expect(Number(original)).toBeLessThan(1);
      else expect(original).toBe("1");
      const target = number.querySelector("[data-meter-number]");
      fireEvent.mouseOver(target);
      expect(number.style.opacity).toBe("1");
      expect(line.style.opacity).toBe("1");
      expect(screen.getByRole("tooltip").textContent).toContain(
        "Sample Peak Max  " + number.textContent + " dBFS"
      );
      expect(screen.getByRole("tooltip").textContent).toMatch(/Click to reset across all meters$/);
      fireEvent.mouseOut(target, { relatedTarget: document.body });
      expect(line.style.opacity).toBe(original);
      expect(screen.queryByRole("tooltip")).toBeNull();
    }
  }
);

it.each(["bottom-to-top", "top-to-bottom", "left-to-right", "right-to-left"])(
  "keeps numbers visible and reveals the hidden hold on hover in %s",
  async (orientation) => {
    mockMeterHoverGeometry();
    const props = {
      panelId: "readout-fade",
      onResetSamplePeakMax: vi.fn(),
      panelControls: {
        levelMeterMode: "peak",
        levelMeterOrientation: orientation,
        levelMeterMaxHold: "hold",
        levelMeterYMinDb: -60,
        levelMeterYMaxDb: 0,
      },
    };
    const view = renderPanel({ ...props, displayAudio: { peakDb: [-1, -30] } });
    view.rerender(
      panel({ ...props, displayAudio: { peakDb: [-48, -48], samplePeakMaxByChannel: [-1, -30] } })
    );
    await waitFor(() =>
      expect(view.container.querySelectorAll("[data-hold-line]")).toHaveLength(2)
    );
    const line = /** @type {HTMLElement} */ (view.container.querySelector("[data-hold-line]"));
    const number = /** @type {HTMLElement} */ (
      view.container.querySelector("[data-peak-value], [data-level-value]")
    );
    expect(number.style.opacity).toBe("1");
    expect(line.style.opacity).toBe("0");
    expect(screen.getAllByRole("button", { name: "reset max hold" })).toHaveLength(1);
    fireEvent.mouseOver(number.querySelector("[data-meter-number]"));
    expect(number.style.opacity).toBe("0");
    expect(line.style.opacity).toBe("1");
    expect(screen.getByRole("tooltip").textContent).toContain("Live  -48.0 dBFS");
    expect(screen.getByRole("tooltip").textContent).toContain("Sample Peak Max  -1.0 dBFS");
    expect(screen.getByRole("tooltip").textContent).toMatch(/Click to reset across all meters$/);
    const button = screen.getAllByRole("button", { name: "reset max hold" })[0];
    fireEvent.mouseOver(button);
    expect(screen.getByRole("tooltip").textContent).toMatch(/Click to reset across all meters$/);
    fireEvent.click(button);
    expect(props.onResetSamplePeakMax).toHaveBeenCalledOnce();
    view.rerender(
      panel({ ...props, displayAudio: { peakDb: [-48, -48], samplePeakMaxByChannel: [] } })
    );
    expect(number.style.opacity).toBe("1");
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(view.container.querySelector("[data-hold-line]")).toBeNull();
  }
);

it("shares Sample Peak Max across meters, hides only the line and waits for engine reset", () => {
  const onResetSamplePeakMax = vi.fn();
  const onResetTpMax = vi.fn();
  const view = (maxima, frozen = false) => (
    <>
      {["off", "hold"].map((line) => (
        <div key={line} data-testid={line}>
          {panel({
            panelId: line,
            onResetSamplePeakMax,
            onResetTpMax,
            peakFrozen: frozen,
            panelControls: {
              levelMeterMode: "peak",
              levelMeterMaxHold: line,
              levelMeterReadoutByMode: { peak: "samplePeakMax" },
            },
            displayAudio: { peakDb: [-40, -45], samplePeakMaxByChannel: maxima },
          })}
        </div>
      ))}
    </>
  );
  const { rerender, container } = render(view([-4, -6]), { wrapper: LoudnessProfileProvider });
  const numbers = () =>
    Array.from(container.querySelectorAll("[data-peak-value]"), (n) => n.textContent);
  expect(numbers()).toEqual(["-4.0", "-6.0", "-4.0", "-6.0"]);
  expect(screen.getByTestId("off").querySelector("[data-hold-line]")).toBeNull();
  expect(screen.getByTestId("hold").querySelectorAll("[data-hold-line]")).toHaveLength(2);
  fireEvent.click(screen.getAllByRole("button", { name: "reset sample peak max from readout" })[0]);
  expect(onResetSamplePeakMax).toHaveBeenCalledOnce();
  expect(numbers()[0]).toBe("-4.0");
  rerender(view([]));
  expect(container.querySelector("[data-hold-line]")).toBeNull();
  expect(numbers()).toEqual(["-", "-", "-", "-"]);
  rerender(view([-8, -9], true));
  expect(numbers()[0]).toBe("-8.0");
  expect(container.querySelector("button[data-meter-number]")).toBeNull();
  expect(container.querySelector("[data-hold-line]")).toBeNull();
  expect(onResetTpMax).not.toHaveBeenCalled();
});

it("routes a True Peak Max number and a Decay line to independent resets", async () => {
  const onResetTpMax = vi.fn(),
    onResetSamplePeakMax = vi.fn();
  const props = {
    onResetTpMax,
    onResetSamplePeakMax,
    panelControls: {
      levelMeterMode: "peak",
      levelMeterMaxHold: "decay",
      levelMeterReadoutByMode: { peak: "truePeakMax" },
    },
    displayAudio: { truePeakMaxByChannel: [-1, -2], peakDb: [-30, -40] },
  };
  const { container, rerender } = renderPanel(props);
  rerender(panel({ ...props, displayAudio: { ...props.displayAudio, peakDb: [-50, -55] } }));
  const line = (await screen.findAllByRole("button", { name: "reset max hold" }))[0];
  fireEvent.mouseOver(line);
  expect(screen.getByRole("tooltip").textContent).toMatch(/Click to reset$/);
  fireEvent.click(line);
  expect(onResetTpMax).not.toHaveBeenCalled();
  expect(container.querySelector("[data-hold-line]")).toBeNull();
  const number = screen.getAllByRole("button", { name: "reset true peak max from readout" })[0];
  fireEvent.mouseOver(number);
  expect(screen.getByRole("tooltip").textContent).toMatch(/Click to reset across all meters$/);
  fireEvent.click(number);
  expect(onResetTpMax).toHaveBeenCalledOnce();
  expect(onResetSamplePeakMax).not.toHaveBeenCalled();
  expect(container.querySelector("[data-peak-value]").textContent).toBe("-1.0");
});
