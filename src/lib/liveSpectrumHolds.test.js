import { expect, it } from "vitest";
import { FrameIntake } from "./FrameIntake.js";

it("advances hidden paired Decay between visual ticks and restarts on mode changes", () => {
  const intake = new FrameIntake({ live: true });
  const holds = intake.liveSpectrumHolds;
  const a = { panelId: "a", key: "lr", mode: "decay" };
  const b = { panelId: "b", key: "lr", mode: "hold" };
  holds.reconcile([a, b]);
  const push = (timestampMs, left, right) =>
    intake.pushFrame(
      {
        timestampMs,
        spectrumResultsByKey: {
          lr: {
            bandCentersHz: [1000],
            smoothDb: [left],
            smoothDbB: [right],
            peakDb: [0],
            peakDbB: [0],
          },
        },
      },
      10,
      48000
    );
  push(40, -10, -40);
  push(1040, -50, -20);
  holds.reconcile([b, a]);
  push(2190, -80, -70);
  const decay = holds.read("a", "lr", "decay");
  expect(decay.primary[0]).toBeCloseTo(-24.55169, 5);
  expect(decay.secondary[0]).toBeCloseTo(-20.399067, 5);
  expect(holds.read("b", "lr").primary[0]).toBe(-10);
  holds.reconcile([{ ...a, mode: "hold" }, b]);
  expect(holds.read("a", "lr").primary).toBeNull();
  holds.reconcile([a, b]);
  push(2200, -80, -70);
  expect(holds.read("a", "lr", "decay").primary[0]).toBe(-80);
  expect(holds.read("b", "lr").primary[0]).toBe(-10);
});
