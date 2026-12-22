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

When splitting a suite, compare the scenarios and run the pieces independently and
together. Investigate order dependencies. Compare elapsed time over repeated runs with
the same worker settings and machine load. Parallel case durations overlap. Record
intermittent failures with the input, order, platform and logs before changing timeouts.

## Check the strength of the evidence

Coverage shows which code ran. Read the scope and exclusions in [Vite configuration](../../vite.config.js)
before interpreting a percentage. For a missed branch, identify a reachable input and
the consequence of getting it wrong. A line can execute without any assertion checking
its output. A high percentage alone cannot justify deleting a case.

Mutation testing is an optional diagnostic. In an isolated copy, start with passing
tests and introduce one plausible fault, such as accepting an invalid Preset. Run the
same tests and check which assertion detects it. Restore the original between trials.
If a fault survives, distinguish an equivalent change, an unexecuted path and a missing
assertion. A timeout or build failure is inconclusive. Repeat the same faults after
cleanup. Matching results on a finite sample do not prove two tests interchangeable.
