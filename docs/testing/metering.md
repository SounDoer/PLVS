# Metering reports

Run these developer checks from a prepared PLVS checkout. No desktop window or capture device is needed. Test inputs and observations stay local. The Rust observation writer is compiled only for tests. The commands use the same verified FFmpeg sidecar setup as other repository checks.

## Generated signals

```sh
npm run verify:metering
```

The default `--suite core` needs no publisher material. It runs one explicitly selected Rust test and requires fresh numeric output. The Node runner evaluates 13 comparisons across four cases at 48 kHz. Core case set 3 requires a new baseline because both mono cases now require native loudness.

| Signal                                                                 | Expected readings                                                                                                                                                                      |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One second of 1 kHz at −23 dBFS per channel, in phase                  | Sample peak −23 dBFS, final 400 ms left RMS −26.01030 dBFS, Live and File Integrated within 0.1 LU of −23 LUFS                                                                         |
| One channel of the same tone                                           | Live with and without unit weight and the File summary with inferred or explicit Mono each read −26.01030 LUFS within 0.1 LU. File sample and True Peak match the stereo tone exactly. |
| 4,032 frames of 1.5 kHz at amplitude 0.5 with 0°, 90° and 180° offsets | Vectorscope correlation +1, 0 and −1 within 0.000001                                                                                                                                   |

The first tone has sampled extrema and an integer number of cycles in the RMS window. Allow 0.00001 dB for floating point representation of peak and RMS. The phase signal covers 126 periods at both the PCM rate and the scope's six-frame stride. The tolerance covers numerical rounding. This check makes no claim about arbitrary windows or frequencies. Live means a meter fed directly from PCM in this suite.

### Mono reproduction

Measure the channels supplied to the meter. One Mono channel contributes its weighted energy once. This keeps Live, File sessions and internal summaries consistent regardless of the file's channel mask. Loudness weights do not scale peak measurements. The legacy L/R peak fields still mirror Mono. Mix routing and playback compensation are upstream of this rule.

Run `npm run verify:loudness-reference` with a full FFmpeg. The independent Mono reference is `ebur128=dualmono=0`. The `dualmono=1` control reads about 3.01 LU higher when the same blocks survive gating. Near the absolute gate the selected blocks can change, so remeasure the source instead of applying a fixed correction to old results.

## Analysis signals

```sh
npm run verify:metering -- --suite analysis
```

The [generated cases](../../scripts/metering/analysisSignals.mjs) send interleaved Float32 PCM through the Rust meter and frame encoder. The runner decodes the first and final observations with the app's wire reader and applies the frontend calculations. The sample clock drives DSP time and frame emission is forced at chunk boundaries. This isolates calculation and transport from real-time scheduling. The [scalar references](../../scripts/metering/analysisReference.mjs) use the original samples independently of the app FFT and display code.

- **Spectrum** uses Speed 0, no octave smoothing and zero tilt. At 44.1 and 48 kHz, symmetric Hann windows have 16,384, 4,096 and 1,024 samples. Double and quadruple the lengths at the corresponding higher rates through 192 kHz. Divide squared one-sided amplitudes by bin width, blend densities across one third octave around 200 and 2,000 Hz, then add 16.5 dB after log conversion. Compare selected frequencies within 0.01 dB, including 20 Hz and 20 kHz. Sum nine midrange bins in linear units after reversing the display conversion. For a coherent sine of peak A, check against both the DFT sum and A² × 3/8 × (1 − 1/N). Peak candidates must land within 0.05 local bins on the selected tones. The off-bin tones have a 0.375-bin offset. Noise checks use seeded finite records.
- **Vectorscope and Stereo Map** use the requested pair with a decoy channel. Compare the scope's 4,096-frame window at stride six, its rounded path coordinate and the active band's complex powers separately. Check the four derived modes before and after history packing. Allow the live arithmetic budget plus half a 12-bit code step for history (0.00027 in ratios and 0.029 dB overall). Opacity uses 13 ramp codes with a 0.039 allowance. Hidden, fully opaque, undefined and infinite states are exact. A pan checks Hold and stale updates after Clear.
- **Spatial Scope** uses 7.1.4 role bursts and sustained tones. Check 400 ms RMS, energy-weighted bed and height centres, visibility, spoke radii and the 40 ms overlay boundary. LFE contributes to its physical RMS only. The 1 kHz tone checks the dominant overlay band.
- **Dialogue** injects a fixed speech mask into the Live and File integrator configurations. The first and last thirds of 90 blocks contain speech. Check dialogue loudness, programme-to-dialogue difference, coverage and range through the report builder within 0.01 of the stated unit.

