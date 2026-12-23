---
name: plvs-metering-validation
description: Check PLVS metering accuracy, reproduce a suspect reading, or compare two metering reports. Use for numerical DSP and File measurement evidence. Appearance-only edits follow the visual review workflow.
---

# PLVS metering validation

Use the [runbook](../../../docs/testing/metering.md) from the PLVS checkout that contains the change. Record the revision and local edits. Match the evidence to the requested reading.

- Start with `npm run verify:metering` for a generated level, loudness and phase check. For File, channel mapping or published loudness limits, also run the official suite with the original media. Locate the existing local corpus first, including a sibling PLVS-Notebook checkout when available. A linked worktree may be several directories below the main checkout. Never put publisher files into Git.
- For independent loudness comparison use `npm run verify:loudness-reference` with a full FFmpeg providing `ebur128`. For spectra, waveform, time histories, rendering or capture, follow the [QA map](../../../docs/testing/README.md) and relevant focused tests. The two report suites do not validate those surfaces.
- When comparing builds, pass the earlier compatible JSON with `--baseline`. If no recorded run exists, identify the evidence gap. Keep the current checkout intact. Preserve separate verdicts for accuracy, compatibility and change.
- Read the generated reports. Give the suite, measured cases, largest relevant errors with units and limits, blocked or unjudged items, revision, environment and links. Investigate the first divergent input, channel, observation time or measurement stage before proposing a fix. Keep product conventions such as mono reproduction separate from defects.

A passing report has no effect on mandatory hardware acceptance. Follow the repository rules for capture, soak and Agent Control.
