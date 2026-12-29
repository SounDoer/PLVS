# Metering reports

Run these developer checks from a prepared PLVS checkout. No desktop window or capture device is needed. Publisher inputs and raw developer reports stay local. The Rust observation writer is compiled only for tests. The commands use the same verified FFmpeg sidecar setup as other repository checks.

## Automated acceptance

The Linux native CI job runs core, analysis and display on generated samples. Stable releases
also require [Metering Acceptance](../../.github/workflows/metering-acceptance.yml) for the
release commit on Windows x64, Apple Silicon macOS and Linux x64. A standalone dispatch on
`main` accepts one full commit SHA reachable from `main`. It exercises the same suites and
produces a review artifact. A release always runs its own checks.

Provision each `plvs-rig` runner under the account that runs the service.

1. Install the [four publisher inputs](../visual-and-capture-validation.md#file-layouts-and-official-audio-references)
   under `~/.plvs/test-media` or set `PLVS_METERING_MEDIA` to their root outside the checkout.
   Keep the relative paths and hashes in [cases.mjs](../../scripts/metering/cases.mjs). Obtain
   permitted copies on each machine and retain the publisher credits. Never upload the audio.
2. Provide a full FFmpeg with `ebur128` on the service PATH or set `PLVS_REFERENCE_FFMPEG` to
   its executable. Check `ffmpeg -hide_banner -filters` under that account. Restart the service
   after changing its environment. The bundled decoder cannot serve as this reference.
3. Dispatch the workflow after runner changes. It builds the harness, measures core, official,
   timing, analysis and display, then requires both named Rust reference tests. A missing input,
   wrong hash, partial timeline, unavailable reference or failing check stops acceptance.
   Use the failing case, measured value and limits in the log to rerun the relevant command below.
   Use the raw local reports for compatible baseline comparisons.

The hosted collector rechecks the three projections against the candidate's rules and matches the
version, SHA, workflow run and platform. Only passing public fields go into `metering.json`.
Eight observation-only inputs and the separate FFmpeg reference tests do not increase the
comparison count. A rule change also requires review of the website methodology. Capture
acceptance, long-run drift and speech detection remain separate.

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

The first tone has sampled extrema and an integer number of cycles in the RMS window. Allow 0.00001 dB for floating point representation of peak and RMS. The phase signal covers 126 periods within the correlation window. The tolerance covers numerical rounding. This check makes no claim about arbitrary windows or frequencies. Live means a meter fed directly from PCM in this suite.

### Mono reproduction

Measure the channels supplied to the meter. One Mono channel contributes its weighted energy once. This keeps Live, File sessions and internal summaries consistent regardless of the file's channel mask. Loudness weights do not scale peak measurements. The legacy L/R peak fields still mirror Mono. Mix routing and playback compensation are upstream of this rule.

Run `npm run verify:loudness-reference` with a full FFmpeg. On Windows first set `$env:PLVS_REFERENCE_FFMPEG = (Get-Command ffmpeg.exe).Source` in PowerShell. Cargo can prepend the bundled decoder to PATH. The independent Mono reference is `ebur128=dualmono=0`. The `dualmono=1` control reads about 3.01 LU higher when the same blocks survive gating. Near the absolute gate the selected blocks can change, so remeasure the source instead of applying a fixed correction to old results.

## Analysis signals

```sh
npm run verify:metering -- --suite analysis
```

The [generated cases](../../scripts/metering/analysisSignals.mjs) send interleaved Float32 PCM through the Rust meter and frame encoder. The runner decodes the first and final observations with the app's wire reader and applies the frontend calculations. The sample clock drives DSP time and frame emission is forced at chunk boundaries. This isolates calculation and transport from real-time scheduling. The [scalar references](../../scripts/metering/analysisReference.mjs) use the original samples independently of the app FFT and display code.

Analysis case set 2 keeps the full-precision reference values already reviewed for the Accuracy page.
For the off-bin 44.1 kHz tone, ±90° stereo pairs and seeded stereo noise, native math libraries can
produce slightly different DFT targets. The generator recomputes those targets and blocks drift
larger than one billionth of the corresponding measurement tolerance before using the reviewed value.
This check applies only to reference generation. Observations retain full precision, all measurement
limits stay unchanged and the collector requires exact rule equality. When changing the references,
review the case set and website methodology together. The public evidence test fingerprints the
published rules without observations.

Older Analysis v2 baselines from Apple Silicon can contain platform-specific targets even when
the case-set version matches. If `--baseline` reports an inconsistent comparison for an affected
case, keep the original report and rerun the same Analysis selection without `--baseline` on
the updated build. Use the new passing report for future comparisons. Do not edit prior results.

- **Spectrum** uses Speed 0, no octave smoothing and zero tilt. At 44.1 and 48 kHz, symmetric Hann windows have 16,384, 4,096 and 1,024 samples. Double and quadruple the lengths at the corresponding higher rates through 192 kHz. Divide squared one-sided amplitudes by bin width, blend densities across one third octave around 200 and 2,000 Hz, then add 16.5 dB after log conversion. Compare selected frequencies within 0.01 dB, including 20 Hz and 20 kHz. Sum nine midrange bins in linear units after reversing the display conversion. For a coherent sine of peak A, check against both the DFT sum and A² × 3/8 × (1 − 1/N). Peak candidates must land within 0.05 local bins on the selected tones. The off-bin tones have a 0.375-bin offset. Noise checks use seeded finite records.
- **Vectorscope and Stereo Map** use the requested pair with a decoy channel. Analysis case set 2 checks correlation over every pair in the last 300 ms. The rounded path coordinate still uses the 4,096-frame display window at stride six. Compare the active band's complex powers separately. Check the four derived modes before and after history packing. Allow the live arithmetic budget plus half a 12-bit code step for history (0.00027 in ratios and 0.029 dB overall). Opacity uses 13 ramp codes with a 0.039 allowance. Hidden, fully opaque, undefined and infinite states are exact. A pan checks Hold and stale updates after Clear.
- **Spatial Scope** uses 7.1.4 role bursts and sustained tones. Check 400 ms RMS, energy-weighted bed and height centres, visibility, spoke radii and the 40 ms overlay boundary. LFE contributes to its physical RMS only. The 1 kHz tone checks the dominant overlay band.
- **Dialogue** injects a fixed speech mask into the Live and File integrator configurations. The first and last thirds of 90 blocks contain speech. Check dialogue loudness, programme-to-dialogue difference, coverage and range through the report builder within 0.01 of the stated unit.

These are engineering limits for the selected signals. For separate detection results, build the harness as shown below and run `npm run benchmark:dialogue -- --disjoint`. Review the [corpus scope](../../fixtures/dialogue-benchmark/README.md) and the per-scene table in `artifacts/dialogue-benchmark/disjoint/summary.md`. Keep the original JSON for missing estimates and downstream measurement errors. A complete detector run carries no accuracy verdict.

## Display and export checks

```sh
npm run verify:metering -- --suite display
```

The [display suite](../../scripts/metering/display.mjs) generates three 48 kHz stereo float WAVs. Live receives the PCM in 100 ms chunks on a controlled arrival clock. File uses the real probe, decoder and analysis session. Both paths encode frames and the runner decodes them with the desktop wire reader and grid cache. Use a prepared checkout with the verified FFmpeg sidecars. The suite needs no running app.

- **Waveform** uses impulses around 256-sample blocks, 100 ms checkpoints and the last sample. The report lists minima and maxima in L min, L max, R min, R max order. It compares exact Float32 extrema against a PCM scan. Live publishes 21,504 samples in complete blocks. File includes all 21,600. Check both a frozen snapshot and a later retained range. The two-tone centroid is 900 Hz from a 4:1 power ratio. The right channel carries 3 kHz.
- **Spectrogram** follows six 400 ms steps on the left and a constant right channel. The test deliberately drops four checkpoints in the display input. The gap must stay blank in the 2D image buffer and open in the 3D mesh. It checks the cursor against the painted timestamp, including after rollover. Levels use centi-dB history with 3 dB/octave Tilt anchored at 1 kHz. Check quantization before Tilt and compare both numeric values and rounded labels.
- **Stats** compares the four-second interval from reset. An unrounded reading below −18.6 LUFS displays as −18.6. A strict less-than rule at −18.6 must pass and one at −18.5 must fail. The report also checks PLR, PSR, channel peaks, sample positions, the Live inspection model, JSON and CSV. Numerical stage differences allow 10⁻⁹ for serialization and summation. Precision and detector error flags are injected separately. These cases test the display response to the flags.

For desktop review run `npm run desktop:dev` in the same checkout. The `displaySignals` and `writeSignals` exports from [the generator](../../scripts/metering/displaySignals.mjs) can recreate the inputs in a temporary directory. Follow the [Agent Control workflow](../user/cli.md#agent-workflow). Inspect Live freshness with `measurement inspect`. For File, wait for the accepted run ID, compare the report and statistics CSV, then inspect `measurement spectrum --panel-id <id> --resolution full` on the visible panel. On `sweep.wav` the 0.8 and 2.0 second checkpoints end the 937.5 and 1500 Hz steps respectively. Record the selected source, channel, smoothing, Tilt and offsets. Capture matching workspace or panel screenshots with `visual screenshot` and record the viewport and scale. The automated checks cover CPU image data and mesh inputs. Actual compositing, GPU behavior and physical output need their own evidence.

Keep capture smoke, long-run drift, Source Mix, UI backpressure and hardware display results separate by source revision, platform and route. Record signal errors, lost PCM, skipped display frames, latency and memory independently. See [capture and visual validation](../visual-and-capture-validation.md) for rig leases and the scope of each result.

## Official File signals

Prepare the [original publisher inputs](../visual-and-capture-validation.md#file-layouts-and-official-audio-references) under a local media root. The full report verifies four SHA-256 hashes before decoding. Official case set 2 requires the decoded duration to match the probed WAV duration to the nearest millisecond. It also blocks missing or nonfinite Integrated readings in observation-only cases. Keep the source files outside Git and follow the publishers' terms. Build the current harness first.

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