These are engineering limits for the selected signals. For separate detection results, build the harness as shown below and run `npm run benchmark:dialogue -- --disjoint`. Review the [corpus scope](../../fixtures/dialogue-benchmark/README.md) and the per-scene table in `artifacts/dialogue-benchmark/disjoint/summary.md`. Keep the original JSON for missing estimates and downstream measurement errors. A complete detector run carries no accuracy verdict.

## Official File signals

Prepare the [original publisher inputs](../visual-and-capture-validation.md#file-layouts-and-official-audio-references) under a local media root. The full report verifies four SHA-256 hashes before decoding. Keep the source files outside Git and follow the publishers' terms. Build the current harness first.

```sh
npm run ffmpeg:fetch
cargo build --manifest-path src-tauri/Cargo.toml --profile harness --bin plvs --features capture-harness
npm run verify:metering -- --suite official --media "/path/to/test-media"
```

The [case manifest](../../scripts/metering/cases.mjs) selects 73 inputs. A complete passing run has 65 judged cases, 77 comparisons and eight additional observations.

- [EBU v5.0](https://tech.ebu.ch/publications/ebu_loudness_test_set) supplies 70 WAVs. There are 68 File summary checks across 62 files under [Tech 3341](https://tech.ebu.ch/docs/tech/tech3341.pdf) and [Tech 3342](https://tech.ebu.ch/docs/tech/tech3342.pdf) v4 Table 1. Two programme files contribute to both tables. Loudness uses ±0.1 LU, LRA ±1 LU and True Peak −0.4 to +0.2 dB.
- Four additional EBU files require continuous S/M observations or successive maxima (3341 cases 9, 11, 12 and 14). The other four are supplemental sines and mono listening noise. All eight are decoded and recorded without a summary verdict. Synthetic temporal checks live in [ebu_conformance.rs](../../src-tauri/src/dsp/ebu_conformance.rs).
- The two ITU channel checks verify the sole active role. LFE alone must produce a finite True Peak and null Integrated. Left surround uses a 0.1 LU comparison margin around −23 LUFS. The EBU 7.1.4 ADM signal checks all 12 decoded channels and the bundled decoder's unknown layout.

The existing `npm run verify:official-audio -- "/path/to/test-media"` remains a quick seven-case console check. Its cases overlap the full suite. The [independent FFmpeg comparison](../visual-and-capture-validation.md#file-layouts-and-official-audio-references) uses a separate full FFmpeg build.

## Official timing signals

```sh
npm run verify:metering -- --suite timing --media "/path/to/test-media"
```

This suite requires only the verified EBU archive from the same media root. It decodes each stereo WAV once and replays the same PCM in 100 ms steps through Live loudness statistics and the File history pipeline. Live times follow the input sample clock. File times come from the emitted checkpoints, including the final batch. Each path must supply all 1,610 updates across the four signals.

| Tech 3341 case | Checks per path                               | Target                             |
| -------------- | --------------------------------------------- | ---------------------------------- |
| 9              | 121 Short-Term readings from 3 s through 15 s | −23 LUFS                           |
| 11             | 20 successive Short-Term maxima every 6 s     | −38 through −19 LUFS in 1 LU steps |
| 12             | 91 Momentary readings from 1 s through 10 s   | −23 LUFS                           |
| 14             | 20 successive Momentary maxima every 800 ms   | −38 through −19 LUFS in 1 LU steps |

The report checks 504 values within ±0.1 LU and eight timelines. The maximum tests apply to Live in Tech 3341. The corresponding File checks are additional regressions. A correct final maximum alone cannot pass. Inspect the first failure and the largest error per path in Markdown, then the individual readings in JSON.

## Reading and comparing runs

The command prints the Markdown report path. The adjacent `report.json` contains full precision and case metadata under `artifacts/metering/<git-sha>/<run-id>/`. The report records working changes at startup. Use a clean checkout for revision-specific claims.

Append `--baseline "/path/to/earlier/report.json"` to any invocation to list changes against a prior passing run. Match suite, schema, case set, selected inputs, platform, build mode and decoder. Increment the case-set version in [the runner](../../scripts/verify-metering.mjs) when signals, references or observation semantics change. Compare the same input configuration across builds. An incompatible baseline blocks the requested comparison.

A delta is the observed value minus the reference. Baseline change is the new value minus the earlier reading. Changes to observed-only Integrated values also appear in the comparison. Only the case limits determine the measurement verdict. The numeric checks include their limits. A missing numerical value fails unless the case explicitly requires null. Missing input, a stale harness or an unsuccessful decoder blocks verification. A failed or blocked run exits nonzero. Only judged cases count as passes.

These checks do not certify a meter or exercise the real capture route, display pixels or long-run drift. Follow the [QA map](README.md) for those boundaries.
