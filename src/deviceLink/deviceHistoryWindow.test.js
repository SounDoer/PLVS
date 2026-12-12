import { describe, expect, it } from "vitest";
import { deviceHistoryWindow, fileDeviceTimeViewport } from "./deviceHistoryWindow.js";

describe("deviceHistoryWindow", () => {
  it("takes the window and the scroll-back offset in whole history rows, with the desktop's labels", () => {
    const view = deviceHistoryWindow({}, { windowSec: 19.21, offsetSec: 15.6 });
    expect(view).toMatchObject({
      windowSec: 19.2,
      offsetSec: 15.6,
      visibleSamples: 192,
      offsetSamples: 156,
    });
    // Oldest first, counted back from the live end: 34.8 s ago to 15.6 s ago.
    expect(view.timeTicks).toEqual(["35s", "30s", "25s", "20s", "16s"]);
  });

  it("is the live end without a time viewport", () => {
    const view = deviceHistoryWindow({ historyWindowSec: 30 }, null);
    expect(view).toMatchObject({ windowSec: 30, offsetSec: 0, offsetSamples: 0 });
  });
});

describe("File display timeline", () => {
  const history = Array.from({ length: 1201 }, (_, i) => ({ timestampMs: 90000 + 100 * i }));

  it.each(["loudness", "waveform", "spectrogram"])(
    "labels %s with absolute file position after zoom and pan",
    (module) => {
      const view = fileDeviceTimeViewport(
        module,
        {},
        { windowSec: 30, offsetSec: 20 },
        history,
        null
      );
      expect(deviceHistoryWindow({}, view)).toMatchObject({
        offsetSamples: 200,
        visibleSamples: 300,
        timeTicks: ["2m40s", "2m48s", "2m55s", "3m3s", "3m10s"],
      });
    }
  );

  it("fits a short file into the requested window and clamps pan", () => {
    const short = Array.from({ length: 24 }, (_, i) => ({ timestampMs: 100 * i }));
    const { fileWindow } = fileDeviceTimeViewport(
      "spectrogram",
      {},
      { windowSec: 60, offsetSec: 8 },
      short,
      null
    );
    expect(fileWindow).toMatchObject({
      windowSec: 5,
      offsetSec: 0,
      timeTicks: ["0s", "1s", "1s", "2s", "2s"],
      mediaRange: { startSec: 0, endSec: 2.3 },
    });
  });
});
