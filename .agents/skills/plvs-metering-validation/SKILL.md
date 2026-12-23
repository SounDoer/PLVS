---
name: plvs-metering-validation
description: Check PLVS metering accuracy, reproduce a suspect reading, or compare two metering reports. Use for numerical DSP and File measurement evidence. Appearance-only edits follow the visual review workflow.
---

# PLVS metering validation

Use the [runbook](../../../docs/testing/metering.md) from the PLVS checkout that contains the change. Record the revision and local edits. Match the evidence to the requested reading.

- Start with `npm run verify:metering` for a generated level, loudness and phase check. For File, channel mapping or published loudness limits, also run the official suite with the original media. Locate the existing local corpus first, including a sibling PLVS-Notebook checkout when available. A linked worktree may be several directories below the main checkout. Never put publisher files into Git.
- For Momentary, Short-Term or successive maxima run `npm run verify:metering -- --suite timing --media "<media root>"`. Check both the Live and File timelines and locate the first failing checkpoint. For mono, compare the count-only and explicit layout readings separately and record the selected decoder layout.
- For independent loudness comparison use `npm run verify:loudness-reference` with a full FFmpeg providing `ebur128`. For Spectrum, Vectorscope, Stereo Map, Spatial Scope and fixed dialogue masks, run `npm run verify:metering -- --suite analysis`. Inspect both live values and history quantization. Assess speech detection separately with `npm run benchmark:dialogue -- --disjoint` after building the harness. Give the scene, detector, fusion and missed duration.
- For Waveform, Spectrogram, Stats, Profile precision and JSON/CSV parity run `npm run verify:metering -- --suite display`. Separate the sample window, decoded frame, formatted reading and verdict. For a running window use Agent Control and compare the same input, time, viewport and controls. The [QA map](../../../docs/testing/README.md) covers additional histories, hardware and timing. Keep capture, soak, Mix, backpressure and external-display results tied to their own revision.
- When comparing builds, pass the earlier compatible JSON with `--baseline`. If no recorded run exists, identify the evidence gap. Keep the current checkout intact. Preserve separate verdicts for accuracy, compatibility and change.
- Read the generated reports. Give the suite, measured cases, largest relevant errors with units and limits, blocked or unjudged items, revision, environment and links. Investigate the first divergent input, channel, observation time or measurement stage before proposing a fix. Keep product conventions such as mono reproduction separate from defects.

A passing report has no effect on mandatory hardware acceptance. Follow the repository rules for capture, soak and Agent Control.
