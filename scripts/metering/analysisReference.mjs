// Independent scalar reference. No application FFT, filter bank or display math.
const tau = 2 * Math.PI;
export const displayOffset = 16.5;
export const powerDb = (value) => 10 * Math.log10(value);
export const scaleFor = (rate) => rate / (rate % 48000 === 0 ? 48000 : 44100);

// Analysis v2 targets from the reviewed scalar calculations (0f0ba7b7), never
// measured output. Platform math can change the last bits of the windowed DFT.
// Share each target between the live and packed-history checks.
const reviewedTargets = {
  "spectrum/44100/off-bin": { "level @ 1388.8916015625 Hz": -10.047164314625704 },
  "stereo/phase-90": { c: -9.02790546561878e-11, correlation: -1.4451704910416208e-9 },
  "stereo/phase-minus-90": { c: 9.027647563654431e-11, correlation: 1.4451292065698375e-9 },
  "stereo/noise": {
    pl: 0.0000010961945209570572,
    c: -0.0000011735691334983148,
    correlation: -0.4378250027469801,
    monoLossDb: -3.897715310252465,
    msRatioDb: 2.7534504691645605,
  },
};

export function dftTarget(id, metric, calculated, tolerance) {
  const reviewed = reviewedTargets[id]?.[metric];
  if (reviewed === undefined) return calculated;
  // Check the independent calculation to one billionth of the measurement
  // budget, including cross-power near zero. Never apply this to observations.
  if (!Number.isFinite(calculated) || Math.abs(calculated - reviewed) > tolerance * 1e-9)
    throw new Error(`Analysis reference drift for ${id} ${metric}: ${calculated} vs ${reviewed}`);
  return reviewed;
}

// Final complete symmetric Hann window. The transform publishes peak amplitudes,
// normalized by N, with a single copy of DC and Nyquist.
export function dft(samples, size, bin) {
  let re = 0;
  let im = 0;
  const start = samples.length - size;
  if (start < 0) throw new RangeError("Incomplete reference window");
  for (let i = 0; i < size; i++) {
    const x = samples[start + i] * Math.sin((Math.PI * i) / (size - 1)) ** 2;
    const angle = (tau * bin * i) / size;
    re += x * Math.cos(angle);
    im -= x * Math.sin(angle);
  }
  const gain = (bin === 0 || bin === size / 2 ? 1 : 2) / size;
  return { re: re * gain, im: im * gain };
}

export function power({ re, im }) {
  return re * re + im * im;
}

// Blend power densities over one third octave in log frequency.
export function density(samples, rate, hz) {
  function resolution(size) {
    const n = size * scaleFor(rate);
    const width = rate / n;
    const k = Math.floor(hz / width);
    const fraction = hz / width - k;
    const a = power(dft(samples, n, k));
    const b = power(dft(samples, n, k + 1));
    return (a * (1 - fraction) + b * fraction) / width;
  }
  const transition = (at) => Math.min(1, Math.max(0, 0.5 + 3 * Math.log2(hz / at)));
  const lo = transition(200);
  const hi = transition(2000);
  return (
    (lo < 1 ? (1 - lo) * resolution(16384) : 0) +
    (lo > hi ? (lo - hi) * resolution(4096) : 0) +
    (hi > 0 ? hi * resolution(1024) : 0)
  );
}

// A finite time-domain scope can disagree with an ideal infinite-duration cosine.
// Correlation includes every pair in the last 300 ms, independently of SVG point spacing.
export function scopeReference(left, right, rate) {
  let ll = 0,
    rr = 0,
    lr = 0;
  const start = Math.max(0, left.length - Math.round(0.3 * rate));
  for (let i = start; i < left.length; i++) {
    ll += left[i] ** 2;
    rr += right[i] ** 2;
    lr += left[i] * right[i];
  }
  // The scope reports zero below its correlation denominator floor.
  const denominator = Math.sqrt(ll * rr);
  return denominator > 1e-9 ? lr / denominator : 0;
}

export function stereoReference(left, right, rate, hz) {
  const size = 4096 * scaleFor(rate);
  const bin = Math.round((hz * size) / rate);
  const a = dft(left, size, bin);
  const b = dft(right, size, bin);
  const pl = power(a),
    pr = power(b);
  // JSON cannot preserve negative zero when one channel is silent.
  const c = pl && pr ? a.re * b.re + a.im * b.im : 0;
  const mid = (a.re + b.re) ** 2 + (a.im + b.im) ** 2;
  const side = (a.re - b.re) ** 2 + (a.im - b.im) ** 2;
  return {
    pl,
    pr,
    c,
    position: (pl - pr) / (pl + pr),
    correlation: pl && pr ? c / Math.sqrt(pl * pr) : null,
    monoLossDb: powerDb(mid / (Math.sqrt(pl) + Math.sqrt(pr)) ** 2),
    msRatioDb: powerDb(side / mid),
    energyDb: powerDb(pl + pr) + displayOffset,
  };
}

export function dialogueReference() {
  const blocks = [-28, -23, -18].flatMap((level) => Array(30).fill(10 ** (level / 10)));
  // Every complete 400 ms programme window survives both gates in this fixture.
  let total = 0;
  for (let i = 3; i < blocks.length; i++) {
    total += (blocks[i] + blocks[i - 1] + blocks[i - 2] + blocks[i - 3]) / 4;
  }
  const dl = powerDb((blocks[0] + blocks[89]) / 2);
  return {
    dialogueLoudnessLufs: dl,
    loudnessToDialogueRatioLu: powerDb(total / 87) - dl,
    dialogueCoveragePercent: (100 * 60) / 90,
    dialogueRangeLu: 10,
  };
}
