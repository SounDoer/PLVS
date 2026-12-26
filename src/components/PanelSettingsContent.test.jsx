/** @vitest-environment jsdom */
import { hoverForTip, tabForTip } from "@/testing/dwell.js";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render as renderInDom, screen } from "@testing-library/react";

import { PanelSettingsContent } from "./PanelSettingsContent.jsx";
import { StatsIcon } from "./icons/panelIcons.jsx";
import { LoudnessProfileProvider } from "@/hooks/LoudnessProfileContext.jsx";
import { DEFAULT_PANEL_CONTROLS } from "@/lib/panelControls.js";
import { SHOW_PANEL_TITLE_ICON } from "@/lib/shellLayout.js";
import { settingsStore } from "@/persistence/index.js";
import { profileSelectionId } from "@/lib/loudnessProfileCatalog.js";
import { STATS_CANONICAL_ORDER } from "@/lib/statsCatalog.js";
import { PanelChromeProvider, PanelInstanceProvider } from "@/workspace/AudioDataContext.jsx";
import { PanelDataProviders } from "@/workspace/PanelDataProviders.jsx";
import { DragProvider } from "@/workspace/DragContext.jsx";
import { LeafView } from "@/workspace/LeafView.jsx";
import { PanelTitleGroup } from "@/workspace/PanelTitleGroup.jsx";
import { SplitLayout } from "@/workspace/SplitLayout.jsx";
import { WorkspaceProvider, useWorkspaceStore } from "@/workspace/WorkspaceContext.jsx";

const TEST_PROFILE = {
  id: "test-profile",
  name: "Test profile",
  referenceLufs: -23,
  rules: [],
};

vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }) => children,
  motion: {
    div: ({ children, ...props }) => <div {...props}>{children}</div>,
  },
  Reorder: {
    Group: ({ children, role, "aria-label": ariaLabel, className }) => (
      <div role={role} aria-label={ariaLabel} className={className}>
        {children}
      </div>
    ),
    Item: ({ children, className }) => <div className={className}>{children}</div>,
  },
  useDragControls: () => ({ start: () => {} }),
  useReducedMotion: () => false,
  useSpring: () => ({ set: vi.fn() }),
  useTransform: () => undefined,
}));

/// PanelSettingsContent reads the profile, which now lives in a provider rather than a per-caller
/// hook, so every render in this file needs one in its tree.
function render(ui, options) {
  return renderInDom(ui, { wrapper: LoudnessProfileProvider, ...options });
}

// A 60 second recording at the history sample rate, viewed 30 seconds wide from the live edge.
function historyDataWithViewport(over = {}) {
  return {
    sourceMode: "live",
    totalSamples: 600,
    visibleSamples: 300,
    effectiveOffsetSamples: 0,
    clampedWindowSec: 30,
    effectiveOffsetSec: 0,
    historyMaxWindowSec: 7200,
    setHistoryWindowSec: vi.fn(),
    setHistoryOffsetSec: vi.fn(),
    ...over,
  };
}

function renderWithHistory(ui, historyData = historyDataWithViewport()) {
  return render(
    <PanelDataProviders
      historyData={historyData}
      frameData={undefined}
      metricsData={undefined}
      panelChromeData={undefined}
    >
      {ui}
    </PanelDataProviders>
  );
}

function timeRangeInputs() {
  return [screen.getByLabelText("time range min"), screen.getByLabelText("time range max")];
}

function axisViewportInstance(over = {}) {
  return {
    panelControls: DEFAULT_PANEL_CONTROLS,
    onPanelControlsChange: vi.fn(),
    axisViewports: { frequency: { min: 20, max: 20000, linked: true } },
    setAxisViewportRange: vi.fn(),
    setAxisViewportLinked: vi.fn(),
    ...over,
  };
}

function renderWithInstance(ui, instance) {
  return render(
    <PanelDataProviders
      historyData={historyDataWithViewport()}
      frameData={undefined}
      metricsData={undefined}
      panelChromeData={undefined}
    >
      <PanelInstanceProvider value={instance}>{ui}</PanelInstanceProvider>
    </PanelDataProviders>
  );
}

