/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { render, renderHook } from "@testing-library/react";
import { attachHistoryReader } from "./historyReader.js";
import { FrameIntake } from "../lib/FrameIntake.js";
import { decodeCentiDb } from "../lib/packedHistoryCodecs.js";
import { useSnapshot } from "../hooks/useSnapshot.js";
import { useSpectrogramCanvas } from "../hooks/useSpectrogramCanvas.js";
import { spectrumRequestKeyFromControls } from "../analysis/analysisRequests.js";
import {
  FrameDataProvider,
  HistoryDataProvider,
  PanelInstanceProvider,
} from "../workspace/AudioDataContext.jsx";
import { SpectrumPanel } from "../components/panels/SpectrumPanel.jsx";
import { SpectrogramPanel } from "../components/panels/SpectrogramPanel.jsx";
import { buildSpectrumSvgFromBandsAndDb } from "../math/spectrumMath.js";

vi.mock("../hooks/useSpectrogramCanvas.js", () => ({ useSpectrogramCanvas: vi.fn() }));
vi.mock("../hooks/useSpectrogram3dCanvas.js", () => ({ useSpectrogram3dCanvas: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

const bounds = { generation: 0, start: 0, end: 10000 };
const attach = { id: 1, bounds };
const freeze = { token: 2, bounds };
const options = () => ({ visibleRows: 4, onPage: vi.fn(), onReset: vi.fn(), onSelection: vi.fn() });

it("shares a bounded frozen viewport between Spectrum and Spectrogram through useSnapshot", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
  );
  const callbacks = options();
  const request = vi.fn(async ({ op, start, end }) => {
    if (op === "attach") return attach;
    if (op === "freeze") return freeze;
    if (op !== "read") return;
    const next = Math.min(start + 2, end);
    const rows = Array.from({ length: next - start }, (_, i) => [-(start + i) * 100, -6000]);
    return { start, next, rows, timestamps: rows.map((_, i) => (start + i) * 40), bounds };
  });
  const reader = await attachHistoryReader(request, callbacks);
  await reader.follow();
  expect(callbacks.onPage.mock.calls.map(([page]) => page.start)).toEqual([9996, 9998]);
  await reader.freeze();
  expect(() => reader.select(30, 28, 33)).toThrow(RangeError);
  await reader.select(30, 28, 32);
  expect(callbacks.onSelection).toHaveBeenCalledTimes(1);
  const [page] = callbacks.onSelection.mock.calls[0];
  const panelControls = { spectrumTiltDbPerOctave: 0 };
  const key = spectrumRequestKeyFromControls(panelControls);
  const bands = [20, 20000];
  const intake = new FrameIntake({ live: true });
  for (const [i, row] of page.rows.entries()) {
    const timestampMs = page.timestamps[i];
    intake.pushHistRow({ timestampMs }, 4);
    intake.pushVisualHistRow(
      {
        timestampMs,
        spectrumByKey: { [key]: { bandCentersHz: bands, smoothDb: row.map(decodeCentiDb) } },
      },
      4,
      48000
    );
  }
  const { result } = renderHook(() =>
    useSnapshot({
      intake,
      audio: {},
      selectedOffset: 0.04,
      requestedTimestampMs: 1200,
      sampleSec: 0.1,
      isFile: false,
    })
  );
  const history = {
    ...result.current,
    selectedOffset: 0.04,
    historyTimeTicks: [],
    getSpectrogramSnapsForKey: vi.fn(),
  };
  const { container } = render(
    <FrameDataProvider value={{ resolvedThemeId: "plvs-dark" }}>
      <HistoryDataProvider value={history}>
        <PanelInstanceProvider value={{ panelControls }}>
          <SpectrumPanel />
          <SpectrogramPanel />
        </PanelInstanceProvider>
      </HistoryDataProvider>
    </FrameDataProvider>
  );
  const path = container.querySelector('path[stroke="var(--ui-spectrum-primary-snap)"]');
  expect(path?.getAttribute("d")).toEqual(buildSpectrumSvgFromBandsAndDb(bands, [-30, -60]));
  const view = vi.mocked(useSpectrogramCanvas).mock.calls.at(-1)?.[0].frozenSnaps;
  expect(view).toBe(history.snapshotSpectrumByKey[key]);
  expect(view.length).toBe(4);
  expect(view.rowAt(2).dbList[0]).toBe(-30);
  await reader.detach();
});

it("discards a stale second page when a generation changes during a drag", async () => {
  const callbacks = options();
  let resolve;
  const delayed = new Promise((done) => {
    resolve = done;
  });
  const request = vi
    .fn()
    .mockResolvedValueOnce(attach)
    .mockResolvedValueOnce(freeze)
    .mockResolvedValueOnce({ start: 0, next: 1, rows: [[-1]], timestamps: [0] })
    .mockReturnValueOnce(delayed);
  const reader = await attachHistoryReader(request, callbacks);
  await reader.freeze();
  const drag = reader.select(1, 0, 2);
  await Promise.resolve();
  expect(request).toHaveBeenCalledTimes(4);
  await reader.follow({ generation: 1, start: 0, end: 0 });
  resolve({ start: 1, next: 2, rows: [[-2]], timestamps: [40] });
  await drag;
  expect(callbacks.onSelection).not.toHaveBeenCalled();
  expect(callbacks.onReset).toHaveBeenCalledTimes(1);
  await reader.detach();
});

it("continues with the latest selection after an obsolete read fails", async () => {
  const callbacks = options();
  const request = vi
    .fn()
    .mockResolvedValueOnce(attach)
    .mockResolvedValueOnce(freeze)
    .mockRejectedValueOnce(new Error("interrupted"))
    .mockResolvedValueOnce({ start: 7, next: 8, rows: [[-10]], timestamps: [280] });
  const reader = await attachHistoryReader(request, callbacks);
  await reader.freeze();
  const first = reader.select(1);
  reader.select(3);
  await reader.select(7);
  await first;
  expect(callbacks.onSelection.mock.calls.map(([page]) => page.selected)).toEqual([7]);
  expect(request).toHaveBeenCalledTimes(4);
  await reader.detach();
});
