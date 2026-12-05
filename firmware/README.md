# Hardware Display firmware releases

PLVS-Hardware builds and verifies each board's firmware. Publish the signed firmware package in
`SounDoer/PLVS` under a `firmware-v<VERSION>` release tag. The tag identifies the public release
record. Record the PLVS-Hardware source commit and board acceptance in the release notes.

For each board, use the unmerged application image and the packaging tool in PLVS-Hardware.
The asset filename is `<model>-<version>.plvsfirmware`. Sign the package payload and the catalog
payload with the PLVS update signing key. The packaging tool accepts the signature produced by
`tauri signer sign`. Keep the current signed catalog when adding or replacing a board entry.

Create the firmware release as a draft with `--latest=false`, anchored to a verified commit
already in the public repository. Attach the signed packages and publish the draft with
`--latest=false` again. Use a firmware-specific title such as **PLVS Display Firmware 0.7.0**.
Verify that the public asset URL returns the expected SHA-256 digest and that
`gh release view --repo SounDoer/PLVS --json tagName` still returns the desktop release.

After verifying the public assets, update `firmware/catalog.json` on `main` with the signed
catalog produced by `package_firmware.py seal-catalog`. Its payload carries the board model,
version, minimum desktop PLVS version, package filename and SHA-256 digest, and release notes.
Each board points to the firmware tag for its own version, so another board can remain on an
earlier release. The signed catalog is read from a fixed path. The desktop updater's Release
`latest.json` remains on the desktop release.

For a development-only test, serve the signed catalog at a local HTTP address on
`127.0.0.1`, with its assets under `releases/firmware-v<VERSION>/` alongside it. Use a
temporary signing key, `PLVS_DEV_FIRMWARE_CATALOG` for the catalog URL, and
`PLVS_DEV_FIRMWARE_PUBLIC_KEY` for that key's Tauri public-key text. The override is compiled
only into the dev identity. Production uses the public catalog and trusted update signing key.
