---
name: plvs-independent-review
description: Run PLVS's independent change review for a specific commit range. Use when asked for a second reviewer or when preparing a push or merge that meets the independent review rule in AGENTS.md.
---

# PLVS Independent Review

1. Read the repository's `AGENTS.md` for the review trigger and push checks. Confirm the review
   range and use the candidate commit as `--head`. For a push or merge, include the complete outgoing
   range. If the request is review-only and the intended changes are uncommitted, ask for a commit
   range or explain that the command reviews committed changes.
2. State the expected user-visible behavior. Use the relevant PLVS acceptance evidence after
   behavior validation, with the tested commit or environment and material gaps clear. Include
   unchanged callers with `--include`, dependency excerpts with `--context`, and evidence files with
   `--evidence` when they help the reviewer judge the change.
3. Run `npm run review:change -- --base <base> --head <head> --intent "<expected behavior>"` from the
   repository. It defaults to Codex and accepts `--reviewer claude` or an external adapter. Honor the
   user's reviewer choice. See the [runner guide](../../../scripts/review/README.md) for options and
   the manual handoff.
4. Read `result.json` at the path printed by the runner. Verify consequential findings against the
   code and report coverage gaps. If the run fails, use `adapter.log` to diagnose it and report the
   review as unavailable if the failure persists. If implementation is authorized, address verified
   findings, rerun affected acceptance, and review the new commit when the fix changes the reviewed
   behavior. A review-only request calls for findings. Commit, push, and merge follow the user's
   authorization and the repository's Git workflow.
