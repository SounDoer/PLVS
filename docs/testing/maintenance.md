# Writing and maintaining tests

Use the [risk and evidence map](README.md#find-the-check) to choose the boundary.

## Write a case that can fail for the right reason

- Name the condition and expected outcome. Include the distinguishing value or reason
  in each parameterized case so a failure identifies the input.
- Choose a unit test for a calculation, an integration test for cooperating owners and
  a running app for native behavior. Mock an unavailable dependency at its boundary.
  Keep the logic under test real. A mocked renderer can verify its inputs only.
- Use the [test environment rules](../pitfalls.md#tests-and-tooling). Keep pure logic in
  Node. Give each test fresh mutable data and clean up timers, subscriptions and processes.
  Wait for an observable event or control the clock when time is part of the behavior.
- Derive expected values independently from a specification, known signal or recorded
  incident. For floating point comparisons, explain the tolerance in the measurement's
  units. See [exact history fixtures](../pitfalls.md#exact-history-fixtures-must-respect-float32).
- Prefer observable outputs over local function names, class order or call counts.
  Static checks are useful when the artifact itself carries the contract, such as an
  installer setting. Parse structured data when possible. Assert the absence of a write
  when the guarantee is that refusal has no side effects.

## Check UI behavior and design rules

Component tests should exercise input and observe accessible roles, labels, state
and effects. The [component test guard](../../src/testing/componentStyleAssertionContract.test.js)
rejects assertions on rendered class strings. Include it when editing component tests.

For example, the transport control should compact before hiding its clock and recover
when space returns. [Simulate the available widths](../../src/components/SourceTransportCluster.test.jsx)
on both sides of each boundary. Keep shared styling requirements in a separate
[design rule test](../../src/components/ui/transportStyleContract.test.js). When utilities
must appear together, check membership within one declaration. Reordering independent
utilities should pass and changing the required accent should fail. Use the
[visual acceptance checks](../design-system/README.md#acceptance-checks) for actual pixels.

```sh
npm test -- SourceTransportCluster.test.jsx transportStyleContract.test.js componentStyleAssertionContract.test.js
```

## Preserve regressions during cleanup

A regression test records the conditions that once caused a failure. Keep enough context
to reconstruct the failure even after the implementation changes.

| If two cases share…                     | Review action                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------- |
| Setup, with different outcomes          | Extract a small fixture factory. Keep meaningful inputs visible at each call site.    |
| A rule, with different inputs           | Parameterize the cases and retain boundary values and incident inputs.                |
| An expected number, at different layers | Keep distinct checks where computation, transport and display can fail independently. |
| Inputs, boundary and assertions         | Identify the remaining case that catches the same fault before removing a duplicate.  |
| A retired feature                       | Check older files, migration paths and supported versions before retiring the case.   |

For example, importing a legacy Dock document containing the removed Timecode module
exercises compatibility that a round trip through today's exporter cannot reproduce.
Keep that input in the [portable Preset suite](../../src/transfer/portablePreset.test.js).

Split by behavior when unrelated scenarios obscure which setup matters. Run each
piece alone and all pieces together. For example, `npm test -- useAgentControlBridge`
selects the whole bridge family. Compare full scenario names, occurrence counts and
skip status across the old and new files. Review any renamed cases and changed
assertions. Equal totals can hide a lost case and a duplicate.

## Reproduce an order-dependent failure

If a case passes alone, rerun its whole file in the usual order and then shuffle it.
Keep the failing seed, revision, platform, worker count and first failing assertion.
For a wider investigation, remove the file filter to shuffle the default suite.

```sh
npm test -- src/tray/TrayWorkbenchPanel.test.jsx --maxWorkers=4
npm test -- src/tray/TrayWorkbenchPanel.test.jsx --maxWorkers=4 --sequence.shuffle --sequence.seed=20261222
```

Find the earlier case that leaves state behind. Keep the failing order while working,
then try another seed and the usual order. Check the following sources of interference
before extending a timeout or adding a retry.

- **Mocks.** Clearing calls leaves implementations in place. Limit a simulated failure
  to the intended call. [Unregister dynamic mocks](../../src/persistence/profile.test.js)
  when restoring real modules. Resetting the module cache alone leaves registrations active.
- **Cached work.** Give a [first-load scenario](../../src/components/UpdateDialog.loading.test.jsx)
  its own file when an earlier render can warm a lazy import.
- **Clocks.** When testing a deadline, advance to just before it and then across it.
  Restore real timers even on failure. If jsdom has scheduled rendering, unmount and
  [drain pending work](../../src/tray/TrayWorkbenchPanel.test.jsx) before restoring the clock.
- **Shared fixtures.** Build fresh mutable state for each case. For expensive setup,
  [copy a clean Git repository](../../scripts/release-content-review.test.js) so each
  case can change tags, history and files independently.

## Measure a speedup

Compare revisions on the same machine with matching dependencies, filters, worker
limits and coverage settings. Run one suite at a time. Repeat each version several
times, alternate versions when practical and note cold starts or competing work.
For a focused comparison, save a distinct report per run.

```sh
npm test -- useAgentControlBridge --maxWorkers=4 --reporter=json --outputFile=artifacts/bridge-run-1.json
```

Use elapsed time for the whole command. Parallel case durations overlap. Report the
median and range, including any failures separately. If timings overlap, describe
the observed difference and its uncertainty. Measure the default suite separately
before claiming a repository-wide gain. Extra jsdom environments add startup work.

## Check the strength of the evidence

Coverage shows which code ran. Read the scope and exclusions in [Vite configuration](../../vite.config.js)
before interpreting a percentage. For a missed branch, identify a reachable input and
the consequence of getting it wrong. A line can execute without any assertion checking
its output. A high percentage alone cannot justify deleting a case.

Additional mutation testing beyond the automated checks is optional. In an isolated copy, start with passing
tests and introduce one plausible fault, such as accepting an invalid Preset. Run the
same tests and check which assertion detects it. Restore the original between trials.
If a fault survives, distinguish an equivalent change, an unexecuted path and a missing
assertion. A timeout or build failure is inconclusive. Repeat the same faults after
cleanup. Matching results on a finite sample do not prove two tests interchangeable.

For example, run `npm test -- src/transfer/portablePreset.test.js -t panelOpacityPercent`.
Confirm the filter selects the boundary cases. In a disposable copy, make the validator
reject zero and check that the valid import fails. Restore it, allow a value of 101
and check that the rejection case fails. Record the input, changed condition and
detecting assertion for each trial. Use these findings to choose a missing case
without imposing a mutation score on unrelated work.

## Automated test checks

- Run `npm run test:quality` for a fast scan of both Vitest configurations.
  The default suite runs the application scan. Marketing checks run separately
  with `npm run test:marketing`. The scanner flags unconditional focus or skips,
  missing or empty inline cases, simple self-comparisons, unused expectations
  and unchecked returns in straight-line statements and if/else branches.
  It compares literal callback tokens in the same block, ignoring comments
  and spacing. Preserve distinct fixtures, setup scopes and parameter tables.
  A separate guard rejects the old file-analysis pattern that returned early
  when a decoder was missing. Other native tests, shared helpers and equivalent
  implementations need human review. A call by itself cannot prove a result.
- Run `npm run test:mutations` for Preset opacity, displayed Stats precision and
  conflict retries. The local change gate and the CI contracts job run these
  three probes. Each runs the real suite in a clean process, then transforms
  one module in memory with the Vitest disk cache disabled. The specific test
  must pass first and then fail with an assertion. If a target moves, update
  its anchor and detector in [the probe list](../../scripts/test-mutations.mjs).
  Check the replacement control and fault. Do not count an empty filter, stale
  anchor, timeout or unrelated error as detection.
- Read the CI job summary and the 30-day metrics artifact. Only default Vitest
  runs enter these totals. Coverage runs and ordinary runs have separate
  baselines. CI looks for the most recent matching artifact among 30 successful
  main pushes and the latest 100 artifacts of that mode. A first run or missing
  baseline shows current values alone. Coverage decreases, new skips, changes
  over 5% in file or case counts and elapsed time growth over 25% produce
  advisory warnings. Investigate the affected branches and repeated timings
  before deciding whether a change needs correction. Coverage excludes
  generated sources and shared UI primitives. Rust, physical acceptance and
  marketing remain separate evidence.
