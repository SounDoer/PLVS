# Metering reports

Run these developer checks from a prepared PLVS checkout. No desktop window or capture device is needed. Test inputs and observations stay local. The Rust observation writer is compiled only for tests. The commands use the same verified FFmpeg sidecar setup as other repository checks.

## Generated signals

```sh
npm run verify:metering
```

The default `--suite core` needs no publisher material. It runs one explicitly selected Rust test and requires fresh numeric output. The Node runner evaluates seven comparisons from two stereo cases at 48 kHz.

| Signal                                                                 | Expected readings                                                                                              |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| One second of 1 kHz at −23 dBFS per channel, in phase                  | Sample peak −23 dBFS, final 400 ms left RMS −26.01030 dBFS, Live and File Integrated within 0.1 LU of −23 LUFS |
| 4,032 frames of 1.5 kHz at amplitude 0.5 with 0°, 90° and 180° offsets | Vectorscope correlation +1, 0 and −1 within 0.000001                                                           |

The first tone has sampled extrema and an integer number of cycles in the RMS window. Allow 0.00001 dB for floating point representation of peak and RMS. The second signal covers 126 periods at both the PCM rate and the scope's six-frame stride. The tolerance covers numerical rounding. This check makes no claim about arbitrary windows or frequencies. Live means a meter fed directly from PCM in this suite.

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

## Reading and comparing runs

The command prints the Markdown report path. The adjacent `report.json` contains full precision and case metadata under `artifacts/metering/<git-sha>/<run-id>/`. The report records working changes at startup. Use a clean checkout for revision-specific claims.

Append `--baseline "/path/to/earlier/report.json"` to either invocation to list changes against a prior passing run. Match suite, schema, case set, selected inputs, platform, build mode and decoder. Increment the case-set version in [the runner](../../scripts/verify-metering.mjs) when signals, references or observation semantics change. Compare the same input configuration across builds. An incompatible baseline blocks the requested comparison.

A delta is the observed value minus the reference. Baseline change is the new value minus the earlier reading. Only the case limits determine the measurement verdict. The numeric checks include their limits. A missing numerical value fails unless the case explicitly requires null. Missing input, a stale harness or an unsuccessful decoder blocks verification. A failed or blocked run exits nonzero. Only judged cases count as passes.

These checks do not certify a meter or exercise the real capture route, display pixels or long-run drift. Follow the [QA map](README.md) for those boundaries.
