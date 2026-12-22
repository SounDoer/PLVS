/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  HistoryDataProvider,
  useHistoryData,
  usePanelInstanceData,
} from "../../workspace/AudioDataContext.jsx";
import { DockLoudness } from "./DockLoudness.jsx";
import { DockSpectrogram } from "./DockSpectrogram.jsx";
import { DockWaveform } from "./DockWaveform.jsx";
function Probe({ showAxes, kind }) {
  const history = useHistoryData();
  const { panelControls } = usePanelInstanceData();
  return (
    <output data-kind={kind} data-testid="shared" data-axes={String(showAxes)}>
      {JSON.stringify({
        windowSec: history.clampedWindowSec,
        controls: panelControls,
        selectedOffset: history.selectedOffset,
      })}
    </output>
  );
}
vi.mock("../../components/panels/LoudnessPanel.jsx", () => ({
  LoudnessPanel: (props) => <Probe {...props} kind="loudness" />,
}));
vi.mock("../../components/panels/SpectrogramPanel.jsx", () => ({
  SpectrogramPanel: (props) => <Probe {...props} kind="spectrogram" />,
}));
vi.mock("../../components/panels/WaveformPanel.jsx", () => ({
  WaveformPanel: (props) => <Probe {...props} kind="waveform" />,
}));
describe.each([
  ["loudness", DockLoudness],
  ["spectrogram", DockSpectrogram],
  ["waveform", DockWaveform],
])("%s", (id, Owner) => {
  function mount(controls) {
    return render(
      <HistoryDataProvider
        value={{ historyWindowSec: 30, historyOffsetSec: 0, selectedOffset: 2, histSourceList: [] }}
      >
        <Owner controls={controls} />
      </HistoryDataProvider>
    );
  }

  it("uses the shared panel with axes by default and retains snapshot state", () => {
    mount({});
    expect(screen.getByTestId("dock-" + id)).toBeTruthy();
    expect(screen.getByTestId("shared").dataset.kind).toBe(id);
    expect(screen.getByTestId("shared").dataset.axes).toBe("true");
    expect(JSON.parse(screen.getByTestId("shared").textContent).selectedOffset).toBe(2);
  });
  it("uses the shared time window by default and keeps an unlinked local window", () => {
    const view = mount({ linkTimeViewport: false, historyWindowSec: 12, historyOffsetSec: 0 });
    expect(JSON.parse(screen.getByTestId("shared").textContent).windowSec).toBe(12);
    view.unmount();
    mount({ historyWindowSec: 12 });
    expect(JSON.parse(screen.getByTestId("shared").textContent).windowSec).toBe(30);
  });
});
