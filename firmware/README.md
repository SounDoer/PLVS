# PLVS Firmware

Hardware Display uses a firmware release separate from the desktop update.
The two LCD V2 models share a version and release notes. Each needs its own image.

| Device                 | Model ID                         |
| ---------------------- | -------------------------------- |
| Guition ESP32-P4 7"    | `guition-jc1060p470c-i-w-y-lcd2` |
| Guition ESP32-P4 10.1" | `guition-jc8012p4a1c-i-w-y-lcd2` |

## License

The PLVS Firmware binaries attached to `firmware-v<VERSION>` releases are free to download and
use, including commercially, on the supported displays listed above. You may keep copies for
installation and recovery. Modifying or redistributing them requires permission from the PLVS
maintainer. The firmware source is not published, and the repository's MIT License does not cover
these binaries. They are provided "as is", without warranty of any kind.

Third-party components keep their own licenses, listed per model in [notices](notices/). Nothing
here limits the rights those licenses grant.

## Release contract

Use the tag `firmware-v<VERSION>` and title `PLVS Firmware v<VERSION>` in
`SounDoer/PLVS`. Anchor the tag to a reviewed public commit. Keep the draft
and publication explicitly non-latest (`--latest=false`). This is a stable
release. Verify the desktop Latest tag before and after publication.

Each release contains exactly six files.

- For each model, `PLVS-<MODEL_ID>-<VERSION>.plvsfw` contains the signed
  application for the desktop update path.
- For each model, `PLVS-<MODEL_ID>-<VERSION>-initial.bin` contains the bootloader,
  partition table, OTA initialization and the same application. Use it only for
  initial provisioning or documented recovery. An initial image can erase data.
- `SHA256SUMS.txt` covers the four binaries. `SHA256SUMS.txt.sig` signs that
  exact checksum file.

Sign with a dedicated firmware key. Never use the desktop updater key for firmware.
After downloading and verifying the published files and confirming the desktop
Latest tag, promote the signed catalog separately at `firmware/catalog.json` on
`main`. Its signed entries bind both model IDs, the shared version, minimum PLVS
versions, package names, hashes and notes. Keep `latest.json` on the desktop release.

Use Stable Normal for publication. The build marker in the image and Hello
key 34 distinguish Stable from Dev at the same firmware version. The Stable
verifier rejects Dev images and accepts previously published unmarked images
subject to the same signature, version, model and image checks. Performance
images are excluded from update packages.

## Local validation

For a development-only test, serve the signed catalog at a local HTTP address on
`127.0.0.1`, with its assets under `releases/firmware-v<VERSION>/` alongside it. Use a
temporary signing key, `PLVS_DEV_FIRMWARE_CATALOG` for the catalog URL, and
`PLVS_DEV_FIRMWARE_PUBLIC_KEY` for that key's Tauri public-key text. The override is compiled
only into the dev identity. Production uses the public catalog and dedicated firmware public key.

## Authorized publication

Commit the exact per-model notice bytes at `firmware/notices/<VERSION>/<MODEL_ID>.txt`
before approving the desktop revision for signing. They must match the notices
embedded in both images and remain available for earlier releases.

Ship desktop Stable with the approved, independent `firmware/firmware.pub` first.
The desktop test pins the SHA-256 of the recovery-tested public file. A key
rotation requires a separate review of the expected fingerprint and desktop
trust before signing with the new key. Match the exact file bytes in the
private signer and the public repository. Protect `main` and enable immutable
releases. Use `$plvs-firmware-release` in the private checkout as the single
entry point. The owner approves the exact change set, version, notes, minimum
desktop versions and rollout after acceptance together. Stop and report any
failure. Changing an approved input requires renewed approval.

### Publication access

Create the PLVS environment `firmware-publication` only with explicit permission.
Restrict it to protected branches. Limit protected branches and workflow writers
to trusted maintainers. This workflow requires protected `main`, a successful
push CI run on the exact revision and a fresh dispatch by the repository owner.
The environment needs no second reviewer prompt.

- Install a separate GitHub App only on the private Hardware repository with
  Actions read access. Keep its client ID in the PLVS environment variable
  `PLVS_FIRMWARE_READER_ID` and private key in the environment secret
  `PLVS_FIRMWARE_READER_KEY`. This permission covers other private workflow
  artifacts and logs too. Guard the environment and workflow edits accordingly.
  Keep signing keys, acceptance receipts, private logs and source out of PLVS.
- Pin the initial approved sources in the environment variable
  `PLVS_FIRMWARE_SCOPE_SHA256`. Hash the exact ASCII text
  `PLVS Firmware v1\n<HARDWARE_SHA>\n<PLVS_SHA>\n` with SHA-256, using
  lowercase full commit IDs, actual LF separators and a final LF. The
  Hardware revision contains the approved release record. Pin this value
  independently before building. Never derive it from an incoming artifact.

### Read-only access check

Use `firmware-reader-check.yml` after setup or credential rotation. Choose an
independently verified private rehearsal bundle and a current PLVS main commit
with passing push CI. In the publication environment, temporarily set the
secret `PLVS_FIRMWARE_READER_CHECK` to
`<PLVS_SHA>:<RUN_ID>:<ARCHIVE_SHA256>:<EXPIRES>`. Use the private build run
ID and the ZIP digest, lowercase full hashes and Unix expiry seconds up to
one hour ahead. Keep the selection out of public inputs, commits and logs.

Dispatch once as the owner on protected main with no inputs. Inspect the
result, then remove the temporary secret even on failure. The first job
checks that it has no reader secrets. The environment job checks the
selection before requesting the same read-only installation token used for
delivery. The check verifies the successful first owner build on private
main before and after reading the selected archive into memory. It verifies
the digest and rechecks that the artifact is still current. It cannot write a release or supply acceptance evidence.
Keep the production scope variable separate and unchanged.

