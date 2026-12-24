import { expect, it } from "vitest";
import { analyze, checkHash } from "./official.mjs";
import { media } from "./cases.mjs";

it("rejects a corrupted publisher archive before decoding", () => {
  expect(() => checkHash(new Uint8Array([1, 2]), media.ebu)).toThrow(/SHA-256 mismatch/);
});

it("rejects a failed analysis even when stdout contains JSON", () => {
  expect(() =>
    analyze("plvs", "input.wav", "bin", () => ({
      status: 1,
      stderr: "decoder failure",
      stdout: "{}",
    }))
  ).toThrow(/decoder failure/);
});

it("rejects an empty observation window even if the decoder exited successfully", () => {
  const stdout = JSON.stringify({ source: { durationMs: 0 }, summary: { channelPeaks: [] } });
  expect(() => analyze("plvs", "input.wav", "bin", () => ({ status: 0, stdout }))).toThrow(
    /Empty decoded/
  );
});

it.each([undefined, null, 0, 1500, 2100])(
  "rejects decoded duration %s for a 2000 ms publisher signal",
  (durationMs) => {
    const source = { durationMs: 2000, selectedTrack: { channels: 1 } };
    const summary = { durationMs, channelPeaks: [{ samplePeakMaxDb: 0 }] };
    const stdout = JSON.stringify({ source, summary });
    expect(() => analyze("plvs", "input.wav", "bin", () => ({ status: 0, stdout }))).toThrow(
      /decoded duration/
    );
  }
);

it("treats digital zero dB as a real peak and records only measurement metadata", () => {
  const payload = {
    source: {
      fileName: "private.wav",
      durationMs: 2000,
      selectedTrack: { channels: 2, sampleRateHz: 48000, title: "private" },
    },
    summary: {
      durationMs: 2000,
      channelPeaks: [
        { label: "L", samplePeakMaxDb: null },
        { label: "R", samplePeakMaxDb: 0 },
      ],
    },
  };
  const result = analyze("plvs", "input.wav", "bin", () => ({
    status: 0,
    stdout: JSON.stringify(payload),
  }));
  expect(result.values).toMatchObject({ active: "R", audible: 1 });
  expect(result.input).toMatchObject({
    sampleRateHz: 48000,
    channels: 2,
    durationMs: 2000,
    decodedDurationMs: 2000,
  });
  expect(JSON.stringify(result)).not.toContain("private");
  for (const invalid of [undefined, "silent"]) {
    const broken = structuredClone(payload);
    broken.summary.channelPeaks[0].samplePeakMaxDb = invalid;
    expect(() =>
      analyze("plvs", "input.wav", "bin", () => ({ status: 0, stdout: JSON.stringify(broken) }))
    ).toThrow(/channel peaks/);
  }
  payload.summary.channelPeaks.shift();
  expect(() =>
    analyze("plvs", "input.wav", "bin", () => ({ status: 0, stdout: JSON.stringify(payload) }))
  ).toThrow(/channel peaks/);
});
