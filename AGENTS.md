# AGENTS.md — PLVS

PLVS is a real-time audio metering desktop app: Tauri 2 + Rust backend, React 19 + Vite frontend.
This file records only what an agent cannot infer from the code. Details live in `docs/`.

| Topic                                        | Where                          |
| -------------------------------------------- | ------------------------------ |
| Architecture, audio pipeline, IPC, theming   | `docs/architecture.md`         |
| Engineering traps and incident context       | `docs/pitfalls.md`             |
| User guide (source of the website docs page) | `docs/user/`                   |
| Agent Control CLI commands and JSON contract | `docs/user/cli.md`             |
| Agent Control implementation contract        | `docs/agent-control/README.md` |
| Product scope and boundaries                 | `docs/prd.md`                  |
| Design System                                | `docs/design-system/README.md` |
| Testing, regression coverage and QA          | `docs/testing/README.md`       |
| Metering accuracy and report comparison      | `docs/testing/metering.md`     |
| User-facing terms, Chinese subtitle forms    | `docs/glossary.md`             |
| Local dev, CI, versioning                    | `CONTRIBUTING.md`              |
| Specialized maintainer workflows             | `docs/README.md`               |
| How the documentation itself is organised    | `docs/README.md`               |

When the docs and the code disagree, **the code on `main` wins**.

Add a pitfall here only when code cannot reveal it, automation cannot reliably prevent it, and the
failure cost is high. Keep the entry actionable and put durable incident context in
`docs/pitfalls.md`.

## Commands

| Command                                | Purpose                                                |
| -------------------------------------- | ------------------------------------------------------ |
| `npm run desktop:dev`                  | Run the dev app; audio capture works only in Tauri.    |
| `npm run worktree:setup`               | Prepare and verify a new linked worktree.              |
| `npm run worktree:doctor`              | Diagnose Node, dependencies, Rust and FFmpeg sidecars. |
| `npm run desktop:control -- <command>` | Run the dev CLI against the already-running dev app.   |
| `npm test`                             | Run the Vitest suite once.                             |
| `npm run check`                        | Run the full repository gate.                          |
| `npm run check:changes`                | Select the safe gate for the complete pending change.  |
| `npm run smoke:capture`                | Exercise real capture hardware.                        |
| `npm run smoke:agent-control`          | Exercise Agent Control against the running dev app.    |
| `npm run soak:desktop`                 | Run two hours with ten minutes of Live history.        |
| `npm run soak:capture`                 | Run the two-hour capture soak.                         |

## Agent Control

Agent Control is the supported way for agents and automation to inspect or change the state visible
in a running PLVS window. Windows uses a current-user named pipe. macOS and Linux use private Unix sockets.

- Use Agent Control first for PLVS state, UI navigation, and visual review (`visual screenshot`).
  Use computer use only to test actual input behavior (hover, scrolling, dragging, focus), interact
  with system UI or external apps, or handle a confirmed capability gap; state the specific reason.
  Diagnose CLI failures (identity, instance, version, availability) before falling back. Never use
  computer use to bypass Agent Control permission or user-only boundaries.
- Start the dev app with `npm run desktop:dev`, then use a second terminal for commands such as
  `npm run desktop:control -- inspect --json`. The wrapper builds `plvs-cli` with `dev-identity` and
  targets only the dev app; it neither starts the GUI nor controls an installed stable PLVS.