### Checks on release data

A change limited to the signed catalog or versioned notices for the two models
runs the repository contracts and license checks without building desktop apps
or installers. Both `npm run check:changes` and the Linux contracts job run
`npm run check:firmware` to test the standalone verifier and authenticate the
checked-out Stable catalog with the production firmware public key. The public
notice checks cover model identity and completeness. Local and CI comparisons
also reject removal of earlier notice files, even when a whole version directory
disappears. The private build still
checks the exact notice bytes against both image formats.

The public key is a desktop build input. Changes to it or unknown firmware files
still select full CI. Mixed pushes keep all checks required by the other files.
This selection does not change the three-platform verification of signed
firmware, the exact push CI requirement, or the live download checks below.

### Automatic publication after acceptance

Hardware produces a private Actions artifact after checking the approved
sources, both verified production packages and any physical tests selected
in the original decision. A missing or failed selected test stops publication.
Keep physical results private. The public compatibility table lists both model
IDs and their verified minimum PLVS versions.
The authorized agent starts [the PLVS workflow](../.github/workflows/firmware-release.yml)
on the approved main revision with the original public `desktop_commit`
and `approval_sha256`, the digest of the exact private delivery descriptor. Keep private run
identifiers and test data out of the public dispatch.

The temporary App token reads only from Hardware. The downloader selects
the newest matching artifact and checks for a successful owner run on the
approved private revision. Before requesting an archive it checks the two
commits against the independent scope pin. It verifies the pair again after
download. Expired or failed attempts cannot fall back to an older artifact.
It validates the archive and accepts six assets and one delivery
descriptor. The descriptor binds approved metadata, the private decision
digest, release notes and signed catalog. It is never a seventh release file.
The PLVS workflow checks the source pin and bytes independently, uses its
own repository token to stage a draft and verifies the draft again before
publication. The release author must be `github-actions[bot]`.

The job checks desktop Latest, prior catalog and draft. It uses the desktop verifier for
the catalog, both packages, inner applications, initial images and signed
checksums. It publishes once with `make_latest: "false"`, checks immutability
and the tag, downloads all six final URLs anonymously, repeats verification and
rechecks desktop Latest and its updater manifest. The resulting `catalog-rollout`
Actions artifact is public verification evidence separate from the release.
The job never writes to `main`.

## Catalog rollout and recovery

After verified publication, the release skill completes these steps under
the original approval on a clean, current PLVS `main` with the
GitHub CLI authenticated to github.com. Record the public workflow run ID.
Use the same ID in both commands.

1. Build the verifier and prepare the exact signed bytes locally.

   ```sh
   cargo build --locked --manifest-path src-tauri/Cargo.toml -p plvs-firmware-verifier --release
   node scripts/firmware-release.mjs stage-catalog <PUBLIC_RUN_ID>
   ```

   The command verifies the successful owner-triggered run, downloads its receipt,
   rechecks the published release, Latest and signed baseline, and writes only
   `firmware/catalog.json`. It leaves the file unstaged. An identical catalog
   already on main needs no further write.

2. Inspect the diff. Make a dedicated catalog commit and follow
   [the PLVS push checks](../AGENTS.md#git-workflow) including independent
   review, `npm run check:changes`, a normal fast-forward push and exact main CI.
   Serialize rollouts. A competing push requires another baseline check. Never
   force-push, merge catalog text manually or reformat signed bytes. If the base
   digest changed, rebuild the board map against the verified base, sign again
   privately and obtain approval for the revised rollout.
3. After successful CI on the catalog commit, update your clean main and run
   `node scripts/firmware-release.mjs verify-catalog <PUBLIC_RUN_ID>`. It also
   verifies the parent baseline, the exact pushed commit's CI and the fixed
   [raw catalog URL](https://raw.githubusercontent.com/SounDoer/PLVS/main/firmware/catalog.json).
   Retry this read-only check after propagation. Archive its output, the run
   link, tag, approved digests and catalog commit with the acceptance record.

After reporting an interrupted upload or verification failure, resume with
the same approved revisions, delivery digest and immutable files. A fresh
dispatch verifies published assets without replacing them or publishing again.
If main has advanced, use the original inputs. Only an already published,
immutable release can be verified from a later main revision. No draft can
be created, modified or published through this recovery path.
Resolve any mismatch first. A changed immutable binary needs a new release.
If only catalog rollout failed, reuse the successful public run's receipt.
For a withdrawal, put a warning on the affected release, obtain approval for
the signed rollback or removal and use the same main review and CI process.
When there is no predecessor, publish a signed empty board map. Keep immutable
assets intact. Offline clients learn of withdrawal on their next signed refresh.

## Offline rehearsal

Run `python3 -B scripts/firmware-download.test.py` and
`npx vitest run scripts/firmware-publication.test.js scripts/firmware-draft.test.js` for the simulated
approval, integrity, concurrency and retry failures. To exercise real signatures
against the in-memory GitHub simulation, use a private rehearsal bundle and a
freshly built verifier.

```sh
node scripts/firmware-rehearsal.mjs <REHEARSAL_DIRECTORY> <VERIFIER_EXECUTABLE>
```

Pass a private rehearsal delivery directory as the third argument to exercise
the source pin, draft creation, interrupted upload, verified publication and
anonymous download recovery with the actual delivery bytes. For a later release,
supply the exact prior signed catalog file as the fourth argument. The earlier
dispatch JSON remains supported for old rehearsal records. The simulation
stages the catalog in memory and verifies simulated CI and raw delivery.
It requires no GitHub credentials. Real App authorization, production signing
and physical acceptance require separate evidence.
