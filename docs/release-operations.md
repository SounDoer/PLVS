# Release operations

This guide owns stable-release review records, packaged update acceptance, self-hosted capture
runners, broken-release response, and signing-secret inventory. The executable release sequence
remains in [the release skill](../.agents/skills/plvs-release/SKILL.md); everyday development and CI
conventions remain in [CONTRIBUTING.md](../CONTRIBUTING.md).

## Stable branches and emergency fixes

Maintain only the latest stable Desktop line. Develop on `main` and retain every shipped snapshot
as an immutable release. Create a temporary branch when a patch must exclude development work.
Preview remains opt-in with its own identity and never receives Latest. Web Display follows Desktop.
Remote and firmware versions stay independent.

| Purpose                      | Required source tip | Command after preflight and push                      |
| ---------------------------- | ------------------- | ----------------------------------------------------- |
| Normal release               | `main`              | `npm run release:dispatch`                            |
| First stable 1.x release     | `main`              | `npm run release:dispatch -- main <rehearsal-run-id>` |
| Emergency patch              | `hotfix/X.Y.Z`      | `npm run release:dispatch -- hotfix`                  |
| Practice without publication | `rehearsal/X.Y.Z`   | `npm run release:dispatch -- rehearsal`               |

Protect `main`, `hotfix/*` and `rehearsal/*` on GitHub before use. Restrict creation and updates
of both temporary namespaces to trusted maintainers, forbid force pushes and review the full diff.
Verify the actual rules. The API's protected flag alone cannot establish their strength.
These branches can supply code to signing jobs and real desktops.

Always dispatch `release.yml` from main. The workflow reads its policy at the dispatch commit
before executing candidate code. It checks the protected tip, version and highest immutable stable
Desktop tag, then requires successful push CI on the matching branch and SHA. Only this validated
call may pass a patch tip to the four acceptance workflows. Standalone rig dispatches retain the
main ancestry check. All Desktop releases share one concurrency group. The workflow rechecks the
source before draft creation and after approval. Restart on a moved source or newer release.

### Emergency patch

1. Fetch full history and tags. From the **highest published stable version**, create a fresh
   worktree on the next patch branch, for example `hotfix/1.0.1` at `v1.0.0`. Run
   `npm run worktree:setup`. A second patch starts at `v1.0.1`, even if Latest temporarily
   points to an older release during incident containment.
2. Reproduce the defect and include a regression test. Keep the history linear with scoped
   `fix`, `test`, `docs` and `chore(release)` commits. Separate fixes from version, CHANGELOG
   and review metadata. Leave workflow definitions unchanged. Inspect the full diff against
   the shipped tag for development features. Commit labels alone cannot establish the scope.
3. Follow public review, independent review and the full release preflight. Push the intended
   branch with `git push origin HEAD`. Check full push CI, then dispatch in hotfix mode.
   Keep the exact candidate's three-platform metering report, capture, package checks and
   applicable packaged update acceptance. Explain any corrected meter readings. Confirm the
   immutable assets, Latest manifest and website after publication.
4. Promptly apply each fix and test commit to main in order with `git cherry-pick -x <sha>`.
   When adapting a conflict retain the exact `(cherry picked from commit <full-sha>)` line.
   Run the regression on main and verify CI. Reconcile the patch notes into the main CHANGELOG
   without overwriting development work. The next main release checks these origin lines
   across all intervening patches. A standard Git revert cancels the port until it is
   restored or replaced. Preserve the Git-generated revert line. Manual edits and custom
   history can change behavior without such a record, so run the regression on the final
   main candidate. Retire the worktree and branch with the required authorization.

### Required rehearsal before Desktop 1.0

