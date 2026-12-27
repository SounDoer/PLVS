# Visual and capture validation

Use this guide for deterministic Theme experiments, desktop screenshot walkthroughs, real capture
smoke and soak runs, and built-in Theme review. These workflows are intentionally outside the
day-to-day contributor path because they require a running app, capture hardware, or human visual
judgment.

## Theme Lab

Theme Lab is the disposable Theme-authoring path for comparing Core, Palette, and Advanced override
ideas without saving them to the Theme Library or adding them to the Sharesets Catalogue. Copy
`scripts/theme-lab.example.json`, choose built-in `plvs-dark` or `plvs-light` as the base, and give
each variant only the values that differ from that base. Status, Frequency, Intensity, and Interface
palettes accept the same literal values or preset IDs as the Theme Editor.
The optional `overrides` object maps an Advanced color role ID to a literal color and is applied
through the same editor draft contract.

```powershell
npm run theme:lab -- --manifest path/to/experiments.json
npm run theme:lab -- --manifest path/to/experiments.json --out-dir artifacts/theme-lab/review-1
```

The command reuses the Sharesets Theme preview renderer and one isolated browser runtime to capture
the real Theme Preview overview plus every publication-owned product scene for every variant. It
writes complete validated portable `theme.json` documents, per-scene PNGs, labelled comparison
sheets, and `report.json` beneath a new output directory. The default output is timestamped under
`artifacts/theme-lab/`; an explicit output directory must not already exist. Theme Lab has no
connection to a running PLVS workbench and cannot Save, Import, select, or otherwise mutate the
Theme Library. Treat all output as review material; promoting one result into Sharesets content is
a separate explicit curation step.

Theme product scenes use the same first-run workspace and Panel Settings that PLVS saves as the
PLVS Default Preset, with the generated PLVS Default Loudness Profile active. The preview constructs both
from the production defaults with a deterministic Profile ID; it never reads a maintainer's local
Library. This keeps the Loudness reference, Stats verdict colours, and Level Meter TP Max verdict
visible while making repeated exports reproducible.

Product previews use a committed 60-second Fixture measured by the production file-analysis
pipeline from the stereo arrangement of the "Full Band Crescendo" stems that the homepage images
also use (`scripts/marketing/music-beds.mjs`). Theme Lab reads
that Fixture; it does not decode audio, so adding variants does not make screenshot capture
slower. The selected window is 15–75 seconds, ending at the last frame of the arrangement, as in
the homepage stereo fixture. Screenshots present those deterministic measurements through the
normal Live history direction, and the Snapshot workspace freezes the measured final frame.
Loudness, waveform, and Spectrogram keep every 100 ms measurement, while the analyzer's frequency
bins use a fixed 1-in-4 stride to keep the committed payload bounded. Every retained value is
still a production measurement.

Multichannel preview review uses a sibling 5.1 Fixture over the same window, measured from a real
5.1 mix of the same arranged stems (`BED_51_PLACEMENT` in `scripts/marketing/music-beds.mjs`, the
7.1.4 homepage placement folded to `L, R, C, LFE, Ls, Rs`). The generator mixes that bed from the
stem archive, which is kept outside the repository and checked against the hashes in
`full-band-crescendo.source.json`, and sends the temporary WAV through the same Rust analysis
pipeline. No bed is ever committed. The stem hashes, recipe identity, layout, and analysed
output are sealed in `src/transfer/fixtures/sharesetsPreviewMultichannelV1.json`.

The Fixtures are maintainer-owned input, not part of a Theme manifest. Regenerate them only after
an intentional source-audio or analysis change, then review the resulting product screenshots:

```powershell
npm run ffmpeg:fetch
npm run sharesets:fixture -- --write --archive <audio-archive>
npm run sharesets:fixture -- --archive <audio-archive>
```