describe("PanelSettingsContent frequency link toggle", () => {
  it.each([
    ["spectrum", "spectrum frequency range"],
    ["spectrogram", "spectrogram frequency range"],
    ["stereo-map", "stereo map frequency range"],
  ])("shows the shared frequency range in the %s settings", (activeTab, ariaLabel) => {
    renderWithInstance(
      <PanelSettingsContent
        activeTab={activeTab}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />,
      axisViewportInstance({
        axisViewports: { frequency: { min: 200, max: 5000, linked: true } },
      })
    );

    expect(/** @type {HTMLInputElement} */ (screen.getByLabelText(`${ariaLabel} min`)).value).toBe(
      "200"
    );
    expect(/** @type {HTMLInputElement} */ (screen.getByLabelText(`${ariaLabel} max`)).value).toBe(
      "5000"
    );
  });

  it.each([["spectrum"], ["spectrogram"], ["stereo-map"]])(
    "offers the toggle on the %s panel, which shares the frequency axis",
    (activeTab) => {
      renderWithInstance(
        <PanelSettingsContent
          activeTab={activeTab}
          panelControls={DEFAULT_PANEL_CONTROLS}
          onPanelControlsChange={vi.fn()}
        />,
        axisViewportInstance()
      );

      const toggle = screen.getByLabelText("link frequency range");
      const max = screen.getByLabelText(/frequency range max$/);
      expect(max.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  );

  it.each([["loudness"], ["waveform"], ["levelMeter"]])(
    "leaves it off the %s panel, which has no frequency axis",
    (activeTab) => {
      renderWithInstance(
        <PanelSettingsContent
          activeTab={activeTab}
          panelControls={DEFAULT_PANEL_CONTROLS}
          onPanelControlsChange={vi.fn()}
        />,
        axisViewportInstance()
      );

      expect(screen.queryByLabelText("link frequency range")).toBeNull();
    }
  );

  it("reads as linked by default", () => {
    renderWithInstance(
      <PanelSettingsContent
        activeTab="spectrum"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />,
      axisViewportInstance()
    );

    const toggle = screen.getByLabelText("link frequency range");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    hoverForTip(toggle);
    expect(screen.getByText("Unlink Frequency Range").getAttribute("role")).toBe("tooltip");
  });

  it("leaves the group when pressed while linked", () => {
    const instance = axisViewportInstance();
    renderWithInstance(
      <PanelSettingsContent
        activeTab="spectrum"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />,
      instance
    );

    fireEvent.click(screen.getByLabelText("link frequency range"));

    expect(instance.setAxisViewportLinked).toHaveBeenCalledWith("frequency", false);
  });

  it("rejoins when pressed while unlinked", () => {
    const instance = axisViewportInstance({
      axisViewports: { frequency: { min: 200, max: 5000, linked: false } },
    });
    renderWithInstance(
      <PanelSettingsContent
        activeTab="spectrum"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />,
      instance
    );
    const toggle = screen.getByLabelText("link frequency range");

    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    hoverForTip(toggle);
    expect(screen.getByText("Link Frequency Range").getAttribute("role")).toBe("tooltip");
    fireEvent.click(toggle);

    expect(instance.setAxisViewportLinked).toHaveBeenCalledWith("frequency", true);
  });

  it("stays out of the way with no workspace instance behind it", () => {
    // The dock composes its editor from the exported rows, and never mounts this dispatch.
    renderWithInstance(
      <PanelSettingsContent
        activeTab="spectrum"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />,
      { panelControls: DEFAULT_PANEL_CONTROLS, onPanelControlsChange: vi.fn() }
    );

    expect(screen.queryByLabelText("link frequency range")).toBeNull();
  });
});

describe("PanelSettingsContent time link toggle", () => {
  it.each([["loudness"], ["spectrogram"], ["waveform"]])(
    "shows the time membership control in %s settings",
    (activeTab) => {
      const setAxisViewportLinked = vi.fn();
      renderWithInstance(
        <PanelSettingsContent
          activeTab={activeTab}
          panelControls={DEFAULT_PANEL_CONTROLS}
          onPanelControlsChange={vi.fn()}
        />,
        axisViewportInstance({
          axisViewports: { time: { windowSec: 60, offsetSec: 0, linked: true } },
          setAxisViewportLinked,
        })
      );

      const toggle = screen.getByRole("button", { name: "link time range" });
      const end = screen.getByLabelText("time range max");
      expect(end.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(toggle.getAttribute("aria-pressed")).toBe("true");
      hoverForTip(toggle);
      expect(screen.getByText("Unlink Time Range").getAttribute("role")).toBe("tooltip");
      fireEvent.click(toggle);
      expect(setAxisViewportLinked).toHaveBeenCalledWith("time", false);
    }
  );
});

describe("PanelSettingsContent time range row", () => {
  it.each(["right-to-left", "top-to-bottom"])(
    "keeps amplitude before time in %s with one unit per range",
    (waveformOrientation) => {
      const change = vi.fn();
      const controls = {
        ...DEFAULT_PANEL_CONTROLS,
        waveformOrientation,
        waveformAmplitudeRangeDbfs: -12,
      };
      renderWithHistory(
        <PanelSettingsContent
          activeTab="waveform"
          panelControls={controls}
          onPanelControlsChange={change}
        />
      );
      expect(
        screen
          .getByText("Amplitude Range")
          .compareDocumentPosition(screen.getByText("Time Range")) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(screen.queryByLabelText("reset waveform amplitude range")).toBeNull();
      expect(screen.getByText("dBFS")).toBeTruthy();
      expect(screen.getByText("s")).toBeTruthy();
      const amplitude = screen.getByLabelText("waveform amplitude range");
      fireEvent.change(amplitude, { target: { value: "0" } });
      fireEvent.blur(amplitude);
      expect(change).toHaveBeenCalledWith({ ...controls, waveformAmplitudeRangeDbfs: 0 });
    }
  );
  it.each([["loudness"], ["waveform"], ["spectrogram"]])(
    "offers the row on the %s panel, which has a time axis",
    (activeTab) => {
      renderWithHistory(
        <PanelSettingsContent
          activeTab={activeTab}
          panelControls={DEFAULT_PANEL_CONTROLS}
          onPanelControlsChange={vi.fn()}
        />
      );

      expect(screen.getByText("Time Range")).toBeTruthy();
    }
  );

  it.each([["spectrum"], ["stereo-map"], ["levelMeter"], ["vectorscope"]])(
    "leaves it off the %s panel, which has no time axis",
    (activeTab) => {
      renderWithHistory(
        <PanelSettingsContent
          activeTab={activeTab}
          panelControls={DEFAULT_PANEL_CONTROLS}
          onPanelControlsChange={vi.fn()}
          vectorscopeOptions={[{ key: "0:1", label: "1/2" }]}
        />
      );

      expect(screen.queryByText("Time Range")).toBeNull();
    }
  );

  it("reads down from the left in live mode, the way the rail does", () => {
    renderWithHistory(
      <PanelSettingsContent
        activeTab="loudness"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );
    const [min, max] = timeRangeInputs();

    expect(/** @type {HTMLInputElement} */ (min).value).toBe("30");
    expect(/** @type {HTMLInputElement} */ (max).value).toBe("0");
  });

  it("reads up from the left in file mode, the way the rail does", () => {
    renderWithHistory(
      <PanelSettingsContent
        activeTab="loudness"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />,
      historyDataWithViewport({ sourceMode: "file" })
    );
    const [min, max] = timeRangeInputs();

    expect(Number(/** @type {HTMLInputElement} */ (min).value)).toBeLessThan(
      Number(/** @type {HTMLInputElement} */ (max).value)
    );
  });

  it("carries no unit suffix, matching the frequency row", () => {
    renderWithHistory(
      <PanelSettingsContent
        activeTab="loudness"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );
    const [min] = timeRangeInputs();

    expect(/** @type {HTMLInputElement} */ (min).value).toBe("30");
    expect(/** @type {HTMLInputElement} */ (min).value).not.toContain("s");
  });

  it("commits an edit to the shared window and offset", () => {
    const historyData = historyDataWithViewport();
    renderWithHistory(
      <PanelSettingsContent
        activeTab="loudness"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />,
      historyData
    );
    const [min] = timeRangeInputs();

    fireEvent.change(min, { target: { value: "20" } });
    fireEvent.blur(min);

    expect(historyData.setHistoryWindowSec).toHaveBeenCalledWith(20);
    expect(historyData.setHistoryOffsetSec).toHaveBeenCalledWith(0);
  });

  // The row's position is an `ui.order` in the control table like every other row's, so that a
  // tab's order can be read off the table alone. It used to be rendered after the table's output,
  // where no order could reach it.
  it("sorts after the spectrogram's own range row", () => {
    const { container } = renderWithHistory(
      <PanelSettingsContent
        activeTab="spectrogram"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );
    const text = container.textContent;

    expect(text.indexOf("Frequency Range")).toBeGreaterThan(-1);
    expect(text.indexOf("Time Range")).toBeGreaterThan(text.indexOf("Frequency Range"));
  });

  it("stays out of the way when no history context is mounted", () => {
    render(
      <PanelSettingsContent
        activeTab="loudness"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    expect(screen.queryByText("Time Range")).toBeNull();
  });
});

/** @param {{ value?: any, panelChromeData?: any, children: import("react").ReactNode }} props */
function TestPanelDataProviders({ value = {}, panelChromeData = value, children }) {
  return (
    <PanelDataProviders
      frameData={value}
      historyData={value}
      metricsData={value}
      panelChromeData={panelChromeData}
    >
      {children}
    </PanelDataProviders>
  );
}

beforeEach(() => {
  vi.clearAllMocks();

  window.matchMedia = vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));

  class ResizeObserverStub {
    observe() {}
    disconnect() {}
    unobserve() {}
  }

  window.ResizeObserver = ResizeObserverStub;
  globalThis.ResizeObserver = ResizeObserverStub;
});

afterEach(() => {
  localStorage.clear();
});

function WorkspaceStateProbe({ onState }) {
  const { state } = useWorkspaceStore();
  onState(state);
  return null;
}

describe("PanelSettingsContent", () => {
  it("shows Waveform spectral toggles and reveals validated frequency split inputs", () => {
    const onPanelControlsChange = vi.fn();
    const props = {
      activeTab: "waveform",
      panelControls: DEFAULT_PANEL_CONTROLS,
      onPanelControlsChange,
    };
    const { rerender } = render(<PanelSettingsContent {...props} />);

    expect(
      screen.getByRole("switch", { name: "waveform frequency color", checked: false })
    ).toBeTruthy();
    expect(screen.getByRole("switch", { name: "waveform centroid", checked: false })).toBeTruthy();
    expect(screen.queryByLabelText("waveform low mid split")).toBeNull();
    expect(screen.queryByText(/legend/i)).toBeNull();

    fireEvent.click(screen.getByLabelText("waveform frequency color"));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      waveformFrequencyColor: true,
    });

    rerender(
      <PanelSettingsContent
        {...props}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, waveformFrequencyColor: true }}
      />
    );
    const lowMidInput = screen.getByLabelText("waveform low mid split");
    const midHighInput = screen.getByLabelText("waveform mid high split");
    expect(/** @type {HTMLInputElement} */ (lowMidInput).value).toBe("200");
    expect(/** @type {HTMLInputElement} */ (midHighInput).value).toBe("2000");
    expect(screen.getAllByText("Hz")).toHaveLength(2);

    fireEvent.change(lowMidInput, { target: { value: "2500" } });
    fireEvent.keyDown(lowMidInput, { key: "Enter" });
    expect(onPanelControlsChange).toHaveBeenCalledTimes(1);
    expect(/** @type {HTMLInputElement} */ (lowMidInput).value).toBe("200");

    fireEvent.change(lowMidInput, { target: { value: "320" } });
    fireEvent.keyDown(lowMidInput, { key: "Enter" });
    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      waveformFrequencyColor: true,
      waveformLowMidSplitHz: 320,
    });
  });

  it.each(["peak", "rms", "momentary", "shortTerm"])(
    "offers dynamics only in Peak (%s)",
    (mode) => {
      render(
        <PanelSettingsContent
          activeTab="levelMeter"
          panelControls={{ ...DEFAULT_PANEL_CONTROLS, levelMeterMode: mode }}
          onPanelControlsChange={vi.fn()}
        />
      );
      for (const label of ["release", "max hold"]) {
        expect(Boolean(screen.queryByRole("combobox", { name: label }))).toBe(mode === "peak");
      }
    }
  );

  it("renders Level Meter mode as a labeled settings row and updates mode", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    expect(screen.getByText("Mode")).toBeTruthy();
    const modeButton = screen.getByLabelText("level meter mode");
    const modeRow = screen.getByText("Mode").parentElement;
    expect(modeButton).toBeTruthy();

    expect(modeButton.textContent).not.toContain("Edit");

    expect(screen.getByText("Peak")).toBeTruthy();

    expect(screen.getByRole("combobox", { name: "level meter mode" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "level meter mode" }), {
      key: "ArrowDown",
    });

    expect(modeButton.textContent).not.toContain("Hide");
    const peakOption = screen.getByRole("option", { name: "Peak" });
    expect(peakOption.getAttribute("data-state")).toBe("checked");
    expect(screen.getByRole("option", { name: "RMS" })).toBeTruthy();
    const momentaryOption = screen.getByRole("option", { name: "Momentary" });
    expect(modeRow?.contains(momentaryOption)).toBe(false);
    expect(momentaryOption.getAttribute("data-slot")).toBe("select-item");
    fireEvent.click(momentaryOption);

    expect(onPanelControlsChange).toHaveBeenCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      levelMeterMode: "momentary",
    });
  });

  it("edits the Peak thresholds as one ordered pair", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, levelMeterBarColors: "levelZones" }}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    expect(screen.getByText("Warning / Critical")).toBeTruthy();
    expect(screen.queryByLabelText("level meter rms thresholds warning")).toBeNull();
    const warning = screen.getByLabelText("level meter peak thresholds warning");
    expect(/** @type {HTMLInputElement} */ (warning).value).toBe("-6");
    expect(
      /** @type {HTMLInputElement} */ (
        screen.getByLabelText("level meter peak thresholds critical")
      ).value
    ).toBe("-1");

    fireEvent.change(warning, { target: { value: "-12" } });
    fireEvent.keyDown(warning, { key: "Enter" });
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ levelMeterPeakWarningDb: -12, levelMeterPeakCriticalDb: -1 })
    );
  });

  it("refuses a warning threshold above critical", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, levelMeterBarColors: "levelZones" }}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    const warning = screen.getByLabelText("level meter peak thresholds warning");
    fireEvent.change(warning, { target: { value: "0" } });
    fireEvent.keyDown(warning, { key: "Enter" });
    expect(onPanelControlsChange).not.toHaveBeenCalled();
    expect(/** @type {HTMLInputElement} */ (warning).value).toBe("-6");
  });

  it("refuses a critical threshold below warning", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, levelMeterBarColors: "levelZones" }}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    const critical = screen.getByLabelText("level meter peak thresholds critical");
    fireEvent.change(critical, { target: { value: "-10" } });
    fireEvent.keyDown(critical, { key: "Enter" });
    expect(onPanelControlsChange).not.toHaveBeenCalled();
    expect(/** @type {HTMLInputElement} */ (critical).value).toBe("-1");
  });

  it("accepts equal warning and critical", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, levelMeterBarColors: "levelZones" }}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    const critical = screen.getByLabelText("level meter peak thresholds critical");
    fireEvent.change(critical, { target: { value: "-6" } });
    fireEvent.keyDown(critical, { key: "Enter" });
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ levelMeterPeakWarningDb: -6, levelMeterPeakCriticalDb: -6 })
    );
  });

  it("shows the RMS thresholds in RMS mode and none in loudness modes", () => {
    const { rerender } = render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{
          ...DEFAULT_PANEL_CONTROLS,
          levelMeterBarColors: "levelZones",
          levelMeterMode: "rms",
        }}
        onPanelControlsChange={vi.fn()}
      />
    );
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("level meter rms thresholds warning"))
        .value
    ).toBe("-18");

    rerender(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{
          ...DEFAULT_PANEL_CONTROLS,
          levelMeterBarColors: "levelZones",
          levelMeterMode: "momentary",
        }}
        onPanelControlsChange={vi.fn()}
      />
    );
    expect(screen.queryByText("Warning / Critical")).toBeNull();
  });

  it("hides Warning / Critical under Gradient and switches Bar Colors", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    expect(screen.queryByText("Warning / Critical")).toBeNull();
    fireEvent.click(screen.getByLabelText("level meter bar colors"));
    fireEvent.click(screen.getByRole("option", { name: "Level Zones" }));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ levelMeterBarColors: "levelZones" })
    );
  });

  it.each(["peak", "rms", "momentary", "shortTerm"])(
    "starts %s with Live and Axis Marker Off and offers mode-specific choices",
    (mode) => {
      const onPanelControlsChange = vi.fn();
      render(
        <PanelSettingsContent
          activeTab="levelMeter"
          panelControls={{ ...DEFAULT_PANEL_CONTROLS, levelMeterMode: mode }}
          onPanelControlsChange={onPanelControlsChange}
        />
      );
      const readout = screen.getByRole("combobox", { name: "readout" });
      const marker = screen.getByRole("combobox", { name: "axis marker" });
      expect(readout.textContent).toBe("Live");
      expect(marker.textContent).toBe("Off");

      fireEvent.click(readout);
      const options = screen.getAllByRole("option").map((n) => n.textContent);
      expect(options).toEqual(
        mode === "peak"
          ? ["Live", "Sample Peak Max", "True Peak Max", "Playback Max"]
          : ["Live", "Playback Max"]
      );
      expect(Boolean(screen.queryByRole("option", { name: "True Peak Max" }))).toBe(
        mode === "peak"
      );
      fireEvent.click(screen.getByRole("option", { name: "Playback Max" }));
      expect(onPanelControlsChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ levelMeterReadoutByMode: { [mode]: "playbackMax" } })
      );

      fireEvent.click(marker);
      expect(Boolean(screen.queryByRole("option", { name: "TP Max" }))).toBe(mode === "peak");
      fireEvent.click(screen.getByRole("option", { name: "Readout" }));
      expect(onPanelControlsChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ levelMeterAxisMarkerByMode: { [mode]: "readout" } })
      );
    }
  );

  it("renders RMS on the dBFS range", () => {
    render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, levelMeterMode: "rms" }}
        onPanelControlsChange={vi.fn()}
      />
    );
    expect(screen.getByLabelText("level meter range max").parentElement.textContent).toContain(
      "dBFS"
    );
    expect(screen.getByLabelText("level meter range min").getAttribute("value")).toBe("-60");
    expect(screen.getByLabelText("level meter range max").getAttribute("value")).toBe("3");
  });

  // Same reason as the spectrogram's Time Range row: the range sits in the control table so its
  // position is an `ui.order`, not an accident of being rendered after the table's output.
  it("sorts the Level Meter range after the readout controls", () => {
    const { container } = render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, levelMeterMode: "peak" }}
        onPanelControlsChange={vi.fn()}
      />
    );
    const text = container.textContent;

    expect(text.indexOf("Axis Marker")).toBeGreaterThan(-1);
    expect(text.indexOf("Level Range")).toBeGreaterThan(text.indexOf("Axis Marker"));
  });

  it("commits the RMS range to the level keys the Level Meter panel reads", () => {
    // RMS reads the Peak-family range, so it has to write that same pair. Committing to the
    // loudness pair instead left the edit invisible on the meter and quietly moved the range
    // Momentary and Short-term use.
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, levelMeterMode: "rms" }}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    fireEvent.change(screen.getByLabelText("level meter range min"), {
      target: { value: "-40" },
    });
    fireEvent.blur(screen.getByLabelText("level meter range min"));

    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      levelMeterMode: "rms",
      levelMeterYMinDb: -40,
      levelMeterYMaxDb: 3,
    });
  });

  it("commits the Level Meter range for the active mode", () => {
    const onPanelControlsChange = vi.fn();
    const { rerender } = render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("level meter range min")).value
    ).toBe("-60");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("level meter range max")).value
    ).toBe("3");
    fireEvent.change(screen.getByLabelText("level meter range min"), {
      target: { value: "-48" },
    });
    fireEvent.change(screen.getByLabelText("level meter range max"), {
      target: { value: "0" },
    });
    fireEvent.blur(screen.getByLabelText("level meter range max"));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      levelMeterYMinDb: -48,
      levelMeterYMaxDb: 0,
    });

    rerender(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{
          ...DEFAULT_PANEL_CONTROLS,
          levelMeterMode: "rms",
          levelMeterYMinDb: -48,
          levelMeterYMaxDb: 0,
        }}
        onPanelControlsChange={onPanelControlsChange}
      />
    );
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("level meter range min")).value
    ).toBe("-48");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("level meter range max")).value
    ).toBe("0");

    rerender(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, levelMeterMode: "momentary" }}
        onPanelControlsChange={onPanelControlsChange}
      />
    );
    expect(screen.getByLabelText("level meter range max").parentElement.textContent).toContain(
      "LUFS"
    );
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("level meter range min")).value
    ).toBe("-64");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("level meter range max")).value
    ).toBe("0");
    fireEvent.change(screen.getByLabelText("level meter range min"), {
      target: { value: "-48" },
    });
    fireEvent.change(screen.getByLabelText("level meter range max"), {
      target: { value: "-6" },
    });
    fireEvent.blur(screen.getByLabelText("level meter range max"));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      levelMeterMode: "momentary",
      loudnessYMinDb: -48,
      loudnessYMaxDb: -6,
    });
  });

  it("selects Short-term from the Level Meter mode chip", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, levelMeterMode: "momentary" }}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    fireEvent.keyDown(screen.getByRole("combobox", { name: "level meter mode" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("option", { name: "Short-term" }));

    expect(onPanelControlsChange).toHaveBeenCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      levelMeterMode: "shortTerm",
    });
  });

  it("does not render channel controls below multichannel for spectrum channelCount 2", () => {
    render(
      <PanelSettingsContent
        activeTab="spectrum"
        channelCount={2}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    expect(screen.queryByLabelText("spectrum channel")).toBeNull();
  });

  it("renders spectrum label for Spectrum and Spectrogram", () => {
    for (const activeTab of ["spectrum", "spectrogram"]) {
      const { unmount } = render(
        <PanelSettingsContent
          activeTab={activeTab}
          channelCount={6}
          spectrumOptions={[{ key: "s-2", label: "C", sel: { type: "single", ch: 2 } }]}
          panelControls={{ ...DEFAULT_PANEL_CONTROLS, spectrumChannel: { type: "single", ch: 2 } }}
          onPanelControlsChange={vi.fn()}
        />
      );

      expect(screen.getByLabelText(`${activeTab} channel`)).toBeTruthy();
      expect(screen.getByText("C")).toBeTruthy();
      unmount();
    }
  });

  it("shows the panel's own channel label, not the global display label, per instance", () => {
    // Reproduces the multichannel bug: a second Spectrogram panel selects C, but the global
    // (first-panel) display label is still L+R. The chip must reflect this panel's own selection.
    render(
      <PanelSettingsContent
        activeTab="spectrogram"
        channelCount={6}
        spectrumOptions={[
          { key: "p-0-1", label: "L+R", sel: { type: "pair", x: 0, y: 1 } },
          { key: "s-2", label: "C", sel: { type: "single", ch: 2 } },
        ]}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, spectrumChannel: { type: "single", ch: 2 } }}
        onPanelControlsChange={vi.fn()}
      />
    );

    expect(screen.getByText("C")).toBeTruthy();
    expect(screen.queryByText("L+R")).toBeNull();
  });

  it("commits the selected vectorscope pair", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="vectorscope"
        channelCount={6}
        vectorscopeOptions={[
          { key: "0-1", label: "L/R", x: 0, y: 1 },
          { key: "0-2", label: "L/C", x: 0, y: 2 },
        ]}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    fireEvent.keyDown(screen.getByRole("combobox", { name: "vectorscope channel" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("option", { name: "L/C" }));

    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ vectorscopePair: { x: 0, y: 2 } })
    );
  });

  it("updates vectorscope mode and only shows Max Hold for Polar Level", () => {
    const onPanelControlsChange = vi.fn();
    const props = {
      activeTab: "vectorscope",
      channelCount: 2,
      vectorscopeOptions: [{ key: "0-1", label: "L/R", x: 0, y: 1 }],
      panelControls: DEFAULT_PANEL_CONTROLS,
      onPanelControlsChange,
    };
    const { rerender } = render(<PanelSettingsContent {...props} />);

    expect(screen.getByText("Mode")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "vectorscope polar level max hold" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "vectorscope mode" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("option", { name: "Polar Level" }));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ vectorscopeMode: "polarLevel" })
    );

    rerender(
      <PanelSettingsContent
        {...props}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, vectorscopeMode: "polarLevel" }}
      />
    );
    fireEvent.keyDown(screen.getByRole("combobox", { name: "vectorscope polar level max hold" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("option", { name: "Hold" }));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ vectorscopePolarLevelMaxHold: "hold" })
    );
  });

  it("shows live Persistence only for Polar Sample", () => {
    const onPanelControlsChange = vi.fn();
    const props = {
      activeTab: "vectorscope",
      channelCount: 2,
      vectorscopeOptions: [{ key: "0-1", label: "L/R", x: 0, y: 1 }],
      onPanelControlsChange,
    };
    const { rerender } = render(
      <PanelSettingsContent {...props} panelControls={DEFAULT_PANEL_CONTROLS} />
    );

    expect(screen.queryByLabelText("vectorscope polar sample persistence")).toBeNull();

    rerender(
      <PanelSettingsContent
        {...props}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, vectorscopeMode: "polarSample" }}
      />
    );
    const persistence = screen.getByLabelText("vectorscope polar sample persistence");
    expect(/** @type {HTMLInputElement} */ (persistence).value).toBe("400");
    fireEvent.change(persistence, { target: { value: "650" } });
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ vectorscopePolarSamplePersistenceMs: 650 })
    );

    rerender(
      <PanelSettingsContent
        {...props}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, vectorscopeMode: "polarLevel" }}
      />
    );
    expect(screen.queryByLabelText("vectorscope polar sample persistence")).toBeNull();
  });

  it("orders vectorscope Mode before Channel pair before Max Hold", () => {
    const { container } = render(
      <PanelSettingsContent
        activeTab="vectorscope"
        channelCount={2}
        vectorscopeOptions={[{ key: "0-1", label: "L/R", x: 0, y: 1 }]}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, vectorscopeMode: "polarLevel" }}
        onPanelControlsChange={vi.fn()}
      />
    );

    const text = container.textContent;
    expect(text.indexOf("Mode")).toBeLessThan(text.indexOf("Channel Pair"));
    expect(text.indexOf("Channel Pair")).toBeLessThan(text.indexOf("Max Hold"));
  });

  it("keeps vectorscope channel groups in one floating menu", () => {
    render(
      <PanelSettingsContent
        activeTab="vectorscope"
        channelCount={6}
        vectorscopeOptions={[
          { key: "0-1", label: "L/R", x: 0, y: 1, group: "Common" },
          { key: "0-2", label: "L/C", x: 0, y: 2, group: "Common" },
          { key: "0-3", label: "L/LFE", x: 0, y: 3, group: "All pairs" },
        ]}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    fireEvent.keyDown(screen.getByRole("combobox", { name: "vectorscope channel" }), {
      key: "ArrowDown",
    });

    expect(screen.getByRole("option", { name: "L/C" })).toBeTruthy();
    expect(screen.getByText("All pairs")).toBeTruthy();

    expect(screen.getByRole("option", { name: "L/LFE" })).toBeTruthy();
  });

  it("does not show removed vectorscope display switches", () => {
    render(
      <PanelSettingsContent
        activeTab="vectorscope"
        channelCount={2}
        vectorscopeOptions={[{ key: "0-1", label: "L/R", x: 0, y: 1 }]}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    expect(screen.queryByRole("switch", { name: "vectorscope trace hold" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "vectorscope m/s energy" })).toBeNull();
  });

  it("updates stereo map mode, channel pair, hold, speed, and smoothing", () => {
    const onPanelControlsChange = vi.fn();
    const props = {
      activeTab: "stereo-map",
      stereoMapPairOptions: [
        { key: "0-1", label: "L/R", x: 0, y: 1 },
        { key: "0-2", label: "L/C", x: 0, y: 2 },
      ],
      stereoMapPairDisplayLabel: "L/R",
      panelControls: DEFAULT_PANEL_CONTROLS,
      onPanelControlsChange,
    };
    render(<PanelSettingsContent {...props} />);

    fireEvent.keyDown(screen.getByRole("combobox", { name: "stereo map mode" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("option", { name: "Correlation" }));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ stereoMapMode: "correlation" })
    );

    fireEvent.keyDown(screen.getByRole("combobox", { name: "stereo map channel" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("option", { name: "L/C" }));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ stereoMapPair: { x: 0, y: 2 } })
    );

    fireEvent.keyDown(screen.getByRole("combobox", { name: "stereo map max hold" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("option", { name: "Hold" }));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ stereoMapMaxHold: "hold" })
    );

    fireEvent.keyDown(screen.getByRole("combobox", { name: "stereo map octave smoothing" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("option", { name: "1/3 oct" }));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ stereoMapOctaveSmoothing: "1/3" })
    );
  });

  it("commits the stereo map speed on release, not on every change", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="stereo-map"
        stereoMapPairOptions={[{ key: "0-1", label: "L/R", x: 0, y: 1 }]}
        stereoMapPairDisplayLabel="L/R"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    // Speed is part of the Stereo Map analysis request key. A drag that committed every
    // intermediate value would mint a request key per step, and every abandoned key keeps a whole
    // history slab alive for the rest of the session.
    const speed = screen.getByLabelText("stereo map speed");
    fireEvent.change(speed, { target: { value: "70" } });
    expect(onPanelControlsChange).not.toHaveBeenCalled();

    fireEvent.pointerUp(speed);
    expect(onPanelControlsChange).toHaveBeenCalledTimes(1);
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ stereoMapSpeedPercent: 70 })
    );
  });

  it("commits the stereo map speed when the pointer gesture is cancelled", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="stereo-map"
        stereoMapPairOptions={[{ key: "0-1", label: "L/R", x: 0, y: 1 }]}
        stereoMapPairDisplayLabel="L/R"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    const speed = screen.getByLabelText("stereo map speed");
    fireEvent.change(speed, { target: { value: "70" } });
    expect(onPanelControlsChange).not.toHaveBeenCalled();

    fireEvent.pointerCancel(speed);
    expect(onPanelControlsChange).toHaveBeenCalledTimes(1);
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ stereoMapSpeedPercent: 70 })
    );
  });

  it("updates Stereo Map Energy Fade Strength live because it is display-only", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="stereo-map"
        stereoMapPairOptions={[{ key: "0-1", label: "L/R", x: 0, y: 1 }]}
        stereoMapPairDisplayLabel="L/R"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    const fade = screen.getByLabelText("stereo map energy fade strength");
    expect(/** @type {HTMLInputElement} */ (fade).value).toBe("75");
    fireEvent.change(fade, { target: { value: "60" } });
    expect(onPanelControlsChange).toHaveBeenCalledTimes(1);
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ stereoMapEnergyFadePercent: 60 })
    );
  });

  it("shows Color Blend only in Position and updates it live", () => {
    const onPanelControlsChange = vi.fn();
    const props = {
      activeTab: "stereo-map",
      stereoMapPairOptions: [{ key: "0-1", label: "L/R", x: 0, y: 1 }],
      stereoMapPairDisplayLabel: "L/R",
      onPanelControlsChange,
    };
    const { rerender } = render(
      <PanelSettingsContent {...props} panelControls={DEFAULT_PANEL_CONTROLS} />
    );

    const blend = screen.getByLabelText("stereo map color blend");
    expect(/** @type {HTMLInputElement} */ (blend).value).toBe("50");
    fireEvent.change(blend, { target: { value: "30" } });
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ stereoMapColorBlendPercent: 30 })
    );

    rerender(
      <PanelSettingsContent
        {...props}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, stereoMapMode: "correlation" }}
      />
    );
    expect(screen.queryByLabelText("stereo map color blend")).toBeNull();
    expect(screen.getByLabelText("stereo map energy fade strength")).toBeTruthy();
  });

  it("commits the stereo map speed on keyboard release", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="stereo-map"
        stereoMapPairOptions={[{ key: "0-1", label: "L/R", x: 0, y: 1 }]}
        stereoMapPairDisplayLabel="L/R"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    // Holding an arrow key auto-repeats change events and fires one keyup at the end, so a
    // keyboard adjustment commits once -- the pointer path is not the only way to reach a slider.
    const speed = screen.getByLabelText("stereo map speed");
    fireEvent.change(speed, { target: { value: "51" } });
    fireEvent.change(speed, { target: { value: "52" } });
    expect(onPanelControlsChange).not.toHaveBeenCalled();

    fireEvent.keyUp(speed);
    expect(onPanelControlsChange).toHaveBeenCalledTimes(1);
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ stereoMapSpeedPercent: 52 })
    );
  });

  it("orders stereo map Mode first and Grid last before the ranges, as the other panels do", () => {
    const { container } = render(
      <PanelSettingsContent
        activeTab="stereo-map"
        stereoMapPairOptions={[{ key: "0-1", label: "L/R", x: 0, y: 1 }]}
        stereoMapPairDisplayLabel="L/R"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    const text = container.textContent;
    expect(text.indexOf("Mode")).toBeLessThan(text.indexOf("Channel Pair"));
    expect(text.indexOf("Channel Pair")).toBeLessThan(text.indexOf("Max Hold"));
    expect(text.indexOf("Max Hold")).toBeLessThan(text.indexOf("Speed"));
    expect(text.indexOf("Color Blend")).toBeLessThan(text.indexOf("Grid"));
    expect(text.indexOf("Grid")).toBeLessThan(text.indexOf("Frequency Range"));
    expect(text.indexOf("Speed")).toBeLessThan(text.indexOf("Smoothing"));
    expect(text.indexOf("Smoothing")).toBeLessThan(text.indexOf("Frequency Range"));
  });

  it.each(["position", "correlation", "monoLossDb", "msRatioDb"])(
    "stores one Stereo Map Grid switch whatever the mode: %s",
    (stereoMapMode) => {
      const onPanelControlsChange = vi.fn();
      render(
        <PanelSettingsContent
          activeTab="stereo-map"
          panelControls={{
            ...DEFAULT_PANEL_CONTROLS,
            stereoMapMode: /** @type {typeof DEFAULT_PANEL_CONTROLS.stereoMapMode} */ (
              stereoMapMode
            ),
          }}
          onPanelControlsChange={onPanelControlsChange}
        />
      );

      const grid = screen.getByRole("switch", { name: "stereo map grid" });
      expect(/** @type {HTMLInputElement} */ (grid).checked).toBe(false);
      fireEvent.click(grid);
      expect(onPanelControlsChange).toHaveBeenCalledWith({
        ...DEFAULT_PANEL_CONTROLS,
        stereoMapMode,
        stereoMapGrid: true,
      });
    }
  );

  it("shows a Level Range only for Mono Loss and M/S Ratio, with Mono Loss pinned at 0 dB", () => {
    const { rerender, container } = render(
      <PanelSettingsContent
        activeTab="stereo-map"
        panelControls={{
          ...DEFAULT_PANEL_CONTROLS,
          stereoMapMode: "position",
        }}
        onPanelControlsChange={vi.fn()}
      />
    );
    expect(container.textContent).not.toContain("Level Range");

    rerender(
      <PanelSettingsContent
        activeTab="stereo-map"
        panelControls={{
          ...DEFAULT_PANEL_CONTROLS,
          stereoMapMode: "monoLossDb",
          stereoMapMonoLossYMinDb: -24,
        }}
        onPanelControlsChange={vi.fn()}
      />
    );
    expect(container.textContent.indexOf("Level Range")).toBeLessThan(
      container.textContent.indexOf("Frequency Range")
    );
    expect(
      /** @type {HTMLInputElement} */ (
        screen.getByLabelText("stereo map mono loss level range min")
      ).value
    ).toBe("-24");
    expect(
      /** @type {HTMLInputElement} */ (
        screen.getByLabelText("stereo map mono loss level range max")
      ).value
    ).toBe("0");

    rerender(
      <PanelSettingsContent
        activeTab="stereo-map"
        panelControls={{
          ...DEFAULT_PANEL_CONTROLS,
          stereoMapMode: "msRatioDb",
          stereoMapMsRatioYMinDb: -48,
          stereoMapMsRatioYMaxDb: 24,
        }}
        onPanelControlsChange={vi.fn()}
      />
    );
    expect(container.textContent.indexOf("Level Range")).toBeLessThan(
      container.textContent.indexOf("Frequency Range")
    );
    expect(
      /** @type {HTMLInputElement} */ (
        screen.getByLabelText("stereo map m/s ratio level range min")
      ).value
    ).toBe("-48");
    expect(
      /** @type {HTMLInputElement} */ (
        screen.getByLabelText("stereo map m/s ratio level range max")
      ).value
    ).toBe("24");
  });

  it("names a stored spectrum channel the source lacks instead of the fallback", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="spectrum"
        channelCount={2}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={{
          ...DEFAULT_PANEL_CONTROLS,
          spectrumChannel: { type: "pair", x: 4, y: 5 },
        }}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    // Shown even on two channels, where the row is otherwise hidden: the request is kept.
    const channel = screen.getByRole("combobox", { name: "spectrum channel" });
    expect(channel.textContent).toContain("Ch 5+Ch 6 (Unavailable)");

    // Changing something else writes the stored request back, never the fallback.
    fireEvent.keyDown(screen.getByRole("combobox", { name: "spectrum view" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getAllByRole("option").at(-1));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ spectrumChannel: { type: "pair", x: 4, y: 5 } })
    );
  });

  it("names a stored vectorscope pair the source lacks, and replaces it when another is chosen", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="vectorscope"
        channelCount={6}
        vectorscopeOptions={[
          { key: "0-1", label: "L/R", x: 0, y: 1 },
          { key: "0-2", label: "L/C", x: 0, y: 2 },
        ]}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, vectorscopePair: { x: 9, y: 10 } }}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    const channel = screen.getByRole("combobox", { name: "vectorscope channel" });
    expect(channel.textContent).toContain("Ch 10/Ch 11 (Unavailable)");

    fireEvent.keyDown(channel, { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: "L/C" }));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ vectorscopePair: { x: 0, y: 2 } })
    );
  });

  it("does not call a stored pair unavailable before the channel count is known", () => {
    render(
      <PanelSettingsContent
        activeTab="vectorscope"
        channelCount={0}
        vectorscopeOptions={[{ key: "0-1", label: "L/R", x: 0, y: 1 }]}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, vectorscopePair: { x: 4, y: 5 } }}
        onPanelControlsChange={vi.fn()}
      />
    );

    const label = screen.getByRole("combobox", { name: "vectorscope channel" }).textContent;
    expect(label).toContain("Ch 5/Ch 6");
    expect(label).not.toContain("Unavailable");
  });

  it("renders Stats metrics as an inline labeled detail and toggles stat ids", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="stats"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    expect(screen.getByText("Metrics")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Configure metrics" })).toBeNull();
    expect(screen.getByText("8 visible")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit metrics" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Momentary" }));

    expect(onPanelControlsChange).toHaveBeenCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      statsVisibleIds: [
        "shortTerm",
        "integrated",
        "momentaryMax",
        "shortTermMax",
        "lra",
        "psr",
        "plr",
      ],
    });
  });

  it("offers no VAD selector, since the detector is a global setting", () => {
    render(
      <PanelSettingsContent
        activeTab="stats"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    expect(screen.getByText("Metrics")).toBeTruthy();
    expect(screen.queryByText("VAD")).toBeNull();
    expect(screen.queryByRole("button", { name: "dialogue vad" })).toBeNull();
  });

  it("offers no reference editor, since the active Loudness Profile owns that value", () => {
    render(
      <PanelSettingsContent
        activeTab="loudness"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    expect(screen.queryByLabelText("Loudness reference")).toBeNull();
    expect(screen.queryByText("Ref")).toBeNull();
    // Layers, including the `ref` toggle, stay here.
    expect(screen.getByText("Layers")).toBeTruthy();
  });

  it("shows Loudness Grid off by default and persists the toggle", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="loudness"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    const grid = screen.getByRole("switch", { name: "loudness grid" });
    expect(/** @type {HTMLInputElement} */ (grid).checked).toBe(false);
    fireEvent.click(grid);
    expect(onPanelControlsChange).toHaveBeenCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      loudnessGrid: true,
    });
  });

  it("renders Loudness layers as an inline labeled detail and toggles layer ids", () => {
    settingsStore.patch({ loudnessProfiles: { active: "off", profiles: [TEST_PROFILE] } });
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="loudness"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    expect(screen.queryByText("Loudness")).toBeNull();
    expect(screen.getByText("Layers")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Configure layers" })).toBeNull();
    const editButton = screen.getByRole("button", { name: "Edit layers" });
    // Off, so `ref` is not offered and must not be counted.
    expect(editButton.textContent).toContain("2 visible");
    fireEvent.click(editButton);
    const momentaryRow = screen.getByRole("checkbox", { name: "Momentary" });
    expect(momentaryRow.getAttribute("data-settings-option-row")).toBe("true");

    fireEvent.click(screen.getByRole("checkbox", { name: "Momentary" }));

    expect(onPanelControlsChange).toHaveBeenCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      loudnessHistoryVisibleLayerIds: ["shortTerm", "ref"],
    });
  });

  it("counts only the layers it actually offers", () => {
    // Off filters `ref` out of the list; a summary that still counts it says "3 visible" over a
    // list of two, and the user has no way to find the third.
    settingsStore.patch({ loudnessProfiles: { active: "off", profiles: [TEST_PROFILE] } });
    render(
      <PanelSettingsContent
        activeTab="loudness"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    const editButton = screen.getByRole("button", { name: "Edit layers" });
    expect(editButton.textContent).toContain("2 visible");
    fireEvent.click(editButton);
    expect(screen.queryByRole("checkbox", { name: "Reference" })).toBeNull();
    expect(screen.getAllByRole("checkbox").length).toBe(2);
  });

  it("counts the ref layer once a profile supplies a reference", () => {
    settingsStore.patch({
      loudnessProfiles: {
        active: profileSelectionId(TEST_PROFILE.id),
        profiles: [TEST_PROFILE],
      },
    });
    render(
      <PanelSettingsContent
        activeTab="loudness"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    const editButton = screen.getByRole("button", { name: "Edit layers" });
    expect(editButton.textContent).toContain("3 visible");
    fireEvent.click(editButton);
    expect(screen.getByRole("checkbox", { name: "Reference" })).toBeTruthy();
  });

  it("commits Loudness range changes", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="loudness"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    expect(
      screen.getByText("Layers").compareDocumentPosition(screen.getByText("Loudness Range")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("loudness range min")).value
    ).toBe("-64");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("loudness range max")).value
    ).toBe("0");
    fireEvent.change(screen.getByLabelText("loudness range min"), {
      target: { value: "-48" },
    });
    fireEvent.change(screen.getByLabelText("loudness range max"), {
      target: { value: "-12" },
    });
    fireEvent.blur(screen.getByLabelText("loudness range max"));

    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      loudnessYMinDb: -48,
      loudnessYMaxDb: -12,
    });
  });

  it("renders stat rows in statsOrder", () => {
    render(
      <PanelSettingsContent
        activeTab="stats"
        panelControls={{
          ...DEFAULT_PANEL_CONTROLS,
          statsOrder: ["psr", "momentary", "integrated"],
        }}
        onPanelControlsChange={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit metrics" }));
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes[0].getAttribute("data-settings-option-row")).toBe("true");

    expect(checkboxes.slice(0, 3).map((c) => c.textContent)).toEqual([
      "Short-term Dynamics",
      "Momentary",
      "Integrated",
    ]);
  });

  it("shows the view toggle for a stereo spectrum panel", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="spectrum"
        channelCount={2}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );
    expect(screen.getByText("View")).toBeTruthy();
    expect(screen.getByLabelText("spectrum view")).toBeTruthy();

    expect(screen.getByRole("combobox", { name: "spectrum view" })).toBeTruthy();

    fireEvent.keyDown(screen.getByRole("combobox", { name: "spectrum view" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("option", { name: "M / S" }));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ spectrumView: "ms" })
    );
  });

  it("shows Spectrum Grid off by default after Smoothing and persists the toggle", () => {
    const onPanelControlsChange = vi.fn();
    const { container } = render(
      <PanelSettingsContent
        activeTab="spectrum"
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    const grid = screen.getByRole("switch", { name: "spectrum grid" });
    expect(/** @type {HTMLInputElement} */ (grid).checked).toBe(false);
    expect(container.textContent.indexOf("Smoothing")).toBeLessThan(
      container.textContent.indexOf("Grid")
    );
    fireEvent.click(grid);
    expect(onPanelControlsChange).toHaveBeenCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      spectrumGrid: true,
    });
  });

  it("renders spectrum curve legend inside the view chip", () => {
    render(
      <PanelSettingsContent
        activeTab="spectrum"
        channelCount={2}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        spectrumViewLegend={[
          { token: "primary", label: "M" },
          { token: "secondary", label: "S" },
        ]}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, spectrumView: "ms" }}
        onPanelControlsChange={vi.fn()}
      />
    );

    const viewChip = screen.getByLabelText("spectrum view");
    expect(viewChip.contains(screen.getByText("M"))).toBe(true);
    expect(viewChip.contains(screen.getByText("S"))).toBe(true);
  });

  it("hides the view toggle when a single channel is selected", () => {
    render(
      <PanelSettingsContent
        activeTab="spectrum"
        channelCount={6}
        spectrumOptions={[{ key: "s-2", label: "C", sel: { type: "single", ch: 2 } }]}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, spectrumChannel: { type: "single", ch: 2 } }}
        onPanelControlsChange={vi.fn()}
      />
    );
    expect(screen.queryByLabelText("spectrum view")).toBeNull();
  });

  it("hides the view toggle on the spectrogram tab (single heatmap can't overlay)", () => {
    render(
      <PanelSettingsContent
        activeTab="spectrogram"
        channelCount={6}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );
    expect(screen.queryByLabelText("spectrum view")).toBeNull();
    // channel dropdown still available on the spectrogram tab
    expect(screen.getByLabelText("spectrogram channel")).toBeTruthy();
  });

  it("shows Max as one mode on spectrum, reflecting and changing the selection", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="spectrum"
        channelCount={2}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, spectrumMaxHold: "decay" }}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    const trigger = screen.getByLabelText("spectrum max hold");
    expect(trigger.textContent).toContain("Decay");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("option", { name: "Hold" }));

    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ spectrumMaxHold: "hold" })
    );
  });

  it("shows compact spectrum display controls after Max Hold", () => {
    render(
      <PanelSettingsContent
        activeTab="spectrum"
        channelCount={2}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    const peak = screen.getByText("Max Hold");
    const markers = screen.getByText("Peak Markers");
    expect(
      screen.getByText("Smoothing").compareDocumentPosition(markers) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      markers.compareDocumentPosition(screen.getByText("Grid")) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    const speed = screen.getByText("Speed");
    const tilt = screen.getByText("Tilt");
    const smoothing = screen.getByText("Smoothing");
    const xRange = screen.getByText("Frequency Range");
    const yRange = screen.getByText("Level Range");
    expect(peak.compareDocumentPosition(speed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(speed.compareDocumentPosition(tilt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tilt.compareDocumentPosition(smoothing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      smoothing.compareDocumentPosition(xRange) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(yRange.compareDocumentPosition(xRange) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const speedSlider = screen.getByLabelText("spectrum speed");
    const tiltSlider = screen.getByLabelText("spectrum tilt");
    expect(speedSlider).toBeTruthy();
    expect(tiltSlider).toBeTruthy();

    expect(speedSlider.style.getPropertyValue("--range-pct")).toBe("25%");

    expect(tiltSlider.style.getPropertyValue("--range-pct")).toBe("50%");
    // Speed is a slider (time axis), Smoothing is a choice list (frequency axis). Confusing the
    // two is what this whole control layout exists to prevent, so pin that they stay distinct.
    expect(screen.getByLabelText("spectrum octave smoothing")).toBeTruthy();
    expect(screen.queryByLabelText("spectrum octave smoothing").tagName).not.toBe("INPUT");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrum frequency range min")).value
    ).toBe("20");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrum frequency range max")).value
    ).toBe("20000");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrum level range min")).value
    ).toBe("-96");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrum level range max")).value
    ).toBe("-12");
    expect(
      screen.getByLabelText("spectrum frequency range max").parentElement.textContent
    ).toContain("Hz");
    expect(screen.getByLabelText("spectrum level range max").parentElement.textContent).toMatch(
      /dB$/
    );
    expect(screen.getByLabelText("spectrum level range min").getAttribute("type")).toBe("text");
    expect(screen.getByLabelText("spectrum level range max").getAttribute("type")).toBe("text");
    expect(screen.getByLabelText("spectrum level range max").style.width).toBe("calc(4ch + 18px)");
    expect(screen.queryByText("50%")).toBeNull();
    expect(screen.queryByText("4.50 dB/oct")).toBeNull();
    expect(screen.queryByText("-12 dB")).toBeNull();
    expect(screen.queryByText("-96 dB")).toBeNull();
    expect(screen.queryByText("Speed: 50%")).toBeNull();
    expect(screen.queryByText("Tilt: 4.50 dB/oct")).toBeNull();
  });

  it("shows spectrum slider values on hover and focus", () => {
    render(
      <PanelSettingsContent
        activeTab="spectrum"
        channelCount={2}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    const speed = screen.getByLabelText("spectrum speed");
    hoverForTip(speed);
    expect(screen.getByText("25%")).toBeTruthy();
    expect(screen.queryByText("Speed: 25%")).toBeNull();
    fireEvent.mouseLeave(speed);
    expect(screen.queryByText("25%")).toBeNull();

    const tilt = screen.getByLabelText("spectrum tilt");
    tabForTip(tilt);
    expect(screen.getByText("3.00 dB/oct")).toBeTruthy();
    expect(screen.queryByText("Tilt: 3.00 dB/oct")).toBeNull();

    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrum level range min")).value
    ).toBe("-96");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrum level range max")).value
    ).toBe("-12");
  });

  it("commits spectrum display control changes", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="spectrum"
        channelCount={2}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    // Speed is part of the Spectrum analysis request key, so every intermediate value a drag
    // passes through would mint a request key of its own and strand a whole history slab. It
    // commits on release; the thumb and tooltip still track the drag.
    const speed = screen.getByLabelText("spectrum speed");
    fireEvent.change(speed, { target: { value: "42" } });
    expect(onPanelControlsChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(speed);
    expect(onPanelControlsChange).toHaveBeenCalledTimes(1);
    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      spectrumSpeedPercent: 42,
    });

    // Tilt is not in the key -- it is applied on the render side -- so it commits per change and
    // the curve tracks the thumb.
    const tilt = screen.getByLabelText("spectrum tilt");
    fireEvent.change(tilt, { target: { value: "1.25" } });
    expect(onPanelControlsChange).toHaveBeenCalledTimes(2);
    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      spectrumTiltDbPerOctave: 1.25,
    });

    fireEvent.click(screen.getByLabelText("spectrum octave smoothing"));
    fireEvent.click(screen.getByRole("option", { name: /1\/3 oct/ }));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      spectrumOctaveSmoothing: "1/3",
    });

    const xMin = screen.getByLabelText("spectrum frequency range min");
    const xMax = screen.getByLabelText("spectrum frequency range max");
    fireEvent.change(xMin, { target: { value: "100" } });
    fireEvent.change(xMax, { target: { value: "8000" } });
    fireEvent.blur(xMax);
    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      spectrumXMinFreq: 100,
      spectrumXMaxFreq: 8000,
    });

    const yMin = screen.getByLabelText("spectrum level range min");
    const yMax = screen.getByLabelText("spectrum level range max");
    fireEvent.change(yMin, { target: { value: "-84" } });
    fireEvent.change(yMax, { target: { value: "-24" } });
    fireEvent.blur(yMax);
    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      spectrumYMinDb: -84,
      spectrumYMaxDb: -24,
    });
  });

  it("rounds range input display values and keeps enough room for negative digits", () => {
    render(
      <PanelSettingsContent
        activeTab="spectrum"
        channelCount={2}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={{
          ...DEFAULT_PANEL_CONTROLS,
          spectrumXMinFreq: 20.000001,
          spectrumXMaxFreq: 19999.999999,
          spectrumYMinDb: -64,
          spectrumYMaxDb: 0,
        }}
        onPanelControlsChange={vi.fn()}
      />
    );

    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrum frequency range min")).value
    ).toBe("20");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrum frequency range max")).value
    ).toBe("20000");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrum level range min")).value
    ).toBe("-64");
    expect(screen.getByLabelText("spectrum level range min").style.width).toBe("calc(4ch + 18px)");
  });

  it("has no Max row on the spectrogram tab", () => {
    render(
      <PanelSettingsContent
        activeTab="spectrogram"
        channelCount={6}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );
    expect(screen.getByLabelText("spectrogram channel")).toBeTruthy();
    expect(screen.queryByLabelText("spectrum max hold")).toBeNull();
  });

  it("portals the label tooltip out of the scrolling settings body", () => {
    const view = render(
      <PanelSettingsContent
        activeTab="levelMeter"
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, levelMeterMode: "momentary" }}
        onPanelControlsChange={vi.fn()}
      />
    );

    hoverForTip(screen.getByText("Readout"));
    const tip = screen.getByRole("tooltip");
    expect(view.container.contains(tip)).toBe(false);
  });

  it("portals the slider value tooltip out of the scrolling settings body", () => {
    // Tilt is the first row of the Spectrogram settings. A value bubble positioned inside the row
    // pokes above it and is clipped by the scroll body -- in the Dock editor, down to its last 2 px.
    const view = render(
      <PanelSettingsContent
        activeTab="spectrogram"
        channelCount={2}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    hoverForTip(screen.getByLabelText("spectrogram tilt"));
    const tip = screen.getByRole("tooltip");
    expect(tip.textContent).toBe("3.00 dB/oct");
    expect(view.container.contains(tip)).toBe(false);
  });

  it("gives the tilt row the same tooltip on both the spectrum and spectrogram tabs", () => {
    const tiltTooltip = (activeTab) => {
      const view = render(
        <PanelSettingsContent
          activeTab={activeTab}
          channelCount={2}
          spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
          panelControls={DEFAULT_PANEL_CONTROLS}
          onPanelControlsChange={vi.fn()}
        />
      );
      const label = [...view.container.querySelectorAll("span")].find(
        (node) => node.firstChild?.nodeValue === "Tilt"
      );
      if (label) hoverForTip(label);
      const text = screen.queryByRole("tooltip")?.textContent ?? null;
      view.unmount();
      return text;
    };

    const spectrum = tiltTooltip("spectrum");
    expect(spectrum).toContain("dB per octave above 1 kHz");
    expect(tiltTooltip("spectrogram")).toBe(spectrum);
  });

  it("shows Tilt and Frequency Range, and nothing else, on the spectrogram tab", () => {
    const onPanelControlsChange = vi.fn();
    render(
      <PanelSettingsContent
        activeTab="spectrogram"
        channelCount={6}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={onPanelControlsChange}
      />
    );
    expect(screen.queryByLabelText("spectrum speed")).toBeNull();
    expect(screen.queryByLabelText("spectrum octave smoothing")).toBeNull();
    expect(screen.queryByLabelText("spectrum frequency range max")).toBeNull();
    expect(screen.queryByLabelText("spectrum level range max")).toBeNull();
    expect(screen.queryByLabelText("spectrum tilt")).toBeNull();
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrogram frequency range min"))
        .value
    ).toBe("20");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrogram frequency range max"))
        .value
    ).toBe("20000");

    fireEvent.change(screen.getByLabelText("spectrogram frequency range min"), {
      target: { value: "100" },
    });
    fireEvent.change(screen.getByLabelText("spectrogram frequency range max"), {
      target: { value: "8000" },
    });
    fireEvent.blur(screen.getByLabelText("spectrogram frequency range max"));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      spectrogramYMinFreq: 100,
      spectrogramYMaxFreq: 8000,
    });

    // Tilt shapes the spectrogram's colour mapping the way it shapes the curve, so the heatmap
    // carries it too -- through the ordered row list, so it sorts after Mode rather than above it.
    fireEvent.change(screen.getByLabelText("spectrogram tilt"), { target: { value: "4.5" } });
    expect(onPanelControlsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_PANEL_CONTROLS,
      spectrumTiltDbPerOctave: 4.5,
    });
  });

  it("renders Spectrogram settings when only its range control is available", () => {
    render(
      <PanelSettingsContent
        activeTab="spectrogram"
        channelCount={2}
        panelControls={DEFAULT_PANEL_CONTROLS}
        onPanelControlsChange={vi.fn()}
      />
    );

    expect(screen.getByText("Frequency Range")).toBeTruthy();
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrogram frequency range min"))
        .value
    ).toBe("20");
    expect(
      /** @type {HTMLInputElement} */ (screen.getByLabelText("spectrogram frequency range max"))
        .value
    ).toBe("20000");
  });

  // Mode leads because it decides which of the rows below it even exist, then the rows that apply
  // to every mode, then the ones a 3D mode adds. Frequency Range trails all of them, with Time
  // Range last: the range rows sit at the end of every tab.
  it("orders spectrogram Mode first, then the shared rows, then the 3D ones, then the ranges", () => {
    const { container } = render(
      <PanelSettingsContent
        activeTab="spectrogram"
        channelCount={2}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, spectrogramMode: "surface" }}
        onPanelControlsChange={vi.fn()}
      />
    );

    const text = container.textContent;
    const order = ["Mode", "Smoothing", "dB Floor", "Elevation", "Azimuth", "Frequency Range"];
    const at = order.map((label) => text.indexOf(label));
    for (const [i, index] of at.entries()) {
      expect({ label: order[i], found: index >= 0 }).toEqual({ label: order[i], found: true });
      if (i > 0)
        expect({ label: order[i], after: index > at[i - 1] }).toEqual({
          label: order[i],
          after: true,
        });
    }
  });

  it("shows the 3D sub-controls only while a 3D mode is selected", () => {
    const onPanelControlsChange = vi.fn();
    const props = {
      activeTab: "spectrogram",
      channelCount: 6,
      spectrumOptions: [{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }],
      panelControls: DEFAULT_PANEL_CONTROLS,
      onPanelControlsChange,
    };
    const { rerender } = render(<PanelSettingsContent {...props} />);

    expect(screen.getByRole("combobox", { name: "spectrogram mode" })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "spectrogram 3d colorize" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "spectrogram 3d grid" })).toBeNull();
    expect(screen.queryByLabelText("spectrogram 3d height scale")).toBeNull();
    expect(screen.queryByLabelText("spectrogram 3d elevation")).toBeNull();

    rerender(
      <PanelSettingsContent
        {...props}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, spectrogramMode: "lines" }}
      />
    );

    expect(screen.getByRole("switch", { name: "spectrogram 3d colorize" })).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "spectrogram 3d grid", checked: false })
    ).toBeTruthy();
    expect(screen.getByLabelText("spectrogram 3d height scale")).toBeTruthy();
    expect(screen.getByLabelText("spectrogram 3d elevation")).toBeTruthy();
  });

  it("offers a reset only for whichever view angle has left its default", () => {
    const props = {
      activeTab: "spectrogram",
      channelCount: 6,
      spectrumOptions: [{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }],
      onPanelControlsChange: vi.fn(),
    };
    const { rerender } = render(
      <PanelSettingsContent
        {...props}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, spectrogramMode: "lines" }}
      />
    );

    expect(screen.queryByRole("button", { name: "reset spectrogram 3d elevation" })).toBeNull();
    expect(screen.queryByRole("button", { name: "reset spectrogram 3d azimuth" })).toBeNull();

    rerender(
      <PanelSettingsContent
        {...props}
        panelControls={{
          ...DEFAULT_PANEL_CONTROLS,
          spectrogramMode: "lines",
          spectrogram3dAzimuthDeg: 120,
        }}
      />
    );

    expect(screen.queryByRole("button", { name: "reset spectrogram 3d elevation" })).toBeNull();
    expect(screen.getByRole("button", { name: "reset spectrogram 3d azimuth" })).toBeTruthy();
  });

  it("keeps the angle slider in place until the pointer is released", () => {
    const view = (azimuth) => (
      <PanelSettingsContent
        activeTab="spectrogram"
        panelControls={{
          ...DEFAULT_PANEL_CONTROLS,
          spectrogramMode: "lines",
          spectrogram3dAzimuthDeg: azimuth,
        }}
        onPanelControlsChange={vi.fn()}
      />
    );
    const { rerender } = render(view(135));
    const slider = screen.getByLabelText("spectrogram 3d azimuth");
    const reset = () => screen.queryByLabelText("reset spectrogram 3d azimuth");
    fireEvent.pointerDown(slider, { button: 0 });
    rerender(view(120));
    expect(reset()).toBeNull();
    fireEvent.pointerUp(slider);
    expect(reset()).toBeTruthy();
    fireEvent.pointerDown(slider, { button: 0 });
    rerender(view(135));
    expect(reset()).toBeTruthy();
    fireEvent.pointerCancel(slider);
    expect(reset()).toBeNull();
  });

  it("resets one view angle at a time, leaving the other and every other control untouched", () => {
    const onPanelControlsChange = vi.fn();
    const customControls = {
      ...DEFAULT_PANEL_CONTROLS,
      spectrogramMode: "lines",
      spectrogram3dAzimuthDeg: 120,
      spectrogram3dElevationDeg: 5,
      spectrogram3dHeightGain: 2.5,
      spectrogram3dColorize: true,
      spectrogramYMinFreq: 100,
      spectrogramYMaxFreq: 8000,
    };
    render(
      <PanelSettingsContent
        activeTab="spectrogram"
        channelCount={6}
        spectrumOptions={[{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }]}
        panelControls={customControls}
        onPanelControlsChange={onPanelControlsChange}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "reset spectrogram 3d elevation" }));

    expect(onPanelControlsChange).toHaveBeenCalledWith({
      ...customControls,
      spectrogram3dElevationDeg: DEFAULT_PANEL_CONTROLS.spectrogram3dElevationDeg,
    });
    let result = onPanelControlsChange.mock.calls.at(-1)[0];
    expect(result.spectrogram3dElevationDeg).toBe(60);
    expect(result.spectrogram3dAzimuthDeg).toBe(120);
    expect(result.spectrogram3dHeightGain).toBe(2.5);
    expect(result.spectrogramYMinFreq).toBe(100);
    expect(result.spectrogramYMaxFreq).toBe(8000);

    fireEvent.click(screen.getByRole("button", { name: "reset spectrogram 3d azimuth" }));

    result = onPanelControlsChange.mock.calls.at(-1)[0];
    expect(result.spectrogram3dAzimuthDeg).toBe(135);
    expect(result.spectrogram3dElevationDeg).toBe(5);
    expect(result.spectrogram3dColorize).toBe(true);
  });

  it("selects the spectrogram view mode and shows the 3D controls only in 3D", () => {
    const onPanelControlsChange = vi.fn();
    const props = {
      activeTab: "spectrogram",
      channelCount: 2,
      spectrumOptions: [{ key: "p-0-1", label: "L/R", sel: { type: "pair", x: 0, y: 1 } }],
      panelControls: DEFAULT_PANEL_CONTROLS,
      onPanelControlsChange,
    };
    const { rerender } = render(<PanelSettingsContent {...props} />);

    // Heatmap is the default: no 3D control is present at all.
    expect(screen.queryByLabelText("spectrogram 3d elevation")).toBeNull();
    expect(screen.queryByLabelText("spectrogram 3d height scale")).toBeNull();

    fireEvent.keyDown(screen.getByRole("combobox", { name: "spectrogram mode" }), {
      key: "ArrowDown",
    });
    fireEvent.click(screen.getByRole("option", { name: "3D Surface" }));
    expect(onPanelControlsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ spectrogramMode: "surface" })
    );

    rerender(
      <PanelSettingsContent
        {...props}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, spectrogramMode: "surface" }}
      />
    );
    // The 3D view controls appear. Both 3D modes now show the same set -- the per-mode rows were
    // tuning controls and have been settled into constants.
    expect(screen.getByLabelText("spectrogram 3d elevation")).toBeTruthy();
    expect(screen.getByLabelText("spectrogram 3d height scale")).toBeTruthy();

    // The listbox marks "3D Surface" as the selected option, not just some other option.
    fireEvent.keyDown(screen.getByRole("combobox", { name: "spectrogram mode" }), {
      key: "ArrowDown",
    });
    expect(screen.getByRole("option", { name: "3D Surface" }).getAttribute("data-state")).toBe(
      "checked"
    );
    expect(screen.getByRole("option", { name: "2D Heatmap" }).getAttribute("data-state")).toBe(
      "unchecked"
    );
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });

    rerender(
      <PanelSettingsContent
        {...props}
        panelControls={{ ...DEFAULT_PANEL_CONTROLS, spectrogramMode: "lines" }}
      />
    );
    expect(screen.getByLabelText("spectrogram 3d elevation")).toBeTruthy();
    expect(screen.getByLabelText("spectrogram 3d height scale")).toBeTruthy();
  });

  it("does not render loudness controls before panel controls are wired", () => {
    const stats = render(<PanelSettingsContent activeTab="stats" />);
    expect(stats.container.firstChild).toBeNull();
    stats.unmount();

    const layers = render(<PanelSettingsContent activeTab="loudness" />);
    expect(layers.container.firstChild).toBeNull();
  });

  it("shows the frequency link control in a workspace panel's settings menu", () => {
    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders value={{ panelControls: DEFAULT_PANEL_CONTROLS }}>
            <LeafView
              node={{ type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" }}
              path={[]}
            />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Panel settings" }));

    expect(screen.getByRole("button", { name: "link frequency range" })).toBeTruthy();
  });

  it("shows the frequency link control in a fullscreen panel's settings menu", () => {
    localStorage.setItem(
      "plvs:workspace",
      JSON.stringify({
        tree: { type: "leaf", tabs: ["spectrum"], activeTab: "spectrum" },
        panelsById: { spectrum: { id: "spectrum", moduleId: "spectrum" } },
        panelOrder: ["spectrum"],
        panelControlsById: { spectrum: DEFAULT_PANEL_CONTROLS },
      })
    );

    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders value={{ panelControls: DEFAULT_PANEL_CONTROLS }}>
            <SplitLayout />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Panel settings" }).at(-1));

    expect(screen.getByRole("button", { name: "link frequency range" })).toBeTruthy();
  });

  it("shows the time link control in a workspace timeline panel's settings menu", () => {
    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              ...historyDataWithViewport(),
              histSourceList: [],
              selectedOffset: -1,
              setSelectedOffset: vi.fn(),
              running: false,
              hasHistoryData: false,
              referenceLufs: -23,
            }}
          >
            <LeafView
              node={{ type: "leaf", tabs: ["loudness"], activeTab: "loudness" }}
              path={[]}
            />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Panel settings" }));

    expect(screen.getByRole("button", { name: "link time range" })).toBeTruthy();
  });

  it("shows the time link control in a fullscreen timeline panel's settings menu", () => {
    localStorage.setItem(
      "plvs:workspace",
      JSON.stringify({
        tree: { type: "leaf", tabs: ["loudness"], activeTab: "loudness" },
        panelsById: { loudness: { id: "loudness", moduleId: "loudness" } },
        panelOrder: ["loudness"],
        panelControlsById: { loudness: DEFAULT_PANEL_CONTROLS },
      })
    );

    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              ...historyDataWithViewport(),
              histSourceList: [],
              selectedOffset: -1,
              setSelectedOffset: vi.fn(),
              running: false,
              hasHistoryData: false,
              referenceLufs: -23,
            }}
          >
            <SplitLayout />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Panel settings" }).at(-1));

    expect(screen.getByRole("button", { name: "link time range" })).toBeTruthy();
  });

  it("passes audio panel control changes through LeafView to the header controls", () => {
    const onState = vi.fn();

    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: DEFAULT_PANEL_CONTROLS,
              statsMetrics: [],
            }}
          >
            <WorkspaceStateProbe onState={onState} />
            <LeafView node={{ type: "leaf", tabs: ["stats"], activeTab: "stats" }} path={[]} />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    expect(screen.queryByRole("button", { name: "Stats" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Panel settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit metrics" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Momentary" }));

    const latestState = onState.mock.calls.at(-1)?.[0];
    // The first-run Stats panel starts with every canonical metric visible; unchecking Momentary
    // leaves the rest.
    expect(latestState.panelControlsById.stats).toEqual({
      ...DEFAULT_PANEL_CONTROLS,
      statsVisibleIds: STATS_CANONICAL_ORDER.filter((id) => id !== "momentary"),
    });
  });

  it("pins the active panel size from the LeafView header", () => {
    const onState = vi.fn();
    const { container } = render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: DEFAULT_PANEL_CONTROLS,
              statsMetrics: [],
            }}
          >
            <WorkspaceStateProbe onState={onState} />
            <LeafView node={{ type: "leaf", tabs: ["stats"], activeTab: "stats" }} path={[]} />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );
    const leafEl = container.querySelector("[data-leaf]");
    leafEl.getBoundingClientRect = () => /** @type {DOMRect} */ ({ width: 320, height: 180 });

    const pinButton = screen.getByRole("button", { name: "Pin panel size" });

    fireEvent.click(pinButton);

    const latestState = onState.mock.calls.at(-1)?.[0];
    expect(latestState.pinnedPanelsById).toEqual({
      stats: { width: 320, height: 180 },
    });
    expect(screen.getByRole("button", { name: "Unpin panel size" })).toBeTruthy();
  });

  it("uses another tab's pinned size for the shared tab slot", () => {
    localStorage.setItem(
      "plvs:workspace",
      JSON.stringify({
        tree: {
          type: "split",
          direction: "h",
          sizes: [null, null],
          children: [
            { type: "leaf", tabs: ["spectrum", "waveform"], activeTab: "waveform" },
            { type: "leaf", tabs: ["stats"], activeTab: "stats" },
          ],
        },
        panelsById: {
          spectrum: { id: "spectrum", moduleId: "spectrum" },
          waveform: { id: "waveform", moduleId: "waveform" },
          stats: { id: "stats", moduleId: "stats" },
        },
        panelOrder: ["spectrum", "waveform", "stats"],
        panelControlsById: {
          spectrum: DEFAULT_PANEL_CONTROLS,
          waveform: DEFAULT_PANEL_CONTROLS,
          stats: DEFAULT_PANEL_CONTROLS,
        },
        pinnedPanelsById: { spectrum: { width: 360, height: 220 } },
      })
    );

    const { container } = render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: DEFAULT_PANEL_CONTROLS,
              statsMetrics: [],
            }}
          >
            <SplitLayout />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    const leaves = container.querySelectorAll("[data-leaf]");
    expect(/** @type {HTMLElement} */ (leaves[0]).style.flex).toBe("0 0 360px");
    const slotPinButton = screen
      .getAllByRole("button", { name: "Pin panel size" })
      .find((button) => {
        hoverForTip(button);
        const isLocked = Boolean(screen.queryByText(/locked by Spectrum/));
        fireEvent.pointerLeave(button);
        return isLocked;
      });
    expect(slotPinButton).toBeTruthy();
  });

  it("locks both axes for a pinned panel that occupies its own column", () => {
    localStorage.setItem(
      "plvs:workspace",
      JSON.stringify({
        tree: {
          type: "split",
          direction: "h",
          sizes: [null, null],
          children: [
            { type: "leaf", tabs: ["stats"], activeTab: "stats" },
            { type: "leaf", tabs: ["stats-2"], activeTab: "stats-2" },
          ],
        },
        panelsById: {
          stats: { id: "stats", moduleId: "stats" },
          "stats-2": { id: "stats-2", moduleId: "stats" },
        },
        panelOrder: ["stats", "stats-2"],
        panelControlsById: {
          stats: DEFAULT_PANEL_CONTROLS,
          "stats-2": DEFAULT_PANEL_CONTROLS,
        },
        pinnedPanelsById: { stats: { width: 320, height: 180 } },
      })
    );

    const { container } = render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: DEFAULT_PANEL_CONTROLS,
              statsMetrics: [],
            }}
          >
            <SplitLayout />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    const pinnedLeaf = container.querySelector("[data-leaf]");
    expect(/** @type {HTMLElement} */ (pinnedLeaf).style.flex).toBe("0 0 320px");
    expect(/** @type {HTMLElement} */ (pinnedLeaf).style.height).toBe("180px");
    expect(/** @type {HTMLElement} */ (pinnedLeaf).style.alignSelf).toBe("flex-start");
  });

  it("uses the settings menu in the fullscreen header", () => {
    const onState = vi.fn();
    localStorage.setItem(
      "plvs:workspace",
      JSON.stringify({
        tree: { type: "leaf", tabs: ["stats"], activeTab: "stats" },
        panelsById: { stats: { id: "stats", moduleId: "stats" } },
        panelOrder: ["stats"],
        panelControlsById: { stats: DEFAULT_PANEL_CONTROLS },
      })
    );

    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: DEFAULT_PANEL_CONTROLS,
              statsMetrics: [],
            }}
          >
            <WorkspaceStateProbe onState={onState} />
            <SplitLayout />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
    expect(screen.getByRole("button", { name: "Exit fullscreen" })).toBeTruthy();

    const settingsButtons = screen.getAllByRole("button", { name: "Panel settings" });
    fireEvent.click(settingsButtons.at(-1));
    fireEvent.click(screen.getByRole("button", { name: "Edit metrics" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Momentary" }));

    const latestState = onState.mock.calls.at(-1)?.[0];
    expect(latestState.panelControlsById.stats.statsVisibleIds).not.toContain("momentary");
  });

  it.each([false, true])(
    "hides the pin control in fullscreen and preserves the pin state (pinned: %s)",
    (pinned) => {
      localStorage.setItem(
        "plvs:workspace",
        JSON.stringify({
          tree: { type: "leaf", tabs: ["stats"], activeTab: "stats" },
          panelsById: { stats: { id: "stats", moduleId: "stats" } },
          panelOrder: ["stats"],
          pinnedPanelsById: pinned ? { stats: { width: 320, height: 180 } } : {},
        })
      );

      const { container } = render(
        <WorkspaceProvider>
          <DragProvider onDrop={vi.fn()}>
            <TestPanelDataProviders
              value={{ panelControls: DEFAULT_PANEL_CONTROLS, statsMetrics: [] }}
            >
              <SplitLayout />
            </TestPanelDataProviders>
          </DragProvider>
        </WorkspaceProvider>
      );

      fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
      const fullscreen = container.querySelector("[data-ui-panel='stats']:not([data-leaf])");
      const exit = screen.getByRole("button", { name: "Exit fullscreen" });
      expect(fullscreen.contains(exit)).toBe(true);

      expect(fullscreen.querySelector('[data-ui-part="pin"]')).toBeNull();
      fireEvent.click(exit);
      expect(
        screen.getByRole("button", { name: pinned ? "Unpin panel size" : "Pin panel size" })
      ).toBeTruthy();
    }
  );

  it("offers the Stereo Map channel pair in fullscreen, as the normal panel does", () => {
    localStorage.setItem(
      "plvs:workspace",
      JSON.stringify({
        tree: { type: "leaf", tabs: ["stereo-map"], activeTab: "stereo-map" },
        panelsById: { "stereo-map": { id: "stereo-map", moduleId: "stereo-map" } },
        panelOrder: ["stereo-map"],
        panelControlsById: { "stereo-map": DEFAULT_PANEL_CONTROLS },
      })
    );
    const stereoMapPairOptions = [
      { key: "0-1", label: "L/R", x: 0, y: 1 },
      { key: "0-2", label: "L/C", x: 0, y: 2 },
    ];

    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{ panelControls: DEFAULT_PANEL_CONTROLS }}
            panelChromeData={{ channelCount: 6, stereoMapPairOptions }}
          >
            <SplitLayout />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Panel settings" }));
    expect(screen.getByRole("combobox", { name: "stereo map channel" })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Escape" });

    fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Panel settings" }).at(-1));
    expect(screen.getByRole("combobox", { name: "stereo map channel" })).toBeTruthy();
  });

  it("applies the title icon switch to the Stats workspace tab", () => {
    const { container } = render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: DEFAULT_PANEL_CONTROLS,
              statsMetrics: [],
            }}
          >
            <LeafView node={{ type: "leaf", tabs: ["stats"], activeTab: "stats" }} path={[]} />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    const tabPill = container.querySelector("[data-tab-pill]");

    expect(tabPill?.querySelector("[data-panel-title-group]")?.textContent).toBe("Stats");
    expect(Boolean(tabPill.querySelector('[data-panel-icon="stats"]'))).toBe(SHOW_PANEL_TITLE_ICON);
  });

  it.each([false, true])(
    "keeps the title and reserves an icon slot only when enabled (showIcon=%s)",
    (showIcon) => {
      const { container } = render(
        <PanelTitleGroup title="Stats" icon={StatsIcon} showIcon={showIcon} />
      );
      expect(Boolean(container.querySelector("[data-panel-title-icon]"))).toBe(showIcon);
      expect(Boolean(container.querySelector('[data-panel-icon="stats"]'))).toBe(showIcon);
      expect(screen.getByText("Stats")).toBeTruthy();
    }
  );

  it("hides the per-tab close control when a slot has only one tab", () => {
    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: DEFAULT_PANEL_CONTROLS,
              statsMetrics: [],
            }}
          >
            <LeafView node={{ type: "leaf", tabs: ["stats"], activeTab: "stats" }} path={[]} />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    // Close Panel already covers single-tab slots.
    expect(screen.queryByRole("button", { name: "Close Stats" })).toBeNull();
  });

  it("closes just the clicked tab from a shared slot, leaving its sibling in place", () => {
    const onState = vi.fn();
    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: DEFAULT_PANEL_CONTROLS,
              statsMetrics: [],
            }}
          >
            <WorkspaceStateProbe onState={onState} />
            <LeafView
              node={{ type: "leaf", tabs: ["stats", "spectrum"], activeTab: "spectrum" }}
              path={[]}
            />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Close Stats" }));

    const latestState = onState.mock.calls.at(-1)?.[0];
    expect(latestState.panelsById.stats).toBeUndefined();
    expect(latestState.panelsById.spectrum).toBeDefined();
    // Down to one tab: its own close control disappears too, per the same rule.
    expect(screen.queryByRole("button", { name: "Close Spectrum" })).toBeNull();
  });

  it("applies the title icon switch in fullscreen", () => {
    localStorage.setItem(
      "plvs:workspace",
      JSON.stringify({
        tree: { type: "leaf", tabs: ["stats"], activeTab: "stats" },
        panelsById: { stats: { id: "stats", moduleId: "stats" } },
        panelOrder: ["stats"],
        panelControlsById: { stats: DEFAULT_PANEL_CONTROLS },
      })
    );

    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: DEFAULT_PANEL_CONTROLS,
              statsMetrics: [],
            }}
          >
            <SplitLayout />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));

    const exitButton = screen.getByRole("button", { name: "Exit fullscreen" });
    const titleBar = exitButton.parentElement?.parentElement;
    expect(titleBar?.querySelector("[data-panel-title-group]")?.textContent).toBe("Stats");
    expect(Boolean(titleBar.querySelector('[data-panel-icon="stats"]'))).toBe(
      SHOW_PANEL_TITLE_ICON
    );
  });

  it("hides LeafView panel controls in compact panel mode", () => {
    const { container } = render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              compactPanels: true,
              panelControls: DEFAULT_PANEL_CONTROLS,
              targetLufs: -23,
              referenceLufs: -23,
              hasHistoryData: false,
              historyChartInteractive: false,
              running: false,
              setSelectedOffset: vi.fn(),
              holdHistoryHud: vi.fn(),
              showHistoryHud: vi.fn(),
              onHistoryWheel: vi.fn(),
              onHistoryPointerDown: vi.fn(),
              onHistoryPointerMove: vi.fn(),
              onHistoryPointerUp: vi.fn(),
              selectedOffset: -1,
              showSelLine: false,
              selLineX: 0,
              isHistoryHudVisible: false,
              clampedWindowSec: 30,
              effectiveOffsetSec: 0,
              historyTimeTicks: ["0s", "15s", "30s"],
              histSourceList: [],
              effectiveOffsetSamples: 0,
              visibleSamples: 0,
            }}
          >
            <PanelChromeProvider value={{ compactPanels: true }}>
              <LeafView
                node={{ type: "leaf", tabs: ["loudness"], activeTab: "loudness" }}
                path={[]}
              />
            </PanelChromeProvider>
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    expect(container.querySelector("[data-leaf-tabs]")).toBeNull();
    expect(container.querySelector("[data-leaf-body]")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Fullscreen" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Panel settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pin panel size" })).toBeNull();
    expect(screen.queryByRole("button", { name: "close panel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Shortcuts and gestures" })).toBeNull();
  });

  it("places chart help immediately before close in the LeafView header", () => {
    const { container } = render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: DEFAULT_PANEL_CONTROLS,
              targetLufs: -23,
              referenceLufs: -23,
              hasHistoryData: false,
              historyChartInteractive: false,
              running: false,
              setSelectedOffset: vi.fn(),
              holdHistoryHud: vi.fn(),
              showHistoryHud: vi.fn(),
              onHistoryWheel: vi.fn(),
              onHistoryPointerDown: vi.fn(),
              onHistoryPointerMove: vi.fn(),
              onHistoryPointerUp: vi.fn(),
              selectedOffset: -1,
              showSelLine: false,
              selLineX: 0,
              isHistoryHudVisible: false,
              clampedWindowSec: 30,
              effectiveOffsetSec: 0,
              historyTimeTicks: ["0s", "15s", "30s"],
              histSourceList: [],
              effectiveOffsetSamples: 0,
              visibleSamples: 0,
            }}
          >
            <LeafView
              node={{ type: "leaf", tabs: ["loudness"], activeTab: "loudness" }}
              path={[]}
            />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    const labels = Array.from(
      container.querySelector("[data-leaf-tabs]").querySelectorAll("button")
    )
      .map((button) => button.getAttribute("aria-label"))
      .filter(Boolean);

    expect(labels).toEqual([
      "Panel settings",
      "Pin panel size",
      "Fullscreen",
      "Shortcuts and gestures",
      "close panel",
    ]);
  });

  it("shows Level Meter axis gestures in chart help, without a Markers section by default", () => {
    // The first-run workspace turns TP Max Marker on by default (see DEFAULT_PANEL_CONTROLS_BY_ID
    // in workspace/constants.js), so this test -- which checks the row default, off -- has to seed
    // the workspace state directly rather than rely on WorkspaceProvider's own default panel.
    localStorage.setItem(
      "plvs:workspace",
      JSON.stringify({
        tree: { type: "leaf", tabs: ["levelMeter"], activeTab: "levelMeter" },
        panelsById: { levelMeter: { id: "levelMeter", moduleId: "levelMeter" } },
        panelOrder: ["levelMeter"],
        panelControlsById: { levelMeter: DEFAULT_PANEL_CONTROLS },
      })
    );

    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: DEFAULT_PANEL_CONTROLS,
              displayAudio: { peakDb: [-9.9, -10] },
              peakLabelContext: { resolvedLayout: "stereo" },
              hasTpMaxValue: false,
            }}
          >
            <LeafView
              node={{ type: "leaf", tabs: ["levelMeter"], activeTab: "levelMeter" }}
              path={[]}
            />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Shortcuts and gestures" }));

    expect(screen.getByText("Zoom Level")).toBeTruthy();
    expect(screen.getByText("Pan Level")).toBeTruthy();
    expect(screen.getByText("Reset Axis")).toBeTruthy();
    // Off by default (DEFAULT_PANEL_CONTROLS.levelMeterTpMaxMarker is false), so the marker the
    // popover would document isn't on the panel.
    expect(screen.queryByText("Reset TP Max")).toBeNull();
  });

  it("adds the TP Max Markers section only in Peak mode with the marker switched on", () => {
    // resolveLevelMeterHelp reads the panel's *stored* controls (via LeafView's
    // getPanelControls), not the TestPanelDataProviders value used by the panel body -- so the
    // switch has to be seeded into the workspace state itself, the same way the other
    // panelControlsById tests in this file do it.
    localStorage.setItem(
      "plvs:workspace",
      JSON.stringify({
        tree: { type: "leaf", tabs: ["levelMeter"], activeTab: "levelMeter" },
        panelsById: { levelMeter: { id: "levelMeter", moduleId: "levelMeter" } },
        panelOrder: ["levelMeter"],
        panelControlsById: {
          levelMeter: { ...DEFAULT_PANEL_CONTROLS, levelMeterTpMaxMarker: true },
        },
      })
    );

    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: { ...DEFAULT_PANEL_CONTROLS, levelMeterTpMaxMarker: true },
              displayAudio: { peakDb: [-9.9, -10] },
              peakLabelContext: { resolvedLayout: "stereo" },
              hasTpMaxValue: false,
            }}
          >
            <SplitLayout />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Shortcuts and gestures" }));

    expect(screen.getByText("Reset TP Max")).toBeTruthy();
    expect(
      screen.getByText("Reset Axis").compareDocumentPosition(screen.getByText("Reset TP Max"))
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("passes compact panel mode into the active timeline panel body", () => {
    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              compactPanels: true,
              panelControls: DEFAULT_PANEL_CONTROLS,
              historyYAxisTicks: [
                { v: -12, lb: "-12" },
                { v: -23, lb: "-23" },
                { v: -36, lb: "-36" },
              ],
              targetLufs: -23,
              referenceLufs: -23,
              hasHistoryData: true,
              historyChartInteractive: false,
              running: false,
              setSelectedOffset: vi.fn(),
              holdHistoryHud: vi.fn(),
              showHistoryHud: vi.fn(),
              onHistoryWheel: vi.fn(),
              onHistoryPointerDown: vi.fn(),
              onHistoryPointerMove: vi.fn(),
              onHistoryPointerUp: vi.fn(),
              displayHistoryPathM: "",
              displayHistoryPathST: "",
              selectedOffset: -1,
              showSelLine: false,
              selLineX: 0,
              isHistoryHudVisible: false,
              clampedWindowSec: 30,
              effectiveOffsetSec: 0,
              historyTimeTicks: ["0s", "15s", "30s"],
              histSourceList: [],
              effectiveOffsetSamples: 0,
              visibleSamples: 0,
            }}
          >
            <PanelChromeProvider value={{ compactPanels: true }}>
              <LeafView
                node={{ type: "leaf", tabs: ["loudness"], activeTab: "loudness" }}
                path={[]}
              />
            </PanelChromeProvider>
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    expect(screen.queryByRole("button", { name: "Shortcuts and gestures" })).toBeNull();
  });

  it("does not render a remove button beside the panel tab title", () => {
    render(
      <WorkspaceProvider>
        <DragProvider onDrop={vi.fn()}>
          <TestPanelDataProviders
            value={{
              panelControls: DEFAULT_PANEL_CONTROLS,
              statsMetrics: [],
            }}
          >
            <LeafView node={{ type: "leaf", tabs: ["stats"], activeTab: "stats" }} path={[]} />
          </TestPanelDataProviders>
        </DragProvider>
      </WorkspaceProvider>
    );

    expect(screen.getAllByText("Stats").length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Remove Stats")).toBeNull();
    expect(screen.getByRole("button", { name: "close panel" })).toBeTruthy();
  });
});
