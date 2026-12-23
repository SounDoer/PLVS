// The archive names, including repeated .wav suffixes, are part of the v5.0 inventory.
export const media = {
  ebu: {
    file: "loudness/ebu/ebu-loudness-test-setv05.zip",
    sha256: "9cc500b4df83f7c21855c74dce795ef5209a752bf884253ae57d0ce512efb062",
  },
  lfe: {
    file: "loudness/itu-r/R11020000010011ZIPM.zip",
    sha256: "9a5cec96b81760102850443ffd2d302fdd9d013d37d47d59726a2cff1be265e9",
  },
  ls: {
    file: "loudness/itu-r/R11020000010012ZIPM.zip",
    sha256: "9b083c40a559dfcf23d94be353a001fe716f7f5fd388a4e2b578c390a798d840",
  },
  adm: {
    file: "channel-layouts/ebu/channels_7_1_4_adm_bsldet.wav",
    sha256: "b51dcfc068f67a9fec5937e64fc8c9490db57b7b7b72e81040b07638c83b6406",
  },
};

function numeric(metric, unit, expected, below, above = below) {
  return { metric, unit, expected, min: expected - below, max: expected + above };
}
const loudness = (metric, expected = -23) => numeric(metric, "LUFS", expected, 0.1);
const integrated = loudness("integratedLufs");
// One active channel of the stereo tone contributes half its total energy.
const monoLevel = -23 - 10 * Math.log10(2);
const range = (value) => numeric("lra", "LU", value, 1);

export const coreCases = [
  {
    id: "tone",
    reference: "48 kHz stereo, 1 s, 1 kHz sine at -23 dBFS per channel, in phase",
    checks: [
      // A coherent sine has sampled extrema and RMS = peak / sqrt(2).
      // Allow Float32 conversion noise for peak and the final 400 ms RMS.
      numeric("samplePeak", "dBFS", -23, 0.00001),
      numeric("rmsLeft", "dBFS", -23 - 10 * Math.log10(2), 0.00001),
      loudness("fileIntegrated"),
      loudness("liveIntegrated"),
    ],
  },
  {
    id: "mono",
    reference: "One channel of the core tone, measured once with native Mono weighting",
    checks: [
      loudness("fileIntegrated", monoLevel),
      loudness("liveIntegrated", monoLevel),
      loudness("liveWeightedIntegrated", monoLevel),
      // Both inputs carry exactly the same PCM and use identical peak filters.
      numeric("sameStereoPeakDelta", "dB", 0, 0),
      numeric("sameStereoTruePeakDelta", "dB", 0, 0),
    ],
  },
  {
    id: "mono/summary-layout",
    reference: "Same tone with an explicit Mono layout in the File summary",
    checks: [loudness("integratedLufs", monoLevel)],
  },
  {
    id: "phase",
    reference: "48 kHz stereo, 4032 frames at 1500 Hz, amplitude 0.5, correlation = cos(phase)",
    // 126 coherent periods. Allow rounding in the products and normalized sum.
    checks: [
      numeric("inPhase", "ratio", 1, 1e-6),
      numeric("quadrature", "ratio", 0, 1e-6),
      numeric("opposed", "ratio", -1, 1e-6),
    ],
  },
];

function ebu(id, name, checks, reason) {
  return {
    id,
    source: "ebu",
    name: "seq-" + name,
    reference: "EBU Tech 3341/3342 v4 Table 1",
    checks,
    reason,
  };
}

const programmes = [
  ebu("3341/7+3342/5", "3341-7_seq-3342-5-24bit.wav", [integrated, range(5)]),
  ebu("3341/8+3342/6", "3341-2011-8_seq-3342-6-24bit-v02.wav", [integrated, range(15)]),
];

function offsetCases(number, metric) {
  return Array.from({ length: 20 }, (_, i) => {
    const extra = number === 13 && i >= 2 ? ".wav" : "";
    return ebu(`3341/${number}/${i + 1}`, `3341-${number}-${i + 1}-24bit.wav${extra}`, [
      loudness(metric),
    ]);
  });
}

export const officialCases = [
  ...[-23, -33].map((level, i) =>
    ebu(
      `3341/${i + 1}`,
      `3341-${i + 1}-16bit.wav`,
      ["integratedLufs", "mMaxLufs", "stMaxLufs"].map((metric) => loudness(metric, level))
    )
  ),
  ...[3, 4, 5].map((n) => ebu(`3341/${n}`, `3341-${n}-16bit-v02.wav`, [integrated])),
  ebu("3341/6/5ch", "3341-6-5channels-16bit.wav", [integrated]),
  ebu("3341/6/6ch", "3341-6-6channels-WAVEEX-16bit.wav", [integrated]),
  ...programmes,
  ebu("3341/9", "3341-9-24bit.wav", [], "Requires continuous S readings"),
  ...offsetCases(10, "stMaxLufs"),
  ebu("3341/11", "3341-11-24bit.wav", [], "Requires successive S maxima"),
  ebu("3341/12", "3341-12-24bit.wav", [], "Requires continuous M readings"),
  ...offsetCases(13, "mMaxLufs"),
  ebu("3341/14", "3341-14-24bit.wav.wav", [], "Requires successive M maxima"),
  ...Array.from({ length: 9 }, (_, i) => {
    const n = i + 15;
    return ebu(`3341/${n}`, `3341-${n}-24bit.wav.wav`, [
      numeric("truePeakMaxDbtp", "dBTP", n <= 18 ? -6 : n === 19 ? 3 : 0, 0.4, 0.2),
    ]);
  }),
  ...[10, 5, 20, 15].map((value, i) =>
    ebu(`3342/${i + 1}`, `3342-${i + 1}-16bit.wav`, [range(value)])
  ),
  ...[20, 26, 40].map((level) => ({
    id: `sine/${level}`,
    source: "ebu",
    name: `1kHz Sine -${level} LUFS-16bit.wav`,
    checks: [],
    reason: "Supplemental sine",
  })),
  {
    id: "listening/mono",
    source: "ebu",
    name: "EBU-reference_listening_signal_pinknoise_500Hz_2kHz_R128.wav",
    checks: [],
    reason: "Mono listening signal",
  },
  {
    id: "2217/LFE",
    source: "lfe",
    name: "1770-2_Comp_23LKFS_ChannelCheckLFE.wav",
    reference: "ITU-R BS.2217",
    checks: [
      { metric: "active", expected: "LFE" },
      { metric: "integratedLufs", expected: null },
      { metric: "truePeakMaxDbtp", unit: "dBTP", finite: true },
    ],
  },
  {
    id: "2217/Ls",
    source: "ls",
    name: "1770-2_Comp_23LKFS_ChannelCheckLs.wav",
    reference: "ITU-R BS.2217",
    // Comparison margin for the rounded surround reference.
    checks: [{ metric: "active", expected: "Ls" }, integrated],
  },
  {
    id: "adm/7.1.4",
    source: "adm",
    name: "EBU QC 7.1.4 ADM WAV",
    reference: "PLVS bundled decoder",
    checks: [
      { metric: "channelCount", expected: 12 },
      { metric: "audible", expected: 12 },
      { metric: "loudnessLayout", expected: "unknown" },
      { metric: "loudnessLayoutKnown", expected: false },
    ],
  },
];

export const quickCases = officialCases.filter(({ id }) =>
  ["3341/1", "3341/4", "3341/16", "3342/1", "2217/LFE", "2217/Ls", "adm/7.1.4"].includes(id)
);