The first Fixture command runs the real Rust analyzer and writes every Sharesets Fixture; the
second repeats the analyses and compares the committed JSON values. Source identity, requests,
structure, timestamps and final measurements must match exactly. Only explicitly listed numeric
fields accept bounded floating-point differences; JSON formatting and object
key order do not affect the check. `PLVS_AUDIO_ARCHIVE` can
stand in for `--archive`; the archive is described in `docs/marketing-screenshots.md`. Without it
the stereo and 5.1 Fixtures are reported as "source unavailable" and skipped; the dialogue
Fixtures are still checked. The generator verifies every stem and the stereo bed mixed from them
against their pinned SHA-256 and records explicit
Spectrum, Vectorscope, and Stereo Map requests, so replacing the audio or changing those controls
requires a deliberate Fixture regeneration. Never hand-edit a file under `src/transfer/fixtures/`.
The generator derives its analysis requests from the production `DEFAULT_WORKSPACE_STATE`, records
those requests in each Fixture, and stores every result under its real request key. A PLVS Default
Preset change therefore makes the committed Fixtures stale instead of silently substituting data
measured with different controls.

The homepage and Sharesets commands share `scripts/preview-fixture-producer.mjs`, with comparison
policy in `scripts/preview-fixture-compare.mjs`. Its ordinary numeric limits are:

| Values                                | Maximum absolute difference |
| ------------------------------------- | --------------------------- |
| Frequency grids                       | 0.000000001 Hz              |
| Final Spectrum curves and peaks       | 0.0001 dB                   |
| Spectrogram history bins              | 0.002 dB                    |
| Waveform spectral centroid            | 0.002 Hz                    |
| Waveform tonality                     | 0.0000002                   |
| Stereo Map power and cross-power      | 0.000000001                 |
| Momentary/Short-term loudness history | 0.000000000001 LUFS         |

For Spectrum/Spectrogram bins only, if both values are between -200 and -100 dB and the ordinary dB
bound is exceeded, compare `10 ** (dB / 20)` instead. Its absolute difference must be at most
0.000000005. This limits numerical residue near silence without accepting a new weak signal or
a change crossing the ceiling. Reports distinguish these linear-magnitude allowances from dB
differences. This scale is a display-magnitude comparison, not a PCM noise-floor accuracy claim.

These are narrowly scoped comparison allowances, not product accuracy claims. All other fields,
including unknown visual fields, remain exact. Final measurement readings, speech decisions,
coverage, sample peaks and time identity retain exact comparison. Invalid JSON or non-finite numbers fail. A successful
check reports the count and largest accepted difference per visual category and leaves the
committed file and its provenance hash unchanged. A failure reports up to five field paths,
expected/actual values and numerical limits where applicable. Investigate failures before using
`--write`; it still writes the full generated precision only when explicitly requested.

The comparison and file-write boundary tests run in the normal repository suite. Run them alone
with `npx vitest run scripts/preview-fixture-compare.test.js scripts/preview-fixture-producer.test.js`.

The standard dialogue corpus uses the [canonical 48 kHz speech PCM](../fixtures/dialogue-benchmark/pcm-48000/README.md).
The original recordings, compressed PCM and raw PCM are hash-checked, and each complete generated
programme must match its pinned WAV hash before it is analyzed. Every machine therefore analyzes
the same dialogue input instead of resampling its own version. Changes to a source, mixing recipe
or generated programme fail even with `--write`; input changes require deliberate source review.

Generate the current Multichannel Monitoring review surfaces before regenerating the public Theme
gallery and Preset preview:

```powershell
npm run sharesets:multichannel-prototype -- artifacts/multichannel-monitoring-review
```

The destination must not already exist. The command renders PLVS Dark and PLVS Light at the Preset
and full Theme-gallery viewports; its output is review material under `artifacts/`, not Catalogue
content. After changing the canonical Preset, sync its publishable pack before preview generation:

```powershell
npm run sharesets:multichannel-preset:sync
```

The public Theme contract publishes four images in order: first-run Workspace, Multichannel
Monitoring, Snapshot, and Theme Colors. All three application scenes are captured at 1280 x 800.

`sharesets:source:check` validates the detachable Catalogue content manifest. The directory argument
is optional while content lives at `sharesets/catalogue`; external Catalogue checkouts pass their
own root without changing website code.

## UI visual walkthroughs

Visual review uses the running dev app's Agent Control navigation and screenshot commands;
it does not use browser selectors, Playwright, or CDP. Stop every PLVS Dev process before
capturing a code state, then cold-start that exact checkout once. Do not edit or switch the checkout
until the run finishes: Vite hot reload can produce a false crash report and invalidates the image
set.

