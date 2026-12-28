# Capture soak reference recordings

The default two-hour contract expects 720 ten-second samples and a successful final report.
Only compare equal [run times](../../docs/visual-and-capture-validation.md#soak-timing).
The comparator shows current spreads even when the selected duration has no reviewed references.
Keep the full four-hour archive for four-hour runs. Never trim longer captures to seed a shorter
reference. Smoke and soak verdicts remain independent of the historical comparison.

The initial three recordings come from GitHub Actions run `41280426903` on 2026-11-01, commit
`c76d2d90499a31c3fe6f40f14bc039166101fbec`. Each contains 1,440 ten-second samples and one
successful final report. Run `41591156604` on 2026-11-03, commit
`c9c1fd9a4d299ef58cd03ddcfcc13de0fee95add`, added a second recording per platform under the same
rig revision and contract. Run `44232642119` on 2026-11-18, commit
`1a1630d61741ac07fca8cefca1ad7b9345d19ca0`, added a third recording per platform under those
conditions. The observed spreads cover this small set of reviewed runs.

[December 16](https://github.com/SounDoer/PLVS/actions/runs/49653856056) and
[December 19](https://github.com/SounDoer/PLVS/actions/runs/50345826172) added the fourth and
fifth recordings per platform. The latter ran on `8de44076822124918fa2dc7c14abca0bc8a08e2f`
after the Live history migration. Each platform completed 1,440 samples with zero dropped
chunks. No post-warmup metric spread exceeded its previous same-rig maximum. See the
[desktop recordings](../desktop-soak-baselines/README.md#native-live-history) for WebView
and host memory under the nine-panel workload.

`manifest.json` pins both gzip and decoded series hashes, the original artifact series hash,
source commit, run ID/attempt, platform, runner, rig revision and measurement contract. Gzip
files contain the original numeric samples and a final report with device IDs/names removed.
No machine paths, recorded media or full console logs are archived. RSS endpoints were extracted
from the original logs; an RSS time series and the original driver versions were not recorded
and must not be inferred. Original artifacts retain their usual 90-day Actions retention.

Verify the archive:

```sh
node scripts/capture-soak-baselines.mjs verify
```

Compare a future workflow recording (the directory must contain its `run.json` and exactly one
`soak-<timestamp>.jsonl`):

```sh
node scripts/capture-soak-baselines.mjs compare --run-dir artifacts/soak
```

The comparison verifies full duration, cadence, finite settled metrics, successful final capture
and zero dropped chunks. It recomputes spreads from the decoded samples with the capture rig's
warmup windows. References must match platform, runner name, rig revision and measurement contract;
the current run is excluded. Reports are JSON/Markdown beside the new series, also written to the
GitHub step summary. A larger historical spread produces an advisory warning, never a relaxed
threshold or an automatic baseline update. A mismatch is an explicit comparison gap. Failed or
interrupted evidence is never promoted. The regular capture verdict remains authoritative.

## Unified Live delivery

The [2026-12-16 run](https://github.com/SounDoer/PLVS/actions/runs/49653856056) on
`dd99126abbff2518cca164c6d15b68b14b3f4a1e` adds the fourth reference per platform.
The folder uses the Asia/Shanghai test date. The manifest keeps the original UTC timestamps.
All three rigs passed smoke and captured 14,400 seconds with 1,440 samples and zero dropped
chunks each. The signal, measurement contract and rig revisions are unchanged.

| Platform | Settled integrated loudness spread (LU) | Initial RSS (MB) | Final RSS (MB) |
| -------- | --------------------------------------: | ---------------: | -------------: |
| Linux    |                            0.0001910882 |             48.6 |           49.2 |
| macOS    |                            0.0000004999 |             17.2 |           14.5 |
| Windows  |                            0.0005347967 |             17.3 |           18.0 |

## Two-hour capture

The [December 27 run](https://github.com/SounDoer/PLVS/actions/runs/52107873875/attempts/1)
on `3c16d9bc2d69267891f3843a7b659b27f385a923` provides the first two-hour reference for each
rig. Each passed smoke and captured 7,200 seconds with 720 samples and zero dropped chunks.
After warmup, LRA, Max M, Max S and Max True Peak stayed constant on all three rigs.

| Platform | Integrated loudness spread (LU) | Initial RSS (MB) | Final RSS (MB) |
| -------- | ------------------------------: | ---------------: | -------------: |
| Linux    |                     0.000192491 |             54.9 |           55.4 |
| macOS    |                     0.000003376 |             29.2 |           14.2 |
| Windows  |                     0.000525914 |             26.3 |           23.8 |

Each platform has one matching reference. More runs are needed to estimate normal variation.
The four-hour recordings remain available for four-hour comparisons.

## Updating references

Only promote a recording after review, through an ordinary repository change:

1. Download the exact run's artifacts before expiry. Confirm source SHA, runner assignment,
   successful smoke, complete soak and clean teardown in the original workflow.
2. Verify the selected duration, exactly one sample per ten seconds, non-null settled/final
   metrics and zero drops. Check that the final captured milliseconds match the full run.
   Investigate drift or memory changes; a green workflow alone is not approval.
3. Retain numeric samples and the final report's schema, app, format/duration, summary and health.
   Omit endpoint names/IDs, paths and other host identifiers; preserve the original source hash.
4. Gzip the sanitized JSONL, append a manifest entry with compressed/decoded hashes and provenance,
   then run the verifier and adjacent tests. Retain reviewed references rather than overwriting them.
5. Deliberately update the rig revision after hardware, driver or audio-route changes that invalidate
   comparison. `record` reads `CAPTURE_RIG_REVISION` (default `1`); configure the affected runner's
   environment before its next job. Signal, synthesis protocol and judgment changes require a
   measurement-contract revision. Never silently merge incompatible cohorts.

Keep a small reviewed collection per environment (for example 3–5 full runs), including its first
qualification and meaningful later changes. Routine output remains in ignored `artifacts/soak/`
and Actions artifacts; CI has no baseline write/promotion command or repository write permission.
