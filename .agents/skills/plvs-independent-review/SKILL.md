---
name: plvs-independent-review
description: Run PLVS's independent change review for a specific commit range. Use when asked for a second reviewer or when preparing a push or merge that meets the independent review rule in AGENTS.md.
---

# PLVS Independent Review

A review converges when no blocker or should-fix finding remains in the latest round, not when a
reviewer returns an empty list. Each round starts a fresh reviewer that samples the change, so an
unbounded loop of full-range reviews keeps finding new corners instead of converging.

1. Read the repository's `AGENTS.md` for the review trigger and push checks. Confirm the review
   range and use the candidate commit as `--head`. For a push or merge, include the complete outgoing
   range. If the request is review-only and the intended changes are uncommitted, ask for a commit
   range or explain that the command reviews committed changes. Split a range that spans unrelated
   concerns into one review per concern by choosing narrower commit ranges; `--include` adds
   context and does not narrow the diff.
2. State the expected user-visible behavior as `--intent`. Keep it the same across rounds: it
   describes the behavior, not the fix history. Use the relevant PLVS acceptance evidence after
   behavior validation, with the tested commit or environment and material gaps clear. Include
   unchanged callers with `--include`, dependency excerpts with `--context`, and evidence files with
   `--evidence` when they help the reviewer judge the change.
3. Run `npm run review:change -- --base <base> --head <head> --intent "<expected behavior>"` from the
   repository. It defaults to Codex and accepts `--reviewer claude` or an external adapter. Honor the
   user's reviewer choice. See the [runner guide](../../../scripts/review/README.md) for options and
   the manual handoff. If the run fails, use `adapter.log` to diagnose it and report the review as
   unavailable if the failure persists.
4. Read `result.json` at the path printed by the runner and triage every finding against the code.
   Record one decision per finding in a decisions file outside the repository, such as the request
   directory: **fix**, **accept** (real but not worth changing now, with the reason), or **reject**
   (does not hold, with the reason). Fix blocker findings and verified should-fix findings whose
   origin is the change. Accept edge and pre-existing findings by default and list them for the
   user; fix one only when it is cheap and local. Report change-specific coverage gaps from
   `unverified`.
5. A review-only request ends here with the findings and proposed decisions. If implementation is
   authorized, commit the fixes and rerun affected acceptance. Review again only when a fix changes
   behavior beyond the finding it addresses or touches a review-trigger area. Then review only the
   fix: use the previously reviewed head as `--base`, the same `--intent`, and pass the decisions
   file with `--prior`.
6. Stop after one full-range round and at most two fix rounds. Stop early when two consecutive
   rounds report findings in the same function or state transition: the approach is likely
   fragile, so propose a different design instead of another patch. When you stop with findings
   open, report each with its proposed decision and let the user decide. Commit, push, and merge
   follow the user's authorization and the repository's Git workflow.
