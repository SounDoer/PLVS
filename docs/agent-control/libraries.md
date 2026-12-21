# Library Transfer

Library Transfer shares the three libraries a PLVS installation accumulates — Presets, Themes, and
Loudness Profiles — as pack files, using the same pack format, merge rules, and persistence paths as
the GUI's per-library Export and Import rows. It owns sharing only. Creating, editing, renaming, and
deleting entries belong to their own command families. Profile authoring and selection are defined
by [Loudness Profile Control](loudness-profiles.md); Appearance, Theme discovery, and Theme
authoring are defined by [Theme Control](themes.md).

## Commands

Command syntax and arguments are in [`generated/commands.md`](generated/commands.md).

- `list` returns compact discovery summaries. The richer `theme list` belongs to Theme Control and
  includes built-ins plus Appearance; transfer export remains custom-only.
- `export` produces a pack document for the whole library or a chosen subset.
- `import` merges a pack document into the library.

`preset list` is Preset Control's, not this family's: it returns summaries plus `activeId` and
`dirty`, and is documented in [`presets.md`](presets.md). `theme list` and `theme describe` belong to
Theme Control. `loudness-profile describe` belongs to Loudness Profile Control rather than transfer.

## Vocabulary

Each library names itself differently on every surface it appears on. None of these can be derived
from another, and the last column contains a trap.

| Library          | CLI word           | Wire method         | `list` / `state` key | Pack `kind`     | File extension  | `plan` field |
| ---------------- | ------------------ | ------------------- | -------------------- | --------------- | --------------- | ------------ |
| Presets          | `preset`           | `preset.*`          | `presets`            | `preset-pack`   | `.plvspreset`   | `items`      |
| Themes           | `theme`            | `theme.*`           | `themes`             | `theme-pack`    | `.plvstheme`    | `items`      |
| Loudness Profile | `loudness-profile` | `loudnessProfile.*` | `profiles`           | `loudness-pack` | `.plvsloudness` | `items`      |

Every library's own entries appear in `plan.items`. `plan.loudnessProfiles` is **not** the Loudness
Profile library's plan: it is the plan for the profiles a Preset pack bundles, so it is always an
empty array for a `loudnessProfile.import` and is only ever populated by `preset.import`. The field
whose name suggests otherwise is the one that will be read wrongly.

## Listing

