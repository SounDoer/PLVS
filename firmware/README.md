# PLVS Firmware

Hardware Display uses a firmware release separate from the desktop update.
The two LCD V2 models share a version and release notes. Each needs its own image.

| Device                 | Model ID                         |
| ---------------------- | -------------------------------- |
| Guition ESP32-P4 7"    | `guition-jc1060p470c-i-w-y-lcd2` |
| Guition ESP32-P4 10.1" | `guition-jc8012p4a1c-i-w-y-lcd2` |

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

## Local validation

For a development-only test, serve the signed catalog at a local HTTP address on
`127.0.0.1`, with its assets under `releases/firmware-v<VERSION>/` alongside it. Use a
temporary signing key, `PLVS_DEV_FIRMWARE_CATALOG` for the catalog URL, and
`PLVS_DEV_FIRMWARE_PUBLIC_KEY` for that key's Tauri public-key text. The override is compiled
only into the dev identity. Production uses the public catalog and dedicated firmware public key.
