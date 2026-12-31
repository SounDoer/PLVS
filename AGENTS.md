# AGENTS.md — PLVS

PLVS is a real-time audio meter built with Tauri 2, Rust, React 19 and Vite.
When documentation and implementation disagree, the code on `main` wins.
Keep rules here when code alone cannot explain them. Put procedures in the owning
guide and automate checks where practical.

## Working in a shared checkout

- Before editing and again before committing, check the repository root, branch, status,
  staged and unstaged diffs, and untracked files. Re-read shared files before patching.
  Stage and commit only your own hunks. Review the staged diff before committing.
- Never overwrite, revert, unstage or clean up another session's work without explicit approval.
  For temporary copies, resolve the destination in the shell doing the work, including WSL.
  Use an explicit, separate directory. Verify the actual path before extracting, writing or
  deleting. Stop if it is unexpected or points at the live checkout.
- Stop servers, apps and background processes you started when done unless asked to leave them running.

## Where to start

| Task                                   | Guide                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------ |
| Audio, IPC, rendering and theming      | [Architecture](docs/architecture.md)                                           |
| Product scope and user-visible terms   | [PRD](docs/prd.md), [Glossary and Chinese subtitles](docs/glossary.md)         |
| Desktop UI and shared values           | [Design System](docs/design-system/README.md)                                  |
| Test selection and accuracy            | [Testing and QA](docs/testing/README.md), [Metering](docs/testing/metering.md) |
| Local setup, CI and versions           | [Contributing](CONTRIBUTING.md)                                                |
| Documentation and maintainer workflows | [Document map](docs/README.md), repository skills in `.agents/skills/`         |

## Commands

- `npm run desktop:dev` starts the dev app. Audio capture requires Tauri.
  In a second terminal, `npm run desktop:control -- inspect --json` builds the dev CLI and
  targets only the already-running dev app.
- `npm run worktree:doctor` diagnoses Node, dependencies, Rust and FFmpeg sidecars.
- `npm test` runs Vitest once. `npm run rust:test` runs Rust tests. `npm run check` runs the full gate.
- `npm run smoke:agent-control` exercises the running dev app.
  `npm run soak:desktop` defaults to two hours with ten minutes of Live history.

## Agent Control

- Use Agent Control first for PLVS state, UI navigation and visual review (`visual screenshot`).
  Diagnose CLI identity, instance, version and availability before falling back.
  Use computer use only for actual input behaviour, system UI, external apps or a confirmed
  capability gap. State the reason. Never bypass permissions or user-only boundaries.