For ordinary product surfaces, start PLVS Dev, obtain the workbench ID with
`npm run desktop:control -- instances --json`, copy
`scripts/ui-walkthrough/product-surfaces.example.json`, and replace its placeholder ID. Then run:

```powershell
npm run ui:walkthrough -- --manifest <manifest.json> --out-dir artifacts/ui-review/before
```

Use `--plan` first when reviewing a new Manifest. It validates the closed scenario language,
checks the selected workbench and capabilities, and prints the semantic targets and declared
durable fields without changing PLVS:

```powershell
npm run ui:walkthrough -- --manifest <manifest.json> --out-dir artifacts/ui-review/before --plan
```

The manifest generates and analyzes a deterministic stereo WAV so the File workspace and metering
Panels contain data. The runner opens only semantic product surfaces, takes real window screenshots,
uses Close or Cancel on the exact surface it opened, removes the temporary analysis session, restores
the original source lifecycle and every declared setting, and writes `run.json` plus `report.json`.
Each scenario restores and verifies its own Settings/View fields before the next scenario starts.
`run.json` is a private write-ahead recovery journal; do not edit it or commit it.
A scenario with a `draft` closes its editor through the discard decision; an optional
`decisionScreenshot` captures that decision before the runner discards the draft.

If the runner is interrupted, inspect the journal without connecting to PLVS, then recover only the
exact instance and resources recorded by that run:

```powershell
npm run ui:walkthrough -- --status artifacts/ui-review/before/run.json
npm run ui:walkthrough -- --recover artifacts/ui-review/before/run.json
```

Recovery restores a field only when its current value still equals the value applied by the run,
and removes UI, fixture, draft, or Transport resources only by their recorded opaque IDs. A field
changed by a person or another process is preserved and reported; there is deliberately no force
mode. A changed Manifest, replacement workbench instance, uncertain draft generation, or missing
resource ID is also preserved for manual reconciliation.

Use a fresh
absolute `--plvs-test-app-data-root` for each compared code state when identical default window
bounds and settings are required.

Some screenshot states cannot be manufactured by the public CLI. Copy
`scripts/ui-walkthrough/development-fixtures.example.json`, insert the running dev app's workbench
instance ID, and run `ui:walkthrough` as above. The runner uses its dev-identity CLI's private event
fixtures to establish Update, first-run Update Preferences, Import Review, Import Complete, Library
Export, Crash Report, Close Confirmation, and Library Conflict through their production owners. The
Import fixtures use fixed sample Presets and write nothing to the library. Use
`import-complete.multiple` for a completion with two Presets. The runner then returns to the
public `ui inspect`, `visual screenshot`, and exact `ui cancel`
/ `ui close` contracts for review and dismissal. Library Conflict has no product dismissal action,
and cancelling the real Update Preferences choice saves it as skipped, so the runner uses the exact
fixture reset token for both.

Status fixtures preview the production presentation with fixed inputs. They neither disconnect
capture nor stage updates. Use the fixture reset token to restore the real inputs and dismiss the
fixture surface. The [walkthrough manifests](../scripts/ui-walkthrough/) define the exact scenes.
For the Dock status manifests, enter Dock at the specified edge with its toolbar initially
collapsed. Review the images for unexpected toolbar opening, clipped Stats and misplaced
accessories. A successful run verifies capture and restoration; visual judgment still matters.

These commands remain restricted to development
CLIs. They never invoke Save, Send, Confirm, Update, Restart, Apply, Delete, or mutate arbitrary
React state. If a screenshot or token check fails after establishment, the runner leaves the scene
open for diagnosis instead of silently cleaning it up.

Repeat the same cold-start workflow for the second code state, writing to `after`, then compare the
two complete image sets exactly:

```powershell
npm run ui:compare -- --before artifacts/ui-review/before --after artifacts/ui-review/after --out-dir artifacts/ui-review/diff
```

The comparison fails on a missing image, changed dimensions, or any changed pixel. It writes
magenta difference images plus a machine-readable `report.json`; review those artifacts before
accepting an intentional visual change.