1. Choose a reviewed main snapshot containing this automation and the current stable version
   number. This lets the first rehearsal run before any stable tag contains the new CI.
   Record its SHA. Advance main independently and branch `rehearsal/X.Y.Z` from the snapshot,
   using the next patch number. Include a small genuine fix and a new named regression
   case in a fix or test commit. Give it a unique name in its file. Use a plain `it(...)`
   or `test(...)` call with a literal title and inline callback in a Vitest file, or a plain
   Rust `#[test]` function. Vitest cases and suites can put an inline options object before
   the callback. Use static keys without spreads and keep the case enabled and expected to
   pass. Preserve its name and path through the forward port. The gate
   compares complete test inventories before and after each change. Both the original commit
   and its port must increase the file's distinct case count, so keep removals separate.
   Both final trees must retain the case. This source check cannot prove that a test ran.
   Verify the test actually fails before the fix and passes on both lines, and the independent
   main change is absent from the candidate. Prepare and review it as above.
2. Bring the fix and test back to main with `-x`, run the regression and verify push CI there.
   Complete this before the rehearsal dispatch so the exercise covers both lines.
   Rehearsal mode requires all ordinary build and hardware checks and forces packaged update
   acceptance on all three platforms, even for an unrelated fix.
3. Rehearsals use real signing, notarization and short-lived Actions artifacts. Handle the
   builds as test candidates. After bundle and updater manifest validation, `verify-rehearsal`
   rechecks the source. Draft, publish and website jobs must all be skipped. Check the existing
   Latest manifest, stable tag and website are unchanged. Retain the run ID, snapshot, candidate
   and main SHAs, evidence and results. The first stable 1.x dispatch verifies the completed
   rehearsal attempt in this repository via the Actions API. Repeat if changes invalidate
   the evidence. Each shipping SHA still needs fresh acceptance.
4. Separately test historical profiles on isolated installations. Verify settings, Workbenches,
   Libraries and Presets after upgrade and cold restart. Cover direct, patched and skipped-patch
   upgrades as versions become available. The same-source package exercise below cannot establish
   historical data migration. Keep failures open through candidate review.

## Release public-content review

Record the exact reviewed `websiteSourceSha` from PLVS-Website. The release dispatch passes this
commit to the website workflow alongside the published stable tag.

Compare `website/assets/app-icon.svg` at that website commit with the candidate's
`src-tauri/app-icon.svg`. The Press Kit reads the website copy for all three colors.
After publication, check `siteSourceSha` in `publication.json` against the reviewed commit
and verify the color, black and white SVG and PNG files in the published-site Press Kit
before distributing it.

Every stable desktop release requires `docs/release-content-review.json`. This is the latest
review record; git retains previous records. Ordinary development CI does not require a fresh
record. Both `release:preflight` and the remote Release validation job enforce it before builds.

1. Fetch full history and tags. Review the complete range from the highest stable
   `vX.Y.Z` tag to the candidate, including implementation changes. Use `git diff <tag> HEAD`
   across branch histories. Preview and prerelease tags do not count.
   Reconcile `docs/user/`, README highlights, website copy and screenshots. Inspect the current
   images against the shipping UI and retake affected screenshots when appearance changes.
2. Finish the version bump, CHANGELOG and content changes, run the required pre-commit checks,
   and commit the candidate. Run `npm run release:content:snapshot`. This read-only command prints
   a template with pending decisions; it never approves anything or overwrites an existing review.
3. Save the template as `docs/release-content-review.json`. For each of `userGuide`, `readme`,
   `website` and `screenshots`, set `status` to `updated` or `unchanged`, explain `rationale`, and
   supply a nonempty `evidence` array identifying the paths, comparisons or screenshots inspected.
   An unchanged surface still needs a concrete reason. Do not merely replace a stale fingerprint.
4. Run `npm run release:content:check`, then the required pre-commit checks and commit the record.
   Run the full `npm run release:preflight` before pushing and dispatching the exact final SHA.
5. When fixes land after the record, such as while iterating a standalone `update-acceptance.yml`
   or `capture-acceptance.yml` run, leave the record stale until the fixes are finished. Those
   workflows do not read it. Renew it once, reviewing the whole change since the reviewed
   candidate, immediately before the final preflight and dispatch.

The record binds the version, baseline tag and commit, reviewed candidate commit and a fingerprint
of the entire tracked candidate tree, including file modes and asset bytes. Only the review record
itself is excluded to avoid a circular fingerprint when committing it. Any other tracked change
requires renewed review; this deliberately includes implementation changes that can make unchanged
screenshots or prose obsolete. Uncommitted candidate changes, shallow history and missing stable
baselines fail closed. The remote checkout fetches full history and tags.