- Follow the [CLI workflow](docs/user/cli.md#agent-workflow). Start with `capabilities`,
  `inspect` and `ui inspect`. Use `schema get` or the command family’s `describe` as needed.
  Retain `revision` and `uiGeneration`. Supply `--expected-revision` for mutations and
  `--expected-ui-generation` as well for UI navigation. Use `--dry-run` where supported.
  On conflict, inspect and reconcile before retrying.
- Route live changes through existing React business functions, guards, native integrations
  and persistence. Never mutate stores or native state directly for a CLI shortcut.
  For extensions, follow the [contract checklist](docs/agent-control/README.md#keeping-this-contract-in-step-with-the-app)
  for schema, read/patch mapping, capabilities, documentation and contract tests.

## Code style

- Before desktop UI work, follow the [Design System map](docs/design-system/README.md#find-the-rule).
  Reuse existing components and tokens. Default visible labels to Title Case and keep
  `aria-label` lowercase. Use [glossary](docs/glossary.md) terms and add new terms in the same commit.
- After changing shared design values, assets, controls or guidelines, run `npm run design:check`
  with a trusted sibling `../PLVS-Hardware`. Report differences or an unavailable checkout.
  For the native Remote connection screen, use the same commands with `-- --remote` to target
  a trusted sibling PLVS-Remote instead. Check both consumers after shared changes. Review
  listed rules before `npm run design:sync -- --remote --reviewed`. Keep touch layout native.
  Desktop can ship independently. For hardware sync, read the Hardware checkout's `AGENTS.md`
  and follow the [Guition LCD V2 workflow](docs/design-system/README.md#guition-lcd-v2-displays)
  before updating either display's assets. For coordinated pushes, verify the required Desktop
  commit on published `main` and its CI before pushing the dependent Hardware snapshot.
- Use LF line endings. Write documentation, comments, commit messages and PRs in English.
  Preserve literals that must match localized OS or UI text. The app identities are
  `stable`, `dev` and `preview`. Use “dev app” and “dev CLI”. Reserve “release” for
  publishing or the Cargo profile.

## Documentation

- Keep durable decisions and their rationale in the relevant maintained documents.
  Public contributors must be able to build, test and maintain PLVS from this checkout alone.
- Put specs, plans and investigations in private PLVS-Notebook when available. Follow its
  `AGENTS.md`. Record significant design choices there when the simpler alternative needs
  explanation. Preserve earlier decisions and identify superseding records. Routine work needs
  no record. Without access, keep notes in chat and proceed. Never recreate the archive here.
- Update the matching [user guide](docs/user/) chapter in the same commit as user-visible changes.
  It feeds the website docs. Reconcile README and website summaries at release. Change the PRD
  only for changed promises or non-goals. Extend `scripts/documentationStructure.test.js` for
  code-owned facts and avoid tests of prose.
- Follow [stable release review](docs/release-operations.md) and, for data handling or third-party
  service changes, [privacy review](docs/website-and-sharesets.md). Review the substance of
  each change even when fingerprints match.
- Edit website presentation in [PLVS-Website](https://github.com/SounDoer/PLVS-Website)
  and use the [publication skill](.agents/skills/plvs-website-publish/SKILL.md) to publish.

## Testing

- Before adding, changing or removing tests, read [Testing and QA](docs/testing/README.md)
  and [test maintenance](docs/testing/maintenance.md). Name the user-visible failure and extend
  an existing case at that boundary where possible. Before removing a regression, demonstrate
  which remaining case catches the same fault. Never count missing prerequisites as a pass.
- Put Vitest `*.test.js` or `*.test.jsx` files beside their source. Vitest also guards Tauri
  and installer files. React and persistence tests need `/** @vitest-environment jsdom */`.
  Jest-dom matchers are unavailable. Run `npm run test:marketing` for marketing changes.
- Report checks, revision, environment, skips and unverified risks. For numerical meter changes
  or reading comparisons, use the [metering validation skill](.agents/skills/plvs-metering-validation/SKILL.md).
  Report gaps separately from mandatory capture acceptance.

### Capture and real hardware

- `npm run check` and native CI run Rust tests in `src-tauri/src/{audio,dsp,engine}`.
  Real capture requires separate [hardware acceptance](.github/workflows/capture-acceptance.yml).
  Every stable release must pass `npm run smoke:capture` for the exact commit on self-hosted
  Windows, macOS and Linux runners. Never bypass a failure or add a platform skip.
  Fix the harness or rig. Ask the user if the rig cannot be fixed.
- Follow [capture verification](docs/pitfalls.md#capture-verification) for RDP, device enumeration
  and harness rebuilds. Check `device-enumeration` in `plvs-cli doctor --json`. Reject sustained
  null loudness. Use only smoke, soak, multi-instance and release-package scripts that hold the
  machine-wide lease. Use `--wait` when busy. Never bypass the lease. For exit 2, check the
  lease and current `capture-harness` build before diagnosing a capture failure.
- After capture-layer work, remind the user to run `npm run soak:capture` for leaks and drift
  (two hours by default, outside the release gate). `capture-soak.yml` runs on demand on all
  three rigs for one `main` commit. Evidence applies only to that commit. Recompute the drift
  spread from [complete runs](docs/pitfalls.md#soak-runs-are-the-drift-baseline) in `artifacts/soak/`
  or Actions artifacts with the same platform, duration and measurement contract. Investigate
  outliers even below 0.01 dB and treat failures as leads.

## Git workflow

- Keep history linear on `main` by default. **Ask before moving work off main.** For a large
  feature, propose isolation first. Once approved, create a fresh worktree under
  `.claude/worktrees/`, `.codex/worktrees/` or `.cursor/worktrees/` and run `npm run worktree:setup`
  immediately. After merge or abandonment, remove the worktree and branch subject to these
  limits. Preserve `archive/`, confirm parked dependency branches are obsolete and get approval
  before deleting any unmerged or remote branch.
- Use scoped [Conventional Commits](https://www.conventionalcommits.org/) such as `fix(cli): handle an unavailable app`.
  Release automation uses the type for SemVer and CHANGELOG entries. Keep versions aligned in
  `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` via `npm run version:check`.

Follow the [checks for each phase](CONTRIBUTING.md#git-commits-and-prs).

1. Run focused tests while implementing. Keep commits coherent. Let the pre-commit hook check
   staged files. Creating a commit alone does not require the full suite.
2. After behaviour validation and before push or merge, request [independent review](.agents/skills/plvs-independent-review/SKILL.md)
   if a regression risks data loss or corruption, cross-component or version incompatibility,
   or a broken core workflow on any supported platform, hardware or app state.
   Run `npm run review:change` on the outgoing range and address findings.
3. Before each push or merge, run `npm run check:changes` once after the final intended commit.
   It covers all pending commits and staged, unstaged and untracked files. Reuse a passing result
   for the same push. Any change to HEAD, the index or the worktree invalidates it.
   Stable desktop releases always run the full gate.
4. Validate pushes to main from a clean checkout. If other work is present, validate the intended
   commits separately. Never bypass the pre-push hook. Verify CI on the exact push, including
   skips and the test trend summary.

## Boundaries

- Never hand-edit `src/generated/` or `docs/agent-control/generated/`. Prebuild runs `npm run theme:generate`.
- All audio engine traffic goes through `src/ipc/`. Components must never call the engine directly.
  Window, tray, always-on-top and autostart hooks call `@tauri-apps/api` directly by design.
- Never allocate, lock or make system calls on the audio callback thread. Read
  [realtime-safe](docs/architecture.md#9-key-terms) before changing audio or DSP code.

## Known pitfalls

Read the relevant [pitfall](docs/pitfalls.md) before touching these areas, including tests and capture.
Add a rule only for a costly failure that code cannot reveal and automation cannot reliably prevent.
Keep incident history in the guide.

- **Modules.** Logic-only code imports `workspace/moduleCatalog.js`, never `workspace/registry.jsx`.
- **Windows and Dock.** Use frontend `webviewScale` for CSS lengths entering Rust. Persist physical
  pixels and apply chrome before geometry. Dock-disabled presets leave the strip layout unchanged.
- **Scene editors.** Register every draft/preview/save/cancel editor with `useBlockingEditor`.
  Block scene operations in the business function whenever open, even if clean. Never discard
  drafts to proceed. Test both refusal and absence of mutation before refusal.
- **Analysis history.** Request key changes create history slabs. Commit key-changing sliders
  on release. History Length controls recorded rows. `deriveRetainedAnalysisKeys` selects warm
  buffers and Spectrum page demand. Use exactly representable Float32 values in equality fixtures.
- **Rendering.** Use [CSS pixels](docs/architecture.md#screen-space-sizes-css-px-vs-device-px).
  Compare before/after Agent Control screenshot pixels for every panel rendering change.
- **Persistence.** Identify the owning Workspace or shared Library and choose the domain in
  `src/persistence/index.js`. External writers must notify the owning React state. Keep boot
  hydration in Rust. Restart the app and verify the restored state.