Installable test packages use a third identity rather than either of those two. `npm run desktop:preview-nsis` combines `tauri.preview.conf.json` with `preview-identity`, producing **PLVS Preview** (`com.soundoer.plvs.preview`) with its own settings, installer registration and Agent Control discovery. The Preview feature also compiles out updater registration. `scripts/generate-agent-discovery.mjs` owns both the stable and Preview manifests and NSIS hooks; do not edit those generated files by hand.

Preview builds per platform (matching CI `preview-build.yml`; `npm run preview:dispatch` publishes
all three from the pushed HEAD, or one with `-- windows|macos|linux`):

```bash
npm run desktop:preview-nsis
npm run desktop:verify-preview-nsis
npm run desktop:preview-dmg
npm run desktop:verify-preview-dmg
npm run desktop:preview-deb
```

The macOS Preview DMG is signed and notarized with the same Developer ID secrets as the stable
release (below); `scripts/verify-macos-dmg.sh preview` checks the Preview bundle identifier,
discovery manifest and CLI identity and that no updater payload was produced.

The stable macOS release workflow imports Developer ID credentials into an ephemeral runner
keychain, lets Tauri sign and notarize the app, then separately notarizes and staples the final DMG
before smoke testing it. It requires these repository Actions secrets:

- `APPLE_CERTIFICATE` — base64-encoded Developer ID Application `.p12`;
- `APPLE_CERTIFICATE_PASSWORD` — the `.p12` export password;
- `APPLE_API_PRIVATE_KEY_BASE64` — base64-encoded App Store Connect API `.p8`;
- `APPLE_API_ISSUER` and `APPLE_API_KEY` — the API issuer and key identifiers.

The Tauri updater signing secrets remain separate. Never commit Apple certificate or API private-key
files. A local signed build can use the installed Keychain identity plus Tauri's documented
`APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`, `APPLE_API_KEY`, and `APPLE_API_KEY_PATH` variables.

Windows stable build (matching CI `release.yml`: NSIS installer + Portable ZIP):

```bash
npm run build
npm run desktop:stable-nsis
```

Raw outputs: the installer under `src-tauri/target/release/bundle/nsis/`, plus
`src-tauri/target/release/plvs.exe` and `plvs-cli.exe`. The tag release workflow packages the latter
two under their original names as `PLVS-v<version>-x64-portable.zip`; like the installer, the
portable build needs WebView2 installed on the machine. `scripts/build-plvs-cli.mjs` is the single
build entry point for CLI debug/release, dev/preview/stable identity and Tauri staging; the Tauri
input files carry the target triple, while the public names in the installation and Portable do not.

macOS stable build (DMG):

```bash
npm run desktop:stable-dmg
```

Rust (inside `src-tauri`):

