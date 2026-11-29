import { describe, expect, it } from "vitest";
import { deviceHistoryWindow } from "./deviceHistoryWindow.js";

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
