# Testing and QA

Start with one failure a user could notice. Choose the smallest test that can reproduce
it, then check any boundary that the test substitutes or cannot observe. For example,
a correct loudness reading in Rust still needs to reach the right panel with the right
units. A simulated device cannot establish whether a physical input delivers audio.

Before editing a suite, read [the maintenance rules](maintenance.md) and check which
[automated checks](maintenance.md#automated-test-checks) apply. Report the failure
the test detects, the evidence from the current revision and remaining gaps.

For test maintenance, see how to [check UI behavior and design rules](maintenance.md#check-ui-behavior-and-design-rules),
[consolidate regression cases](maintenance.md#preserve-regressions-during-cleanup),
[reproduce an order-dependent failure](maintenance.md#reproduce-an-order-dependent-failure),
[measure a speedup](maintenance.md#measure-a-speedup) or
[probe a blind spot](maintenance.md#check-the-strength-of-the-evidence).

For generated signals, official File measurements and comparisons between builds, use
[metering reports](metering.md).

## Find the check

| What changes           | What could go wrong                                          | Evidence to collect                                                                                                                                                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Metering and DSP       | A gate moves or a channel receives the wrong weight          | Check values on both sides of the gate and at equality. Compare known signals with [reference cases](../../src-tauri/src/dsp/ebu_conformance.rs).                                                                                                                                                     |
| Capture and engine     | Live input stalls or measurements drift over time            | Exercise stream transitions in isolation. Use [hardware smoke and soak](../visual-and-capture-validation.md#capture-hardware-and-soak-evidence) for real input and drift.                                                                                                                             |
| Controls and rendering | A control stops responding or a trace moves by a pixel       | Exercise input and resulting state. For panel rendering, compare before and after Agent Control screenshots at matching scale and input. See [design acceptance](../design-system/README.md#acceptance-checks) and [visual walkthroughs](../visual-and-capture-validation.md#ui-visual-walkthroughs). |
| Dock and windows       | A window restores off screen or covers another surface       | Check coordinate conversions and restore order. Verify the affected OS using the [platform procedures](../desktop-development.md#macos-dock-lifecycle-verification) and [geometry rules](../pitfalls.md#windows-and-dock-geometry).                                                                   |
| Workspace and Library  | Changes leak between workspaces or disappear on restart      | Use distinct owners and check both after restart. Exercise migration from existing data. See [persistence](../pitfalls.md#persistence).                                                                                                                                                               |
| Presets and editors    | Import loses legacy settings or Apply discards an open draft | Exercise [portable fixtures](../../src/transfer/portablePreset.test.js) and verify [scene refusal before mutation](../pitfalls.md#scene-operations-and-draft-editors).                                                                                                                                |
| Agent Control          | A stale command changes the current scene                    | Check an accepted request and a stale one through the owning business path. Verify unchanged state on refusal and follow the [contract checklist](../agent-control/README.md).                                                                                                                        |
| Hardware Display       | A late message restores a disconnected display               | Deliver events out of order, check the active connection and verify [hardware behavior](../desktop-development.md#hardware-display).                                                                                                                                                                  |
| Installer and updates  | An upgrade breaks an existing installation                   | Check package contracts and follow [packaged update acceptance](../release-operations.md#packaged-update-acceptance) on the intended platform.                                                                                                                                                        |

## Web Display browser checks

The frontend CI job builds the guest in memory and exercises it in Chromium.
For a local run, install the headless shell for the locked Playwright version or
use an installed Chrome with `npm run test:web-display -- --chrome`.

```sh
npx playwright install --only-shell chromium
npm run test:web-display
npm test -- src/webDisplay/ src/ipc/webDisplay
```

The [browser check](../../scripts/check-web-display.mjs) intercepts requests and
simulates the WebSocket peer. It checks all connection screens at five viewport
sizes, then Live, Snapshot and File across interface sizes and themes. It checks
computed colors, text sizes, usable space, local actions and the absence of
measurement controls and outgoing commands. The [delivery test](../../src/webDisplay/view.test.js)
also exercises the real publisher and shared presentation components.

Use a trusted LAN with test material for physical acceptance. Check browser
toolbars, touch, rotation, sleep and reconnects on devices. Keep invitations and
QR codes out of logs, screenshots and reports.

On macOS, check the host with the optimized dev app and a leased test signal.
Open two browsers, enlarge Spectrum in one, run Live for 15 seconds, stop it
and wait 10 seconds. Minimize the Workbench for at least 330 seconds. Leave
the host untouched, including Agent Control polls, which can wake the WebView.
Check that both sockets keep receiving views without reconnecting. Join from
a new page before restoring the window and verify that the panels appear.
Confirm the original layouts after restore. Repeat with the window hidden,
then visible. Also test joining after the same idle period with no viewers.

## From a change to evidence

1. Describe the initial state, action and observable result. For a bug, reproduce the
   failure on the old behavior when feasible. Check the reason for failure.
2. Look for an existing case at the same boundary. Follow [writing and maintaining tests](maintenance.md)
   to extend it, add a new scenario or decide whether cases can be merged.
3. Run the focused checks while editing. Follow [the contribution workflow](../../CONTRIBUTING.md#git-commits-and-prs)
   for review and the complete change gate. [Release operations](../release-operations.md)
   owns release acceptance.
4. Report what ran, the revision and environment, what passed or failed and anything
   still unverified. For platform-specific checks, confirm the job selected the test
   and the case actually ran. A skip leaves that platform unverified. When changing
   test discovery or CI selection, exercise the relevant paths in the classifier and
   check the job log for the expected case or assertion on the exact commit.

For example, when a Theme editor is open with an unchanged draft, try applying a Preset.
Check that the operation is refused, that the editor and original scene remain intact,
and that no write occurred before refusal. Close the editor and verify that the same
valid Preset can be applied. This last check catches an implementation that always refuses.