```bash
cd src-tauri
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

From the root, `npm run rust:check` runs all three (`npm run check` includes it).

One command from the root checks **frontend + version numbers + Rust format/lint/tests**:

```bash
npm run check
```

The frontend half includes `npm run typecheck`. The source is plain JavaScript checked by
TypeScript (`jsconfig.json`, `checkJs` on, strict mode off), so a type is a JSDoc comment. The
count is kept at zero by fixing what the checker reports: do not add `@ts-nocheck`, a blanket
`@ts-ignore` / `@ts-expect-error`, or a list of known offenders.

Real-machine verification outside `check`, run manually as needed:

```bash
npm run smoke:file-analysis   # File mode analysis smoke test
npm run smoke:capture         # real capture smoke; VLC + VB-Cable (Windows) or BlackHole 2ch (macOS)
npm run soak:capture          # long capture run, 2 hours by default; the only check that finds leaks and metric drift
npm run verify:ui-backpressure # optimized desktop normal/stalled/recovered acceptance
npm run soak:desktop          # visible stereo desktop soak; 2 hours by default
npm run verify:loudness-reference  # loudness meters against FFmpeg ebur128; needs a full FFmpeg (PLVS_REFERENCE_FFMPEG or PATH)
```

### File layouts and official audio references

`smoke:file-analysis` runs on the Windows, macOS, and Linux Preview and stable build jobs. It
stages the checksum-verified FFmpeg sidecars and generates its WAVs in a temporary directory.
The multichannel cases check per-channel peaks and speaker roles through the File session and
file summary paths. They cover both 5.1 masks, 7.1 and 7.1 Wide, 7.1.4, a 12-channel WAV
without a layout, and a 16-channel WAV with an explicit 9.1.6 selection.

Run the official reference check locally when changing file metering, loudness, or channel
mapping. Acquire the original files from the publishers under their terms. Arrange them under a
local media directory as follows:

| Relative path                                                          | Source                                                                                             |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `loudness/ebu/ebu-loudness-test-setv05.zip`                            | [EBU Loudness Test Set v5.0](https://tech.ebu.ch/publications/ebu_loudness_test_set)               |
| `loudness/itu-r/R11020000010011ZIPM.zip` and `R11020000010012ZIPM.zip` | [ITU-R BS.2217](https://www.itu.int/oth/R1102000001/en), the −23 LKFS LFE and left-surround checks |
| `channel-layouts/ebu/channels_7_1_4_adm_bsldet.wav`                    | [EBU QC Channel-based 7.1.4](https://qc.ebu.io/testmaterials/62/)                                  |

```sh
cargo build --manifest-path src-tauri/Cargo.toml --profile harness --bin plvs --features capture-harness
npm run verify:official-audio -- "/path/to/test-media"
```

For the full EBU File inventory and machine-readable results, see
[metering reports](testing/metering.md).

The command extracts only the WAVs it uses and checks four representative EBU loudness cases,
the two ITU-R channel checks, and all 12 decoded channels in the EBU ADM WAV. The ADM check
expects the layout to be unknown with the bundled decoder. The loudness cases use the published
EBU tolerances and a 0.1 LUFS comparison margin for the ITU-R left-surround reference. The
official corpus is an opt-in local input with no CI or release-job dependency.

### Capture hardware and soak evidence

On macOS and Linux, start the dev app in a linked worktree and run
`node scripts/source-mix-acceptance.mjs --wait`. The scenario starts two identified playback
fixtures under the capture lease, creates a Mix with Agent Control, checks measured peaks and
loudness, restarts a member, and checks routing previews through 9.1.6. Linux also captures
two streams belonging to one application. Pass `--devices` to cover Application + Input and
Output + Input with the same deterministic signals. Pass `--phase` to check that a beat
preserves over-range peaks and cancellation. The scenario uses BlackHole on macOS and a
private null sink on Linux.

For Linux multichannel App routing, run
`node scripts/linux-multichannel-mix-acceptance.mjs --wait` against an isolated dev profile.
It creates private 7.1 and Stereo sinks under the same lease, generates eight distinct native
tones plus a separate Stereo process, and checks standalone capture, a fixed 7.1.4 Mix,
Stereo-to-Ltf/Rtf routing, silent Ltr/Rtr, saved inactive routes, and invalid preview exit after
layout changes. The round trip polls the playback's actual sink assignment, proves the narrowed
App has only L/R lanes by validating unchanged lane settings, and requires fresh narrow PCM before checking
the saved override. Returning to the wide sink must produce a fresh wide measurement. A successful
move command alone is not acceptance evidence. Fixture moves keep their libpulse client connected
until a separate client confirms the actual sink; PipeWire can acknowledge a short-lived move
client before routing settles, even with PLVS closed. The helper requires the parent's rig lease
and verifies that both the player and sink belong to that run's fixture namespace. It temporarily selects the private sinks as default outputs and restores the
original default during cleanup. `PLVS_LINUX_MIX_EVIDENCE` and `PLVS_LINUX_MIX_SCREENSHOT` can
name absolute output files for the JSON evidence and editor screenshot. This validates the
server's exposed PCM maps; it does not establish HDMI or receiver format support.

For backend-only isolation, run `node scripts/macos-source-mix-probe.mjs --unbound --wait`
or `node scripts/linux-source-mix-probe.mjs --wait`. On Linux, `--pipewire` tests native
PipeWire targeting with `pw-record` instead of the Pulse monitor path. The Linux probe uses
two distinct WAVs and compares the per-stream readings with the whole test sink.

For Windows application Mixes, build the `process_loopback_probe` Cargo example. Run
`npm run smoke:capture:multi -- --process-timing-probe <probe.exe> --measure-mix --measure-mix-phase --wait`
to capture two independent players with left-channel tones at 1,000 and 1,001 Hz. Their beat lets
the probe check the near-in-phase peak above 0 dBFS and the near-opposite-phase dip without aligning
player start times. The dip uses only 10 ms windows with both sources present.

Use `--measure-mix-input` in place of `--measure-mix-phase` to combine one player's left-channel
tone with the right input channel of VB-Cable. A different player supplies the right-channel tone.
The checks cover clock alignment and the mono input's contribution to both output channels.

For a live test with a physical input, run
`npm run smoke:capture:multi -- --hold-mix-input-fixture --seconds 600 --wait`.
The fixture holds the rig lease and opens an independent VLC window that plays a left-only tone
to VB-Cable. Select VLC and the physical input in a Mix, then use the right-channel readings to
observe the physical input. Press Enter in the fixture terminal to stop VLC and release the lease.

The self-hosted capture jobs run the rig's generated stereo signal. Capture soak comparison
reads the tracked numeric baselines in `fixtures/capture-soak-baselines/`. HDMI Atmos checks
still require a compatible playback route and a receiver that reports its input format.

The capture rig exists once per machine, so `smoke:capture`, `soak:capture` and the multi-instance
runs take an exclusive lease, `plvs-capture-rig.lock` in one shared directory per machine
(`%ProgramData%\PLVS`, `/Users/Shared/PLVS` or `/var/tmp/plvs`), before starting the test tone.
Every clone and worktree on the machine, including a self-hosted runner's, sees it. While another
run holds it, a run fails with exit 2 and names the holder; add `--wait` to queue instead. A lease
left by a killed run is removed automatically once its process is gone; a holder whose start time
or PID cannot be read counts as alive and is cleared by hand only when it really is dead. On
Windows, a lease file another user created can only be deleted by that user or an administrator.
There is no way to take a live lease
([ADR 0028](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0028-parallel-worktree-dev-apps.md),
[ADR 0039](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0039-capture-rig-lease-is-machine-wide.md)). The rig routes VLC directly to the
virtual device and never changes the system default output. Install and reboot after the platform
driver setup before running it; PLVS does not install or manage that driver.

The desktop-performance commands use that same leased signal route and the optimized dev identity.
The short Windows backpressure check uses WebView2/CDP. Windows process observations use PowerShell. macOS launches the exact bundled
dev executable with isolated application data, activates that PID, and uses private fixed-shape dev
controls for UI-frame diagnostics and a bounded renderer stall. Close other PLVS Dev processes
first; the macOS runner refuses ambiguous process attribution. WKWebView does not expose the
Windows JavaScript-heap or long-task metrics, and its shared GPU/WebContent processes cannot always
be attributed safely, so unavailable fields remain `null` instead of being reported as zero.

### Soak profiles

Both dispatch-only workflows default to `daily-2h` when the caller supplies only a main SHA.
Choose `profile` in Run workflow or pass the same name locally. Capture uses the summary meter
and samples every ten seconds. Only Desktop configures the Live history window.

| Profile         | Run time | Desktop history | Job timeout | Intended comparison                                 |
| --------------- | -------: | --------------: | ----------: | --------------------------------------------------- |
| `daily-2h`      |      2 h |          10 min |         4 h | Default use, including 110 minutes after first fill |
| `legacy-4h`     |      4 h |             4 h |         6 h | Reviewed four-hour references                       |
| `rollover-8h`   |      8 h |             4 h |        10 h | Four hours after the largest window fills           |
| `endurance-24h` |     24 h |          10 min |        26 h | Extended stability at default retention             |

```sh
npm run soak:capture -- --profile legacy-4h --wait
npm run soak:desktop -- --profile rollover-8h --wait
npm run soak:desktop -- --profile endurance-24h --wait
```

For a 24-hour run, keep a local copy of the evidence until artifact upload is confirmed.
[GitHub limits job tokens to 24 hours](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idtimeout-minutes)
even when the self-hosted job has a longer timeout.

Use `--seconds N` alone for a custom duration. Desktop keeps ten minutes of history in that
case. Baselines require the complete duration, cadence and workload of a listed profile.
The optional Desktop `--scenario heavy` uses separate instrumentation outside the comparison.
The short `verify:ui-backpressure` check remains independent.

The default stereo scenario uses a visible 1000 × 600 CSS pixel optimized Dev Workbench. Agent
Control verifies nine default panels, a 60-second Waveform and the selected retention. The rig
checks both stereo lanes and the same Live capture session throughout. UI or audio drops and
loss of visible rendering invalidate the run. Use `--wait` to queue for a busy rig.

Desktop samples every two seconds. Review renderer RSS, host RSS and logical Live history file
length at 10, 30, 60, 90 and 120 minutes, at four hours when applicable and at completion.
The hour-two slope fits a line to observations from 60 to 120 minutes, in MiB per minute.
A missing endpoint by more than ten seconds or a gap over ten seconds makes that trend unavailable.
A busy archive can leave a gap. File length does not measure physical disk usage or cumulative writes.
Review the trends alongside the peak and drop counters. Comparisons are advisory.
Raw JSONL, screenshots, app and console logs and the result land under `artifacts/desktop-soak/`.

### Shared Live reader soak

Build the capture harness and check device enumeration as for Desktop Soak. Use an
unlocked console with no other dev app. The following commands build a separate
optimized dev app in `artifacts/reader-soak/target` and run it under the rig lease.

```sh
npm run soak:readers:build
npm run soak:readers -- --seconds 20 --every 2 --wait
npm run soak:readers -- --wait
```

The diagnostic frontend adds two simulated readers to the default Desktop's
Workbench. Both use the real Live channel and history API. They share a WebView
and follow Desktop demand with minimal panel layouts. They send no USB or network
traffic. This checks reader delivery and recovery independently of board and
browser rendering. The visibility check needs Hide and Minimize support.

Both runs first stall one reader, reconnect it, hide and minimize the window
without querying it for 12 seconds each, then Stop, resume and Clear twice.
The continuous phase defaults to 15,300 seconds, with a slow reader every 30
minutes and a reconnect every hour. Confirm the first retained timestamp
advances and the retained interval still spans four hours. Only runs of at
least 14,460 continuous seconds check rollover. Inspect `samples.jsonl` and
`result.json` in the printed directory for the build hash, source revision,
fault events, delivery counters, signal and process samples. A dirty build
records its working tree status. Keep these results separate from the
single-reader Desktop and Capture baselines.

### Agent Control acceptance

Agent Control Acceptance runs on the desktop rigs against an exact commit reachable from
`main`. It includes a fresh Welcome profile, File and Live-history Spectrum readings, immediate
UI navigation and dialog acknowledgment checks, and window recording. The window summary
reports the Linux backend and whether a visible recording and minimized capture ran. Native
Wayland reports minimized capture as unsupported. Windows uses the rig's VLC to decode the
recording and checks for visible pixels before and after a minimize/restore cycle.

Update, Dock, capture, Agent Control and desktop-performance acceptance results can be indexed in
one local report without rerunning their scenarios:

```bash
npm run acceptance:report -- \
  --target HEAD \
  --evidence artifacts/update-acceptance/<sha>/runs/<run>/result.json \
  --evidence artifacts/macos-dock-reservation/<run>/result.json \
  --evidence artifacts/capture-smoke/<sha>/<run>/result.json \
  --evidence artifacts/agent-control-smoke/<run>/result.json \
  --evidence artifacts/desktop-performance/<sha>/<run>/result.json
