import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { floatWav } from "../marketing/homepage-audio.mjs";

export const rate = 48000;
export const sweepHz = [750, 937.5, 1125, 1312.5, 1500, 1687.5];
export const settings = {
  requests: {
    spectrum: [0, 1].map((ch) => ({
      key: ch === 0 ? "left" : "right",
      channel: { type: "single", ch },
      view: "combined",
      speedPercent: 0,
      octaveSmoothing: "off",
    })),
    vectorscope: [],
    stereoMap: [],
    spatialFrequency: false,
    spectralWaveform: true,
  },
  dialogue: { enabled: false },
};

function tone(frames, generate) {
  const pcm = new Float32Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    const sin = (hz) => Math.sin((2 * Math.PI * hz * i) / rate);
    generate(pcm, 2 * i, sin);
  }
  return pcm;
}

export function displaySignals() {
  const pulses = new Float32Array(21600 * 2);
  // Straddle Live blocks, File checkpoints and the final short checkpoint.
  for (const [i, ch, x] of [
    [0, 0, 0.125],
    [255, 0, 0.75],
    [256, 0, -0.5],
    [511, 1, -0.375],
    [4799, 1, 0.5],
    [4800, 0, -0.625],
    [9599, 0, 0.875],
    [9600, 1, -0.75],
    [14399, 1, 0.25],
    [14400, 0, 0.375],
    [19199, 0, -0.25],
    [19200, 1, 0.625],
    [21503, 0, -0.9375],
    [21599, 1, 0.9375],
  ])
    pulses[2 * i + ch] = x;
  const sweep = tone(19200 * sweepHz.length, (pcm, j, sin) => {
    pcm[j] = 0.25 * sin(sweepHz[Math.floor(j / 38400)]);
    pcm[j + 1] = 0.125 * sin(3000);
  });
  const levels = tone(rate * 4, (pcm, j, sin) => {
    pcm[j] = 0.125 * sin(750) + 0.0625 * sin(1500);
    pcm[j + 1] = 0.0625 * sin(3000);
  });
  return { pulses, sweep, levels };
}

export async function writeSignals(dir, signals) {
  await writeFile(join(dir, "settings.json"), JSON.stringify(settings));
  for (const [id, samples] of Object.entries(signals))
    await writeFile(join(dir, id + ".wav"), floatWav(samples, 2, rate));
}
