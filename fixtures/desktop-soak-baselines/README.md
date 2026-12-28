# Desktop soak reference recordings

The default two-hour recording uses ten minutes of history. Review host RSS, renderer RSS
and history file length separately. The optimized Dev Workbench uses stereo capture, nine
panels, a 60-second visible Waveform window and two-second sampling. Comparisons are advisory.

Comparisons require the same [duration and retention](../../docs/visual-and-capture-validation.md#soak-timing).
A four-hour run with four hours of history uses contract 1 for compatibility with the recordings
below. All other combinations use contract 2. Older recordings lack file lengths. Missing observations remain
unavailable. A run without matching references reports current measurements alone.

The GitHub Actions Desktop Soak workflow keeps full results, logs and screenshots in its artifacts.
A reference contains only the numeric time series and comparison metadata. It excludes runner
names, device names, machine paths, screenshots and process identifiers. The older local Mac
studies used a separate manual procedure and remain in PLVS-Notebook.

The first references include two recordings each from Windows native, Ubuntu Xvfb and macOS native
on 2026-12-10. Both runs tested commit `67379eb80dabda512814cb623c28e02c9559748d` under rig revision
`1` and measurement contract `1`. Each platform completed both four-hour runs with zero dropped UI
frames, zero dropped audio chunks and renderer RSS attributed throughout.
[First run](https://github.com/SounDoer/PLVS/actions/runs/48347384291) ·
[Repeat run](https://github.com/SounDoer/PLVS/actions/runs/48445782271)

The two macOS recordings ended at 4,073 and 4,171 MiB of renderer RSS and peaked at 6,346 and
5,412 MiB, respectively. Some drops coincided with increased memory compression during the repeat
run. Preserve the observed variation when comparing future results from this environment.

## Unified Live delivery

The [2026-12-16 run](https://github.com/SounDoer/PLVS/actions/runs/49598929619) on
`dd99126abbff2518cca164c6d15b68b14b3f4a1e` is the first reviewed reference after Linux
stopped batching five reads. Each platform recorded 7,201 samples with zero UI frame or
audio chunk drops. Dates use the local test day in Asia/Shanghai.

| Platform   | Native sends/s | Renderer at 1 h (MiB) | Renderer at 4 h (MiB) | Peak (MiB) |
| ---------- | -------------: | --------------------: | --------------------: | ---------: |
| Linux Xvfb |          44.97 |                 1,237 |                 4,404 |      4,425 |
| macOS      |          50.00 |                 2,742 |                 4,132 |      4,599 |
| Windows    |          49.27 |                   975 |                 2,788 |      2,789 |

The two earlier Linux recordings used 10 sends/s. Keep them in `historical/` for investigation.
The comparator reads only top-level recordings, so the Linux comparison now has one reference.
The earlier macOS and Windows recordings remain comparable. Four hours fills the history
window. These recordings do not establish memory behavior after eviction begins.

## Native Live history

The [2026-12-19 run](https://github.com/SounDoer/PLVS/actions/runs/50345779646) on
`8de44076822124918fa2dc7c14abca0bc8a08e2f` is the first reviewed reference after the
Live history migration. All three platforms recorded 7,201 samples over four hours with
zero UI frame or audio chunk drops. The rig revision and measurement contract are unchanged.

| Platform   | Renderer at 1 h (MiB) | Renderer at 4 h (MiB) | Host at 4 h (MiB) | Renderer peak (MiB) |
| ---------- | --------------------: | --------------------: | ----------------: | ------------------: |
| Linux Xvfb |                 538.3 |                 767.6 |             355.4 |               811.9 |
| macOS      |                 663.6 |               1,042.1 |             204.7 |             1,042.1 |
| Windows    |                 364.0 |                 484.5 |             216.4 |               560.0 |

The comparison range includes earlier compatible runs. Use the December 19 series directly
when checking for regressions relative to the migration. Sampling ended at the retention
boundary, so these recordings do not establish steady-state memory beyond four hours.

## Two hours with ten minutes of history

The [December 27 run](https://github.com/SounDoer/PLVS/actions/runs/52107956025/attempts/1)
on `3c16d9bc2d69267891f3843a7b659b27f385a923` provides the first contract 2 references
for Windows and Linux. Each platform recorded 3,601 samples and passed 119 stereo checks
in one Live session with no UI frame or audio chunk drops. Only file length was occasionally
unavailable, once on Windows and three times on Linux. All five checkpoints were available.

| Platform       | Renderer at 1 h (MiB) | Renderer at 2 h (MiB) | Renderer peak (MiB) | Host at 2 h (MiB) | History file at 2 h (MiB) |
| -------------- | --------------------: | --------------------: | ------------------: | ----------------: | ------------------------: |
| Linux Xvfb     |                 492.1 |                 499.7 |               570.7 |             246.0 |                     154.8 |
| Windows native |                 342.1 |                 356.3 |               540.1 |             106.2 |                     143.4 |

Windows renderer RSS rose late in the second hour and fell again. Its ten-minute median
was 443 MiB at minutes 100–110 and 369 MiB at minutes 110–120. Review the curve alongside
the positive second-hour slope (+1.374 MiB/min). One run cannot establish a normal range.
The history file measurements describe logical length, independent of cumulative writes.

There is no two-hour macOS reference yet. The first attempt lost visible rendering after
the window was covered. Attempts 2–4 stopped when the process sampler hit its output limit
(`ENOBUFS`). The local follow-up changed display scale during sampling and lacks Actions
provenance. None of these recordings are included.

## Promote a reviewed reference

1. Download the platform artifact from a successful Desktop Soak run. Confirm its source commit,
   runner assignment, selected duration and retention, healthy UI and clean teardown. Inspect the memory curve
   and ensure background activity or renderer loss did not spoil the run.
2. Prepare a new reference from that artifact's `desktop-soak/run` directory.

   ```sh
   node scripts/desktop-soak-baselines.mjs prepare --run-dir path/to/run --out fixtures/desktop-soak-baselines/<date>-<platform>.json.gz
   ```

3. Review and commit the compressed reference. Keep existing references for comparison. Changes to
   the runner or audio route require a new rig revision. A change to the scenario or measurement
   contract requires an explicit contract revision.

The workflow compares each successful run against compatible platform, architecture, OS, desktop surface, rig
revision and measurement contract. It writes an advisory report and a CSV beside the raw run.
Artifacts without a compatible reference still report the measured samples. Actions never promotes
a reference automatically.