```

Evidence selection is explicit; the command never guesses which run is latest. It writes JSON and
Markdown under ignored `artifacts/acceptance-report/`. Missing, stale and incomplete cells are
reported as advisory gaps and do not return a failure exit code. A failure recorded against the
target SHA does. This report organizes evidence; it does not approve a stable release or replace
the domain-specific update verifier.

Each stereo soak generates one continuous 48 kHz stereo PCM file and plays it once.
Capture adds 32 seconds of headroom and Desktop adds 120 seconds. Allow roughly 1.4, 2.8,
5.6 or 16.7 GB of temporary space respectively for the four profiles, plus space for
history, build output and diagnostics. The two shorter profiles use RIFF WAV. The two
longer profiles use RF64 WAV with 64-bit lengths. Synthesis uses bounded memory and normal
teardown removes the file. Avoid looping short files because VLC's restart can insert
silence and create real intersample peaks, invalidating the constant-signal drift check. The
0.01 dB drift limit and historical warmup windows remain unchanged.

Reviewed full-duration reference recordings are versioned under
[`fixtures/capture-soak-baselines/`](../fixtures/capture-soak-baselines/README.md). The
capture-soak workflow records its runner and measurement contract, verifies complete evidence,
and compares recomputed spreads against compatible references. Historical deviations are advisory;
missing references and a single reference are reported explicitly, not presented as an established
normal range. References are promoted only by reviewed repository changes, never automatically.
The archive README owns the verification, cohort and update procedure. Routine output remains in
ignored `artifacts/soak/` and the 90-day Actions artifacts.

For an unexplained late True Peak jump, use `npm run soak:capture -- --evidence --wait`.
The opt-in capture harness keeps the exact Float32 PCM passed to its summary meter,
with approximately three seconds before and after a new maximum greater than 0.01 dB
above its post-120-second baseline. Up to four clips are saved beside the JSONL in a
fresh `.evidence` directory, as Float32 WAV plus frame offsets and peak metadata.
The PCM ring runs on the existing consumer thread; a separate bounded writer handles
disk I/O. No callback-thread I/O is added. A pending clip is saved with incomplete
post-roll marked on shutdown, and evidence write failures fail the capture command.
The `PLVS_CAPTURE_EVIDENCE_DIR` environment variable is private to harness builds;
the soak wrapper sets it only when `--evidence` is requested. Evidence stays local.
To validate the complete recording path, run
`npm run soak:capture -- --seconds 150 --every 1 --evidence --evidence-self-test --wait`.
This explicitly marked diagnostic inserts a 10 ms interruption at 130 seconds in
the source file. Expect exit 1 and an evidence clip that reproduces the peak on
replay; exit 0 or a missing clip does not validate the recorder. This intentional
failure is not a normal soak baseline. Never pass this flag to a baseline run.

## Theme design review

Capture a baseline before changing built-in colours or renderer composition:

```bash
npm run theme:gallery:semantic -- --out-dir artifacts/theme-gallery/before-semantic
npm run desktop:dev
# In a second terminal, with a stopped, empty Live workbench containing all eight modules:
npm run theme:gallery:product -- --out-dir artifacts/theme-gallery/before-product
```

Repeat into separate `after-*` directories. Keep the same window bounds, interface size, display
scale, and panel settings. The product runner analyzes a deterministic stereo file, captures both
themes at 100% Surface Opacity, and restores selection, source, axes, and every panel control it
changes. Each theme starts from the same panel controls and axes. The manifest includes classic
Waveform fill and Stereo Map Position/M/S fill examples in addition to the ordinary panel scenes.
The semantic report and the editor share final-role visual checks; warnings are review aids, not
publication gates. Semantic borders retain their compiled alpha.

The report's `focusedMatrix` entries start as `notCaptured`, with no evidence. They are a checklist,
not proof that those conditions were tested. Record screenshot paths and observations separately
for the conditions relevant to the design:

| Surface                  | Conditions                                                                              |
| ------------------------ | --------------------------------------------------------------------------------------- |
| Theme Preview            | Overview controls, hover, disabled/selected controls, Panels fills, Visual Review links |
| Actual menus and editors | Popover, Settings, Theme Editor, modal surface and text hierarchy                       |
| Workspace                | Narrow/wide panels, Live/Snapshot distinction, mono/stereo/high channel counts          |
| Dock                     | Live source, 56/82/160 CSS px; capture `main` after each acknowledged Dock transition   |
| Native composition       | Supported OS/display scales, Glass and Surface Opacity, hide-chrome/fullscreen          |

Use Agent Control for desktop captures and compare pixel values for changed renderers. The Theme
Preview is illustrative and cannot replace real panel screenshots. Dock cannot enter from File
mode: restore Live first, preserve the existing capture state, and restore the original Dock height
and enabled state when finished. Do not claim a platform or data mode was tested from a different
one's screenshot.

Current default-theme output lives in `builtinThemesV2.test.js` snapshots. Update those snapshots
only after reviewing an intentional design change. Frozen V1 fixtures and migration tests are a
separate compatibility contract and must not be rewritten to match the new defaults. Built-in
themes still author no Advanced overrides; a shared recipe change also affects custom themes
using Auto and needs corresponding compatibility review.