This gate ensures review decisions are present and current; it cannot prove prose is accurate or
that someone actually inspected an image. It does not replace the privacy review below, real-device
smoke tests, or verification that the subsequent website deployment succeeded.

## Metering acceptance

Every stable release requires [three complete metering runs](testing/metering.md#automated-acceptance)
on the same commit, independently of capture and package acceptance. Prepare all three runners
before dispatch. The reviewed PLVS-Website revision must be able to render the public report.
The release checks this on a read-only runner before creating the draft and verifies the report
digest again after approval. Before publication, it also downloads all seven draft attachments
and checks their filenames and bytes against the assembled set. Inspect `metering.json`
alongside the installer and updater assets.
After deployment compare `/accuracy/readings.json` with the immutable release attachment and
check the version, dates and all three reports. A publication retry uses the original attachment.

## Packaged update acceptance

Packaged update acceptance builds two real versions from one clean commit under an isolated test
identity. It never uses the stable, dev, or Preview identity, data directory, updater key, or feed.
On Linux the packages keep the stable `plvs` package name and paths, which the Linux updater
requires, so the run installs them system-wide and restores the machine afterwards
([ADR 0038](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0038-linux-update-acceptance-installs-the-system-package.md)).

```bash
npm run update:acceptance:build
npm run update:acceptance:run -- artifacts/update-acceptance/<short-sha>
npm run update:acceptance:verify -- artifacts/update-acceptance/<short-sha>
```

The runner drives the real Update surfaces through acceptance-only Agent Control actions. It saves
the first-run preferences, opens details, retries rejected downloads, skips once, confirms both
installation attempts, and quits through the normal application business path. No pointer input or
operator checkpoint is part of a valid run. `update:acceptance:serve` remains a debugging command,
not a release step.

The persistence comparison uses the older app's snapshot after it relaunches with the saved update
preferences and downloads the update. After installation, the runner compares settings and workspace
with that snapshot and reports the names of changed fields on failure.

The registry Tauri updater restores cached manifests and verifies the package signature and signed
version. On macOS it also installs the verified bundle. On Windows the PLVS helper starts the
verified NSIS executable, records its process identity, and holds the startup fence until the
installer exits. The helper then records the result and owns the relaunch. Run
`node scripts/probe-cached-updater.mjs` on Windows to exercise that handoff with a signed disposable
installer before running packaged update acceptance.

Stable releases call `update-acceptance.yml`. When the product update chain changed
(`UPDATE_ACCEPTANCE_PATHS` in `scripts/update-acceptance-code-changed.mjs`), its
self-hosted Windows, macOS and Linux jobs build and run the exact commit, export evidence without
the ephemeral private key or build cache, upload it as short-lived Actions artifacts, and verify all
three platform records in one hosted aggregate job. `release.yml` waits for that reusable workflow before
assembling the Draft, so maintainers never copy acceptance files between machines.

After a successful upload, each platform job removes its local update build directory and exported
evidence from the runner workspace. If acceptance or upload fails, the local files remain available
for diagnosis until a later checkout cleans the workspace.

The workflow has no schedule; GitHub's cron start drifted by many hours and could collide with
release work on the shared rigs. A standalone dispatch also counts the acceptance harness by default
(`include_harness`, `UPDATE_ACCEPTANCE_HARNESS_PATHS`: the acceptance-only Agent Control surface,
the acceptance scripts and workflows). A release does not wait for a harness-only change, because
the harness cannot change what users receive; after changing the harness, dispatch the workflow for
that `main` commit so a broken harness surfaces before release day.

`capture-soak.yml` runs only when dispatched; it has no schedule because GitHub's cron start
drifted by many hours. Dispatch it for the release candidate before a stable release, and after
capture-layer work. It tests the dispatched `main` commit on all three home runners, building the current capture
harness, passing capture smoke and then running `soak:capture` for 7,200 seconds by default with 10-second
sampling. The dispatch can select a full commit SHA reachable from `main`. Both diagnostics
wait for the machine-wide rig lease. Both workflows accept a [run time in minutes](visual-and-capture-validation.md#soak-timing).
Jobs have a four-hour timeout for runs up to two hours and a 26-hour timeout for longer runs.
Soak is diagnostic and does not gate a release. A busy runner can delay a release until its soak
job finishes; a soak never cancels a running release or another soak.

Each platform uploads raw JSONL, smoke evidence, console logs (including drift and RSS summaries),
and the source SHA/run identity for 90 days, including available partial output on failure.
The Actions job summary includes the soak log tail. Failed jobs use normal GitHub Actions failure
notifications; maintainers must enable their Actions notification preferences. Download earlier
complete runs for the same platform and duration to compare post-warmup spreads against the historical baseline;
this comparison remains a maintainer review, not an automated cross-run verdict. Partial runs are
diagnostic only. The computers must be awake with their runner and audio route available.
This schedule exercises capture stability, not continuous visible UI rendering.

The macOS runner stages the older app in a writable path containing spaces and launches that exact
bundle executable as a background child of the long-lived runner. This keeps the update helper's
process session alive while preventing duplicate copies with the same test identity from
redirecting launch to an older path. It first mounts the older DMG read-only, opens About settings,
captures the visible move-to-Applications guidance, proves that no ready package was staged, quits
the isolated app, and unmounts the image. If the cold WebKit snapshot does not settle, the runner
repeats that complete isolated DMG scenario once; a second failure remains a failed scenario.
Before staging the valid package, the runner serves a
stale signature and a truncated package in turn, waits for a real Update retry and visible error,
records screenshots, and proves that neither rejection left a ready package. It then stops the
loopback feed after the valid signed package is cached and records the offline replacement and
restored Dock. Before the successful replacement, the isolated debug identity pauses its helper
before any files change; the runner terminates that exact helper process, relaunches the old app,
captures the visible interrupted-install error, verifies that the cached package remains ready,
and retries through the normal UI. Release builds and non-acceptance identities ignore this fault
injection. Every driven action remains visible in the real product UI and is observed through the
same semantic state that a user action changes.
Do not grant Accessibility, administrator access, or other system permissions merely to make an
acceptance row green; the result must record that boundary explicitly. The Linux runner is the one
recorded exception (ADR 0038): installing a system package needs root, so the maintainer authorizes
its account once for exactly two Polkit actions.

On Windows the same runner silently installs the older isolated NSIS package into a path containing
spaces, launches the exact installed executable, verifies the installer PID recorded by the helper,
and uninstalls only that isolated registration after evidence capture.

On Linux the installed stable package is the only one the updater accepts (`/usr/bin/plvs`, owned
by the APT package `plvs`, with `/usr/lib/plvs/plvs-update-installer` and its Polkit action), so the
acceptance debs keep that package name and paths and isolate only the identity, data root and
updater key. Through `pkexec`, a root-owned tool installs the older deb offline, first recording
what the machine had: no `plvs`, or a `dpkg-repack` copy of the installed version. The run then
checks that Polkit authorizes the product action `com.soundoer.plvs.update` without a password,
drives the same scenarios on a private Xvfb display and session bus, lets the product helper
install the newer deb through its own `pkexec` installer and APT, and requires the installer PID and
the new package version (`apt-package-upgrade`). Cleanup restores the recorded state and fails the
run if `dpkg-query` disagrees. The Polkit password prompt and its cancellation remain a manual
check (`polkit-prompt-and-cancellation`). On every platform,
`update:acceptance:verify` checks package and evidence hashes, the exact source SHA and identity,
all routine scenario verdicts, cleanup, and explicit manual/release-only gaps. A platform claim is
valid only after this runner produces real evidence on that platform; contract tests on another OS
do not substitute for it.

Local stable release preflight reports retained platform evidence as advisory. When updater,
installer, signing, packaging or acceptance dependencies changed since the latest stable tag, the
called `update-acceptance.yml` workflow runs all three platforms for the exact release commit; missing,
invalid or incomplete evidence stops `release.yml` before the Draft. Other releases skip the
platform jobs. `scripts/update-acceptance-code-changed.mjs` owns
that deliberately narrow dependency list; update it when a new path can affect the installed update
chain, rather than broadening the gate to ordinary version or interface-only changes.

The shared acceptance report treats Linux as a base platform alongside Windows and macOS: every
report has a Linux column across update, Dock, capture, Agent Control and performance, and a Linux
cell without real Linux evidence stays visibly `missing`. Producers are connected one domain at a
time, keeping the common envelope and scenario semantics unchanged. Packaged update acceptance has
a Linux producer and gates releases on all three platforms. Contract tests on macOS or Windows are
not Linux acceptance evidence.

## Home capture runners

Hosted runners have no sound card, so every stable release also runs `smoke:capture` for the exact
release commit on three self-hosted runners: [`capture-acceptance.yml`](../.github/workflows/capture-acceptance.yml),
called by `release.yml` before the draft is assembled. Each runner carries the label `plvs-rig`
plus its platform. The draft waits for all three. A runner that is off or logged out makes the
release wait in the queue and then fail; there is no input that skips a platform.

The repository is public and every runner runs as the maintainer's own account, so a job on one
can do anything that account can on that machine. A fork pull request runs the workflow files it
brings itself, which the workflows on `main` cannot restrict. **The boundary is the repository
setting that requires approval before workflows from any external contributor run**
(`all_external_contributors`). `release:preflight` refuses to continue when it is weaker
(`scripts/check-fork-pr-approval.mjs`). Never approve a pull request's workflow run when the pull
request touches `.github/`.

On `main` itself, self-hosted jobs may only live in workflows triggered by `workflow_dispatch`,
`workflow_call` or `schedule`, and never receive secrets. `scripts/selfHostedWorkflowContract.test.js`
enforces this, including through reusable-workflow calls. It parses the workflows and treats any
`runs-on` other than a single hosted image label as self-hosted. It catches mistakes on `main`; it
is not a defence against a pull request.

Check a runner without a release:

```bash
gh workflow run capture-acceptance.yml -f commit_sha=$(git rev-parse HEAD)
```

Each job verifies its own `result.json` names the commit and platform and is `complete`, then
uploads it as `capture-evidence-<platform>`. The runner workspace is reused and cleaned by later
checkouts; the uploaded artifact is the record.

The manual Agent Control Acceptance workflow includes Live Source disconnect and reconnect on
every selected platform:

```bash
gh workflow run agent-control-acceptance.yml -f commit_sha=$(git rev-parse HEAD)
```

The workflow holds the machine-wide capture lease throughout acceptance. The reconnect case
disables and restores only the VB-Cable recording endpoint on Windows, removes and recreates a
temporary aggregate input backed by BlackHole on macOS, and removes and recreates a private null
sink on Linux. It verifies that PLVS stops and keeps the exact Source selected, rejects Start while it is
unavailable, and only measures again after an explicit Start following reconnection. Cleanup
restores the test route and any recording defaults it changed. The Actions artifact contains
case results without local device identifiers.

After the three builds, `release.yml` also calls
[`release-package-smoke.yml`](../.github/workflows/release-package-smoke.yml) on the same runners. It
downloads the exact `release-candidate-<platform>` artifact and runs
`scripts/release-package-smoke.mjs` on it: the portable ZIP on Windows, a copy of `PLVS.app` from
the DMG on macOS, the deb unpacked with `dpkg-deb -x` on Linux. Nothing is installed. The app starts
from a temporary directory with `--plvs-test-app-data-root` ([ADR 0035](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0035-packaged-builds-accept-an-isolated-data-root.md))
on a seeded profile in which only Agent Control is enabled, so the maintainer's own PLVS, running or
not, and its settings are untouched. The package's own `plvs-cli` runs the base Agent Control
smoke scenarios, selects the rig device, starts Live under the rig lease and requires the reading
to match the rig tone (integrated loudness and both channel peaks within 0.5 dB), then takes a
screenshot while metering. `release-package-evidence-<platform>` holds `result.json`, the
screenshots, the silent recording and the app log; `scripts/verify-release-package-evidence.mjs`
checks their sizes and SHA-256 before upload. Exit 1 is a package defect, exit 2 a rig or runner
problem.

Visual captures wait for WebView animation frames, which stop while a window is hidden, a display
sleeps or a remote-desktop session switches. Screenshots and the recording start therefore retry
once on `renderNotSettled` only, recording the retry in `warnings`; a second unsettled render or any
other failure still fails. On macOS this script and `run-update-acceptance.mjs` hold
`caffeinate -d -i` for their own lifetime. That cannot unlock a locked screen or render without a
display, so the Mac runner must not auto-lock or sleep and needs an active display (a monitor that
is on, or an HDMI dummy plug) whenever release or dispatched update acceptance can run.

Check the runners against an earlier release run's candidates without a release:

```bash
gh workflow run release-package-smoke.yml -f commit_sha=<release commit> -f run_id=<release.yml run id>
```

Candidate artifacts are kept for seven days.

Setting up a runner (register with a short-lived token from
`gh api -X POST repos/SounDoer/PLVS/actions/runners/registration-token`, kept in memory only;
verify the runner archive against the SHA-256 in its GitHub release before extracting):

| Platform | Account and launch                                                                                                        | Rig                                                           | Traps                                                                                                                                                                                                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Windows  | Maintainer's logged-in account. Not a service: a logon launcher in the Startup folder runs `run.cmd` in the user session. | VB-Cable, VLC, Git for Windows                                | The first `bash.exe` on a Windows desktop's PATH is usually WSL's. The launcher must put `C:\Program Files\Git\bin` first on PATH; the runner cannot take a quoted shell path. Started from an agent inside the Claude desktop app, launch it through `explorer.exe` so it leaves the app's container. |
| macOS    | Maintainer's login account, `./run.sh` in a Terminal window that holds microphone permission.                             | BlackHole 2ch, VLC                                            | A LaunchAgent (`./svc.sh install`) captures silence: TCC attributes the request to the runner's Node, which has no audio entitlement. The runner does not return after a logout, reboot or closing that Terminal. Capture smoke itself passes while locked; package smoke does not (see below).        |
| Linux    | Desktop user's `systemd --user` unit running `runsvc.sh`, with `loginctl enable-linger`.                                  | `pactl`/`paplay` on PipeWire or PulseAudio, `/usr/bin/ffmpeg` | Copy `bin/runsvc.sh` to the runner root first, or the unit fails with `203/EXEC`. Put `~/.cargo/bin` on the unit's PATH and order it after the PipeWire user services. A dedicated user cannot reach the desktop user's audio session.                                                                 |

One-time setup for the release-package smoke, beyond the table above:

- **Windows:** the package smoke needs an active desktop session for recording. Keep the session
  unlocked and locally active while a release runs: locking it or disconnecting Remote Desktop can
  leave Media Foundation with no frames and error `0xC00D4A44`. The window opens on that desktop for
  about a minute. For unattended operation, use the console handoff and reboot setup below.
- **macOS:** grant **Screen & System Audio Recording** permission to the Terminal that launches the
  runner. Without it, package-smoke recording fails with `screenCapturePermissionRequired`. After
  granting the permission, fully quit Terminal, reopen it, and restart the runner before testing.
  Changing how the runner is launched changes the process macOS authorizes, so grant the permission
  again for the new launcher. The copied app is started by the runner, and macOS attributes its audio
  capture to that Terminal, as it does for capture smoke.
- **Linux:** `sudo apt install xvfb`. The `systemd --user` unit has no display, and the smoke starts
  a private Xvfb server when `DISPLAY` and `WAYLAND_DISPLAY` are both unset; do not import the
  desktop session's display into the unit. Unpacking installs none of the deb's `Depends`; when the
  smoke reports missing packages, install them with `sudo apt install <names>`
  (`dpkg-deb -f PLVS_<version>_amd64.deb Depends` lists them all). Without a session bus in the
  unit's environment the app gets a private one from `dbus-run-session` (package `dbus`). The
  rig's `/usr/bin/ffmpeg` must include libx264 and AAC (Ubuntu's `ffmpeg` package does): the
  packaged app records with it, and the smoke exits 2 when recording is unavailable.

### Windows unattended desktop runner

An online runner still needs a usable interactive console for package recording. Leave the
display awake and the test desktop unlocked. An HDMI dummy plug supplies a display but cannot
return a disconnected RDP session to the console. See
[Microsoft's interactive-agent guidance](https://learn.microsoft.com/en-us/azure/devops/pipelines/test/ui-testing-considerations?view=azure-devops)
for console handoff with `tscon`.

Verify disconnect and reboot independently on the dedicated rig. After each, require the runner
to execute the exact-candidate package smoke with screenshots, recording and live audio, without
reconnecting RDP during the test. Capture smoke and runner connectivity alone do not establish
visual readiness. The maintainer keeps the installed tasks, paths and recovery details with the
rig's private setup notes.

### Linux update acceptance runner

`update-acceptance.yml` installs the real `plvs` system package on the Ubuntu runner and restores the
machine afterwards ([ADR 0038](https://github.com/SounDoer/PLVS/blob/421b7333059d94f36a41197ae9c7a0de11c96a66/docs/adr/0038-linux-update-acceptance-installs-the-system-package.md)).
The runner is unattended, so its account is authorized once, from that account in a checkout:

```bash
sudo apt install polkitd pkexec dpkg-repack xvfb dbus libasound2-dev libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev
```

```bash
sudo bash scripts/update-acceptance-linux/setup.sh install
```

```bash
bash scripts/update-acceptance-linux/setup.sh verify
```

`install` writes three root-owned files and nothing else: the package tool
`/usr/local/libexec/plvs-update-acceptance-package`, its Polkit action
`com.soundoer.plvs.update-acceptance`, and `/etc/polkit-1/rules.d/49-plvs-update-acceptance.rules`,
which answers yes without a password to that action and to the product action
`com.soundoer.plvs.update`, for that one account only. The shipped Polkit policy keeps its
interactive default. Because the runner builds the debs it installs, this makes the runner account
root-equivalent on that machine; use it only on a dedicated test machine.
`sudo bash scripts/update-acceptance-linux/setup.sh remove` undoes it; it refuses while a run still
has an original PLVS to restore (`sudo /usr/local/libexec/plvs-update-acceptance-package restore`).
A run refuses to start while any PLVS runs on the machine, and `dpkg-repack` is needed only when a
PLVS package is installed before the run. To run it by hand on that machine from a clean checkout:

```bash
npm ci && npm run ffmpeg:fetch && npm run update:acceptance:build
```

```bash
npm run update:acceptance:run -- artifacts/update-acceptance/$(git rev-parse --short=8 HEAD)
```

Every clone and runner on one machine shares the rig lease (ADR 0039), so a manual `smoke:capture`
and a runner job queue behind each other instead of summing tones. Each runner keeps its own Rust
target directory, several GB. Before dispatching a release, check that all three runners are
`online` and idle:

```bash
gh api repos/SounDoer/PLVS/actions/runners --jq '.runners[] | "\(.name) \(.status) busy=\(.busy)"'
```

## Desktop soak

Dispatch `desktop-soak.yml` for an exact commit on `main`. It runs the optimized Dev Workbench
on the Windows, macOS and Ubuntu home runners, using the same machine-wide capture rig lease as
Capture Soak. Keep the Mac and Windows desktops unlocked throughout the selected stereo session and keep an interactive
Windows audio endpoint available. On Ubuntu, the runner uses a private Xvfb display when its service
has no desktop and a private D-Bus session when needed. The default job runs for two hours with ten minutes of retained history.
Set the run time and history length independently for capacity or endurance checks.

The workflow uploads run identity, native and renderer RSS, audio and UI counters, logs and
available screenshots for 90 days, including partial diagnostics on failure. Review the desktop
comparison per platform. Desktop Soak stays a diagnostic workflow and does not gate a release.

## Long-term acceptance archive

Routine results stay with their Actions runs. Keep reviewed numeric Capture Soak reference
recordings in [the baseline fixtures](../fixtures/capture-soak-baselines/README.md) for future
comparison. Keep reviewed renderer references in the
[desktop soak fixtures](../fixtures/desktop-soak-baselines/README.md). When a release or a regression merits long-term retention, copy that run's evidence
to private storage with the Actions run link, full commit SHA, platform, and run attempt.

## Bad release response

Use this when a published stable release is broken badly enough that nobody else should install
it. Published Releases are immutable: the tag and assets cannot be replaced, and the version
number is consumed for good. The title, notes, prerelease flag and the **Latest** mark can still
change, and the response works through those.

How users reach a version:

- Installed apps read `https://github.com/SounDoer/PLVS/releases/latest/download/latest.json`
  (`plugins.updater.endpoints` in `src-tauri/tauri.conf.json`). GitHub resolves `releases/latest`
  to the release carrying the Latest mark, so moving the mark changes the manifest every installed
  app sees on its next check.
- PLVS uses the Tauri updater's default version comparison and leaves downgrades disabled. The
  updater offers a release only when its version is greater than the running one.
- The homepage download links and guide share the published website's product revision. Moving
  GitHub's Latest mark changes the updater feed. Redeploy the website to change its download links
  and guide. See [website publication](website-and-sharesets.md#website-checks-and-independent-publication).

Steps, with `<bad>` the broken version and `<previous>` the last good stable version:

1. Stop offering the bad release through the updater and GitHub's Latest entry point:

   ```bash
   gh release edit v<previous> --latest
   gh release view --json tagName --jq .tagName
   curl -sL https://github.com/SounDoer/PLVS/releases/latest/download/latest.json
   ```

   The second command must print `v<previous>` and the manifest must carry `<previous>`. Apps older
   than `<previous>` are now offered `<previous>`; apps on `<previous>` or `<bad>` are offered nothing.

2. Warn in the bad release's notes. Put a short notice at the top of the existing body: what is
   broken, "do not install", and a link to `https://github.com/SounDoer/PLVS/releases/tag/v<previous>`
   for the previous version. Keep the rest of the body.

   ```bash
   gh release view v<bad> --json body --jq .body > notes.md
   # Edit notes.md, then:
   gh release edit v<bad> --notes-file notes.md
   ```

3. Redeploy the website against the previous stable product tag:

   ```bash
   gh workflow run deploy-website.yml --ref main -f ref=v<previous>
   ```

   Review the prior guide and confirm the retained website copy is appropriate for that version.
   This keeps the live renderer, reviewed privacy revision, and published Catalogue history.
   After the deploy, confirm that the homepage links and the live marker's `productSha` point at
   the previous stable release. See the website publication guide for exact-revision review.

4. Ship a higher fixed version through the normal `plvs-release` flow. Never retag `<bad>`.
   The fixed Release becomes Latest, then its website job advances the download links and guide.

What this cannot do:

- Users already running `<bad>` stay on it until the fixed version ships; the updater never
  downgrades, and nothing here reaches them. If the defect breaks the update path itself, they must
  download the fixed version manually.
- An app that already downloaded `<bad>` and shows it as ready still installs it: installation uses
  the cached signed manifest, which is still newer than the running version.
- `<bad>`'s assets remain downloadable from its release page; the tag and assets cannot be removed
  or replaced.

## Signing and notarization recovery

The updater verifies packages with the public key embedded in the installed application.
`TAURI_SIGNING_PRIVATE_KEY` and its password cannot be recovered from that public key. If they
are lost, existing installations cannot adopt the replacement trust root through the updater.
Users need to install a build that carries the new public key.

Apple Developer ID signing and notarization use separate credentials. A replacement Developer ID
certificate under the same team does not change updater trust. A lost App Store Connect API key
requires a replacement and an updated key ID. Keep the Apple Developer Program membership and
certificate current. See the [release workflow](../.github/workflows/release.yml) for the exact
secret names and jobs. The maintainer keeps recovery locations and renewal dates in the private
rig and signing notes.