- Quick workflow: `capabilities` → `inspect` + `ui inspect` → the owning command family (use
  `schema get` / family `describe` as needed) → `visual screenshot` for visual verification.
  Retain `revision` and `uiGeneration`; mutations require `--expected-revision`, and UI navigation
  also requires `--expected-ui-generation`. After a conflict, inspect and reconcile instead of
  retrying blindly. Use `--dry-run` where supported. See [CLI workflow](docs/user/cli.md#agent-workflow).
- Live mutations must pass through the running React application's existing business functions,
  safety guards, native integrations, and persistence paths. Do not mutate stores or native state
  directly to add a CLI shortcut.
- When extending Agent Control, follow the synchronization checklist in
  `docs/agent-control/README.md` and update the schema, read/patch mapping, documentation, capability
  declaration, and contract tests that cover the changed surface. Never hand-edit
  `docs/agent-control/generated/`.

## Project structure

Only the directories that carry rules are listed; the rest of the tree speaks for itself. What you must not do with them is under Boundaries.

- `src/ipc/` — the frontend's boundary to the Rust audio engine.
- `src/persistence/` — split into domains (see Known pitfalls).
- `src-tauri/src/audio/`, `dsp/`, `engine/` — the capture layer (see Testing).
- `src/generated/` — generated by `npm run theme:generate`, which prebuild runs for you.
- `.agents/skills/` — repository-scoped agent skills, discovered automatically from anywhere in this repository.

## Documentation

`docs/README.md` owns the document map. These placement rules bind agents:

- Save working specs, plans, and investigations in the private PLVS-Notebook repository when available.
  Maintainers can use a sibling `PLVS-Notebook` checkout and follow its `AGENTS.md` for record placement.
  Routine work needs no separate record. Without archive access, keep working notes in the
  conversation and proceed with the product work. Do not recreate an archive in this repository.
- Keep durable conclusions and their reasons in the relevant maintained documentation. Public contributors
  must be able to build, test, and maintain PLVS with this checkout alone.
- User-visible behaviour changes update the matching `docs/user/` chapter in the same commit.
  README and website summaries are reconciled at release; `docs/prd.md` changes only when a
  promise or non-goal changes.
- Stable release review follows `docs/release-operations.md`. Changes to data handling or
  third-party services also follow the privacy review in `docs/website-and-sharesets.md`.
  Fingerprints are omission guards, not substitutes for semantic review.
- Extend `scripts/documentationStructure.test.js` for facts the code owns instead of testing prose.
- Record a significant design decision in its Notebook project when someone could reasonably
  ask why the simpler choice was rejected. Keep the durable reason in the relevant PLVS document.
  Preserve earlier decisions and identify the record that supersedes them.

## Code style

Before changing desktop UI, check for and reuse applicable PLVS components and design tokens.
Start with the [Design System map](docs/design-system/README.md#find-the-rule) and follow the relevant rules and implementation links.

After changing shared design values, assets, controls or design guidelines, run
`npm run design:check` with a trusted sibling `../PLVS-Hardware` checkout. Report
differences or an unavailable checkout. Desktop can ship independently. When the
task includes hardware sync, follow the [Guition LCD V2 workflow](docs/design-system/README.md#guition-lcd-v2-displays)
and the Hardware checkout's `AGENTS.md` before updating either display's assets.

Documentation, comments, commit messages and PRs are in English. String literals that must match localized OS/UI text are the exception.
Line endings are LF (`.editorconfig`, `.gitattributes`). Formatting and lint are enforced by `npm run check` — no need to memorize the rules.
UI-visible labels across PLVS default to Title Case unless there's a specific reason not to, e.g. `Max Hold`, `Channel Pair`; `aria-label`s stay lowercase — a separate, non-user-facing convention.
New or renamed UI labels use the terms in `docs/glossary.md`; a new term is added there in the same commit.
The three app identities are `stable`, `dev` and `preview`. "Release" names the Cargo profile and the act of publishing a version, never an identity. The dev identity's programs are the dev app and the dev CLI. `scripts/documentationStructure.test.js` rejects the earlier spellings; the archived ADRs keep them, and `docs/desktop-development.md` maps old to new.

## Testing

Before adding, editing or removing tests, read [Testing and QA](docs/testing/README.md)
and [test maintenance](docs/testing/maintenance.md). Name the user-visible failure,
look for an existing case at that boundary and extend it when possible. Before removing
a regression, demonstrate which remaining case detects the same fault. Never turn a
missing prerequisite into a passing test. Report the checks run, revision, environment,
skips and unverified risks. Run the separate marketing suite for marketing changes.

Tests sit next to the source file they cover, named `*.test.js` / `*.test.jsx` (Vitest). Rust tests run via `npm run rust:test`.

For numerical meter changes or a reading comparison, use the
[PLVS metering validation skill](.agents/skills/plvs-metering-validation/SKILL.md) to select
the relevant checks and report gaps. Keep mandatory capture acceptance separate.

**The capture layer is not covered by CI.** After changing `src-tauri/src/audio`, `dsp` or `engine`: neither `npm run check` nor CI touches that code, because the runners have no sound card. A bug there ships with an all-green board.

Every stable release runs `smoke:capture` for the exact commit on self-hosted Windows, macOS and
Linux runners (`capture-acceptance.yml`, `docs/release-operations.md`) and will stop
the release when it fails. It has no bypass flag, deliberately: a gate you can wave through is not a
gate. Fixing it means fixing the harness build or the rig. A runner that is off makes the release
wait and then fail; never add a way to skip a platform.

After capture-layer work, remind the user to run `npm run soak:capture` (2 hours by default). It is the only thing that surfaces leaks and metric drift and does not gate releases. `capture-soak.yml` runs it on all three home runners when dispatched for a `main` commit (it has no schedule); a run is not evidence for a later commit. Complete runs are kept in `artifacts/soak/` and the workflow's Actions artifacts as the baseline: read a new run's drift against the spread of complete runs on the same platform with the same duration and measurement contract, recomputed from the files, not only against the script's 0.01 dB limit — a value well under the limit but far outside the usual spread still deserves a look. Treat a red soak as a lead, not a verdict.

## Git workflow

**Commits follow [Conventional Commits](https://www.conventionalcommits.org/), scope included:
`fix(cli): ...`.** Nothing lints this, but `.agents/skills/plvs-release` reads the types to pick the SemVer
bump and group the CHANGELOG, so an unprefixed commit silently drops out of the release notes.

**Checks follow the complete change scope.** CI runs on push and pull requests, not on commit:

- During implementation, run focused tests for the behavior being changed. Keep each commit
  coherent and reviewable, but do not rerun the complete repository suite solely because a commit
  is being created. The pre-commit hook selects staged formatting, Rust formatting, and Cargo lock
  consistency checks without running unrelated toolchains.
- After behavior validation and before pushing or merging, request independent review when a
  regression could lose or corrupt user data, break compatibility across components or versions,
  or make a core workflow fail on a supported platform, hardware configuration, or app state.
  Follow the [independent review skill](.agents/skills/plvs-independent-review/SKILL.md) to run
  `npm run review:change` on the outgoing commit range and act on the results.
- Before each push or merge, run `npm run check:changes` once after the final intended commit. Its
  shared classifier examines every pending commit plus staged, unstaged, and untracked files.
  Contracts, frontend, and native changes select progressively broader gates; mixed or
  unknown changes and unavailable baselines fall back to the full `npm run check`.
- A successful `check:changes` remains valid while `HEAD`, the index, and the worktree are unchanged.
  Do not repeat it before the same push. Any rebase, commit amendment, generated-file update, or
  working-tree edit invalidates it.
- For a push to main, validate a clean checkout. The pre-push hook checks the successful
  result against both ends of the update. If unrelated edits belong to someone else,
  validate the intended commits separately and leave those edits in place. Never bypass
  the hook. Verify the exact push in CI, including skips and the test trend summary.
- Stable desktop releases always run the full gate.

**Website:** edit presentation in [PLVS-Website](https://github.com/SounDoer/PLVS-Website). For publication, use `.agents/skills/plvs-website-publish/SKILL.md`; durable maintainer
instructions live in `docs/website-and-sharesets.md`.

The version must match in three places: `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`. `npm run version:check` verifies this.

**Worktrees and branches.** Big features get one isolated worktree under the tool-specific prefix
(`.claude/worktrees/`, `.codex/worktrees/`, or `.cursor/worktrees/`). Run `npm run worktree:setup`
immediately. Do not reuse one fixed worktree. When work merges or is dropped, remove its worktree
and branch; deleting an unmerged or remote branch still requires the user's authority. Preserve
`archive/` branches and confirm that parked dependency branches are no longer needed.

## Boundaries

The one place rules are stated as rules. Each entry says what, not why; the why is in the section that owns the subject.

**Never**

- Edit anything under `src/generated/` or `docs/agent-control/generated/` by hand.
- Route around a red `smoke:capture`.
- Reach the audio engine from a component. All engine traffic (invoke / Channel / Event) goes through `src/ipc/`. This covers the audio engine only — window, tray, always-on-top and autostart call `@tauri-apps/api` straight from their hooks by design. Do not "fix" them.
- Allocate, lock, or syscall on the audio callback thread. See realtime-safe under Key terms in `docs/architecture.md` when touching `src-tauri/src/audio` or `dsp`.

**Ask first**

- Moving work off `main`. Work lands on `main` by default and history stays linear, so ignore any generic "never commit to the default branch" habit here. If you judge that a change needs isolating, say so and let the user decide — do not branch silently. Branching here often means a worktree under `.claude/worktrees/`, not switching the checkout in place.
- Capture smoke is red and you cannot fix the rig.

**Always**

- Shut down any dev servers, app instances, and background processes you started once you are done
  using them, unless the user explicitly asks you to leave them running.
- Follow Git workflow's phase-specific checks: focused tests while implementing, the staged
  pre-commit hook at commit time, and `check:changes` once before push or merge. Desktop release
  checks are never reduced.
- Register every new editor with draft / preview / save / cancel semantics as a blocking editor
  (`useBlockingEditor`), and cover it with tests that the scene operations are refused and that
  nothing was mutated before the refusal. See Known pitfalls.

## Known pitfalls

Read the relevant section of `docs/pitfalls.md` before touching these areas. The short
rules below are the working set; the incident history and rationale live there.

- **Tests and tooling:** Vitest also guards Tauri and installer files. React or persistence tests
  need `/** @vitest-environment jsdom */`; jest-dom matchers are unavailable.
- **Module boundaries:** logic-only code imports `workspace/moduleCatalog.js`, never
  `workspace/registry.jsx`.
- **Windows and dock geometry:** frontend CSS lengths crossing into Rust use the frontend-provided
  `webviewScale`; persisted geometry remains physical pixels; apply chrome before geometry.
- **Capture rig:** verify the `device-enumeration` check from `plvs-cli doctor --json`. In detached
  RDP, expose remote machine audio, start the player after detaching, and reject runs whose loudness
  remains `null`. Build the current feature-gated `capture-harness` binary (`--profile harness`,
  `target/harness/`) when smoke or soak reports exit 2. Drive the rig only through the smoke, soak,
  multi-instance and release-package scripts, which hold its lease; a busy lease means wait (`--wait`), never work
  around it. The lease is per machine, not per repository, so a runner's clone and yours share it.
- **Scene editors:** blocking is based on an editor being open, not dirty. Guard scene operations in
  the business function before mutation; never discard a draft to make an operation proceed.
- **Analysis history:** changing a request key creates a history slab. Key-changing sliders commit
  on release, History Length controls recorded rows, and `deriveRetainedAnalysisKeys`
  selects warm buffers and Spectrum page demand. Use exactly representable Float32 values in exact-equality fixtures.
- **Dock presets:** a dock-disabled preset deliberately does not restore the strip layout stored in
  its snapshot.
- **Rendering changes:** visual sizes are CSS px (`docs/architecture.md`, "Screen-space sizes").
  Verify any change to how a panel renders by comparing Agent Control screenshot pixels before and
  after; tests see neither compositing nor line weight.
- **Persistence:** choose the domain in `src/persistence/index.js`; external writers must notify the
  owning React state. Identify the Workspace or shared Library that owns the data. Validate
  persistence by restarting the app and checking the restored state. Keep boot hydration in Rust.
