# Independent Change Review

Use this maintainer workflow after testing the intended behavior and before pushing or merging.
Consider the effect of a regression on users when deciding whether to run independent review.

| Review when a regression could                                | Examples                                                                                                                                |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Lose or corrupt user data                                     | Change how scenes or settings are saved or restored, or how scene switches handle an open editor draft.                                 |
| Break compatibility across components or versions             | Change IPC commands or event payloads, migrate saved data, or change installer and updater behavior across releases.                    |
| Break a core workflow in a supported environment or app state | Change native tray or window behavior across displays and platforms, or audio capture when a device disconnects or changes sample rate. |

Copy-only and cosmetic changes usually go through the normal checks. The development agent owns
the acceptance evidence, requests an independent review, and verifies the findings.
Normal PLVS checks still apply. Review stays advisory and a failed adapter is reported as unavailable.

Run the command with the complete outgoing range and a concrete description of the expected
behavior. Use `--include` for unchanged repository files that explain a call chain. Use `--context`
for local dependency excerpts or other relevant material, and `--evidence` for acceptance reports,
screenshots, or logs that the chosen reviewer may access. Each option accepts one file and can be
repeated. Include which scenarios or platforms were tested in the supplied evidence or intent.

```sh
npm run review:change -- --base origin/main --head HEAD \
  --intent 'The menu stays under the clicked tray icon when its height changes.' \
  --evidence /path/to/acceptance/report.json
```

The command prints the path to a fresh directory below `artifacts/change-review/`. `--out-dir`
overrides its parent. The default adapter opens a fresh, read-only Codex CLI session. On macOS it
uses the bundled ChatGPT CLI when present. Set `PLVS_CODEX_BIN` to choose another executable.
Use `--reviewer claude` for Claude Code with the restricted CLI mode and read-only file tools.
Set `PLVS_CLAUDE_BIN` to override the `claude` executable. Each CLI needs working authentication.

## Request and result files

| File or directory                 | Contents                                                                                                                            |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `request.json`                    | Format version, base and candidate commit IDs, expected behavior, and relative paths for snapshot files, context, and evidence      |
| `change.diff`                     | Full patch between the two commits, including deleted files                                                                         |
| `source/`                         | Regular changed files and any explicit repository inclusions read from the candidate commit, plus its root `AGENTS.md` when present |
| `context/`, `evidence/`           | Copies of explicitly supplied files, when present                                                                                   |
| `review.md`, `result.schema.json` | Provider-independent reviewer instructions and output schema                                                                        |
| `result.json`, `adapter.log`      | Validated review output and adapter diagnostics                                                                                     |

`request.json` uses version `1`. `base` and `head` are full commit IDs, and `intent` is the expected
behavior. `changedFiles` lists Git paths in the patch, and `snapshotFiles` lists paths relative to
`source/`. `context` and `evidence` list paths relative to the request directory. The snapshot contains committed content
and has no repository history. If more source is needed, repeat the request with `--include`.
Each finding uses a path relative to `source/` and a 1-based candidate line number. A result must
identify the request's candidate SHA. An empty `findings` list can still have items in `unverified`.
Review the findings for correctness before acting on them and refresh the review if fixes change
the reviewed commit. A structured result records a reviewer's assessment rather than running the app.

## Use another reviewer

Pass an executable and its arguments after `--`. The runner starts it in a temporary copy of the
request directory outside the repository, sends `review.md` on standard input, and expects exactly
one JSON object on standard output.
The adapter uses standard error for diagnostics, exits nonzero if it cannot finish, and controls
its own provider login and read-only settings. The runner gives it five minutes and validates the
result before saving it. Use absolute paths for adapter files outside the request directory.

```sh
npm run review:change -- --base origin/main --intent 'Describe the expected behavior.' \
  -- node /path/to/reviewer-adapter.mjs
```

For a reviewer with a graphical or manual workflow, use `--prepare-only` to create the same
request directory. Give it the allowed materials, save the reply as JSON, and check it independently.

```sh
npm run review:change -- --validate /path/to/request-directory /path/to/result.json
```