`theme.list` is Theme Control's compact discovery query. It reports Appearance and lists built-ins
first, followed by custom Themes in persisted order. Built-ins are not transferable library entries:
`theme export --ids` rejects them with `themeNotExportable`, and `--all` exports custom Themes only.
See [Theme Control](themes.md#inspection-and-discovery) for the result shape.

`loudnessProfile.list` additionally reports `activeId`, the current selection. It is null for Off
and also null when the selection points at a profile the library no longer holds. This family
reports it and never writes it.

```json
{ "revision": 13, "profiles": [{ "id": "p-1", "name": "EBU R128" }], "activeId": "p-1" }
```

`activeId` participates in the revision, as does each normalized Profile's complete content and
library order. A GUI selection, rename, reference change, rule edit, create, delete, or reorder
therefore advances the global revision even though append-only transfer import never changes the
selection. This stronger identity prevents a later Profile Control mutation from accepting a
revision that predates an edit to the rules it would replace.

## Export

Export is a read. It takes no `--expected-revision`, accepts no `--dry-run`, does not increment the
revision, and writes no persistence.

```json
{
  "revision": 13,
  "pack": {
    "app": "PLVS",
    "kind": "theme-pack",
    "version": 2,
    "items": [
      {
        "id": "custom-studio",
        "kind": "plvs-theme",
        "formatVersion": 1,
        "semanticsVersion": 6,
        "appearanceMode": "auto",
        "name": "Studio",
        "colorScheme": "dark",
        "core": {},
        "palettes": {},
        "overrides": {}
      }
    ],
    "dependencies": []
  }
}
```

The abbreviated `core` and `palettes` objects above show the envelope only; real exports contain
every required literal color and intensity stop. All three libraries use the shared Pack V2
envelope: only `app`, `kind`, `version`, an optional `createdWith: { "appVersion" }`, a non-empty
`items` list, and a `dependencies` list; there is no `exportedAt`. Dependencies are empty for Theme
and Loudness Profile packs. Each item is a portable `plvs-theme`, `plvs-loudness-profile`, or
`plvs-preset` document plus its `id`, which is merge metadata and not part of content identity.
Theme items carry no palette `presetId`; Loudness Profile items require every rule threshold and
cannot be semantically empty. Preset items carry public layout, control, axis, presentation, and
Dock meaning under artefact-local panel keys; a panel's `controls` object lists only the controls
that differ from their defaults, and import restores the rest. A Preset pack may carry one `loudness-profile`
dependency group containing the Profiles its Preset items reference. Exporting an empty or invalid
library fails with `themeNotExportable`, `loudnessProfileNotExportable`, or
`presetNotExportable`, because Pack V2 cannot be empty or lossy. Pack V1 remains accepted on import;
all new library exports use V2.

All Pack imports are bounded before mutation. Encoded files may be at most 2 MiB and nesting depth
is limited to 32. Pack V2 permits at most 256 primary Items; limit failures return path-addressed
`invalidPack` details rather than truncating the Pack.
Exports enforce the same Pack limits. If a selection is too large, export fewer Items per file.

PLVS 0.17 and earlier returned Theme Pack V1 from `theme export`: `version: 1`, an `exportedAt`
timestamp, stored Theme documents with `version: 2` and palette `presetId` fields, and an empty
library exported as `items: []`. A caller that reads those fields must switch to the V2 shape above
and handle `themeNotExportable` for an empty library. Item `id` and `name` keep their positions.

PLVS 0.17 and earlier also returned Loudness Profile Pack V1 from `loudness-profile export`. V1
placed the stored `{ id, name, referenceLufs, rules }` record directly in `items`, carried
`exportedAt`, permitted an empty `items` array, and could silently omit content rejected by the
persistence normalizer. V2 adds the portable Item `kind`, `formatVersion` and `semanticsVersion`,
removes `exportedAt`, requires `dependencies: []`, and fails instead of dropping incomplete rules or
empty Profiles.

PLVS 0.17 and earlier also returned Preset Pack V1 from `preset export`. V1 placed persisted Preset
snapshots directly in `items`, used a special top-level `loudnessProfiles` list, and included
machine-local panel IDs and host state. V2 uses portable Preset items, replaces the special field
with the dependency group, and excludes host-only and transient state.

Preset export now writes item `formatVersion: 2` inside Pack V2. Readers accept item formats 1
and 2. All four meters use `maxHold` with `off`, `decay` or `hold` in format 2.
Older clients need an upgrade to read new exports, including re-exports of older items.

`--all` and `--ids` are mutually exclusive on the CLI and exactly one is required. On the wire the
whole-library form is the **absence** of `ids`, not `ids: null`: the parameter validator accepts
only a non-empty array of non-empty strings, so `"ids": null` and `"ids": []` both fail with
`invalidParams`. CLI callers never meet this; anyone writing JSON-RPC by hand meets it first.

`--ids` is deliberately lenient about the shell's habits, and silently so. Segments are trimmed,
empty segments are dropped, and a duplicated id exports one copy. A value that trims to nothing at
all is an error. An id containing a comma cannot be expressed by this flag.

An id in `--ids` that is not in the library fails with `presetNotFound`, `themeNotFound`, or
`loudnessProfileNotFound`, whose details list every missing id at once. A built-in Theme instead
fails with `themeNotExportable`. Neither case exports the subset that matched. The GUI cannot
produce these targets because it exports from custom-entry checkboxes, so the CLI makes them
explicit rather than repairing the request.

A preset pack additionally bundles the Loudness Profiles its exported Presets refer to, exactly as
the GUI does; the rule lives in `src/transfer/collectPackItems.js` and is shared by both callers.

### `--out`

`--out <file>` **moves** the pack out of the envelope: Rust writes the pretty-printed document plus
a trailing newline to that path, then removes `result.pack` and inserts `result.out`. The two never
appear together, so a script can tell which it got without inspecting sizes. This is not the tee
behaviour of `doctor --out`; see [`../user/cli.md`](../user/cli.md#output-files).

The frontend performs no file IO for these commands. The path is resolved by the CLI, relative to
the caller's working directory, not the app's.

A write failure is reported three ways at once, and the combination is unusual:

- one line on stderr, `Unable to write the pack to <path>: <reason>`;
- process exit code 1;
- a success envelope on stdout, `ok: true`, whose `result` still carries `pack`.

The swap happens only after the bytes reach disk, so a caller that hits a full disk or an unwritable
directory can still recover the export from stdout instead of re-running the command. Note that this
is exit ≠ 0 with `ok: true`, which the rest of the `app` family does not do; `doctor` sets the
precedent but nothing carries `doctor`'s rules over to `app` on its own.

## Import

Import is merge-only and append-only, inherited from the GUI rather than restated here: nothing
local is overwritten, nothing is deleted, and no selection moves — `active`, `activeId`, `dirty`,
and the active theme are left exactly as they were. The rules live in
`src/transfer/mergeIntoLibrary.js` and `src/transfer/libraryAdapters.js`.

The input is a whole pack document, read from a file or `-` (stdin), the same way `workspace apply`
and `preset reorder` take documents. `--expected-revision` is required and `--dry-run` is supported.

```json
{
  "dryRun": false,
  "revision": 14,
  "changed": true,
  "warnings": [],
  "plan": {
    "items": [
      { "sourceId": "t-1", "finalId": "t-1", "name": "Studio", "disposition": "added" },
      { "sourceId": "t-2", "finalId": "t-9", "name": "Night (2)", "disposition": "duplicated" },
      { "sourceId": "t-3", "finalId": "t-3", "name": "Warm", "disposition": "skipped" }
    ],
    "loudnessProfiles": []
  },
  "state": { "themes": [{ "id": "t-1", "name": "Studio" }] }
}
```

- `disposition` is `added`, `skipped` (same id, identical content), or `duplicated` (same id,
  different content — a fresh id is minted and the name gains a ` (2)` suffix). A standalone
  `plvs-theme` document passed to `theme import` has no id: it is `skipped` when identical content,
  name included, exists under any id (`finalId` names that Theme), and otherwise `added` under a
  freshly minted id; it is never `duplicated`.
- `plan.loudnessProfiles` describes the profiles a Preset pack bundled. See [Vocabulary](#vocabulary).
- `state` reports the resulting library in the same shape that family's `list` returns, so a caller
  does not have to follow a successful import with a `list`. It reports the requested family only:
  a `preset.import` that also added bundled Loudness Profiles reports `presets` and not `profiles`.
- `warnings` describes retained adaptations: ID collisions imported under a fresh ID, incoming name
  collisions renamed with a numeric suffix, and a legacy Preset reference downgraded to Profile
  Off because its Pack did not carry that dependency. Every warning has `severity: "warning"`, a
  stable `code`, JSON `path`, human `message`, and structured `details`.

A dry run is the real code path minus the append, not a parallel simulation: the whole import
decision is computed by a pure function before anything is written. It returns the identical `plan`
and writes nothing.

### Import warnings

`idCollisionCopied` reports a same-ID/different-content collision and includes the source and final
IDs and names. `nameCollisionRenamed` reports a new Item whose name gained a numeric suffix.
`missingDependencyAdapted` applies only to tolerant Preset Pack V1 import: the Preset is retained,
but a Profile reference absent from the legacy Pack becomes Off. Strict Pack V2 rejects a missing
dependency instead of warning and adapting it.

### Revision and no-ops

An import that adds at least one entry increments the global revision once, no matter how many
entries it added. It is bumped from the library's own state signature, so a GUI import moves it
identically.

The Theme signature is stronger than the transfer list: it includes Appearance mode and fixed
selection, custom Theme order, and every complete normalized current Theme document. Built-in documents
and the system-resolved light/dark Theme are excluded. A GUI or Theme Control selection or authoring
change therefore invalidates a stale revision even though append-only import still preserves the
selection, and a command touching both Settings and Themes advances the one global revision only
once.

An import whose every item is `skipped` is a successful no-op: `changed: false`, no revision
increment, no persistence write. Pack V2 import is strict: if any Item or dependency is unreadable,
incompatible, incomplete, duplicated by `id` within its list, or unresolved, or if the envelope has
unknown fields or no primary items, the complete import fails with `invalidPack` and nothing is
added. Pack V1 imports retain the former tolerant normalization behavior.

A dry run and a no-op both return the revision from _before_ the request, and neither flushes
persistence, because both return before any write exists to persist. The returned revision is never
evidence that state was written.

Import never marks the active Preset dirty. The dirty flag tracks the working scene, and a library
merge changes no scene state.

`app.inspect` is unchanged by this family. It keeps reporting the compact `{ activeId, dirty }`
Preset relationship and gains no Theme or Loudness Profile library; callers use the `list` commands.

## Active editors do not block import

Library import is allowed while the Theme Editor or the Loudness Profile Editor is open. It is not a
scene operation and does not consult the shared blocking-editor guard.

This is the exception to a rule that holds everywhere else in Agent Control, so it is stated rather
than left to be discovered. The guard exists because scene operations destroy an open draft; an
append-only merge that moves no selection and dirties no Preset cannot. The GUI agrees: the Settings
panel's Import buttons are disabled while a transfer is in flight, never on editor state, so
refusing here would make the CLI stricter than the button it mirrors for no protective gain.

## Errors

This family reuses the existing envelope and codes and adds these semantic reasons:

- `presetNotFound`, `themeNotFound`, `loudnessProfileNotFound` — an id in `--ids` is not in that
  library. `details.missingIds` lists all of them. Exit code 3.
- `themeNotExportable` — a Theme export explicitly named a built-in Theme, or the export would be an
  empty or invalid Theme pack (`details.issues` then lists the problems). Exit code 3.
- `loudnessProfileNotExportable` — the export would be an empty or invalid Loudness Profile Pack V2,
  including an incomplete rule or semantically empty Profile. `details.issues` lists the problems.
  Exit code 3.
- `presetNotExportable` — the export would be an empty or invalid Preset Pack V2, including an
  unresolved Loudness Profile dependency or unsupported portable content. `details.issues` lists
  the problems. Exit code 3.
- `invalidPack` — the document is not a valid pack for this family. The message is the one written
  for a person who received a shared file, and distinguishes "not a PLVS file", a whole
  configuration file, another library's file, a missing version, and a file made by a newer version
  of PLVS. Invalid Theme content additionally carries `details.issues`, with a code, JSON path, and
  message for every detected problem. Exit code 3.

`revisionConflict`, `persistenceFailed`, and `commandFailed` use the shared error envelope. Desktop
imports save all additions, including bundled Loudness Profiles, in one Library transaction before
publishing the result. If that transaction fails, `persistenceFailed` reports the cause and the
import adds no items. When the Library changed during preparation, inspect the current contents and
plan the import again.
