# Third-Party Notices

PLVS itself is licensed under the MIT License. The complete PLVS license is distributed as
`licenses/PLVS-LICENSE.txt`. The complete standard license texts referenced below are distributed
in `licenses/license-texts/`.

This notice describes software and model artifacts included in PLVS release packages. Original
component copyright notices and license grants are preserved in `licenses/COMPONENT-NOTICES.txt`;
native runtime and model notices are in `licenses/NATIVE-NOTICES.txt`. Standard license templates
are supplementary and do not replace these component-specific materials.

This file describes the current source tree. For older installers, use the matching archive in
the [historical license supplements](https://github.com/SounDoer/PLVS/releases/tag/license-supplements-20261014).
Those supplements correct the earlier Apache-only description of TEN VAD and record unresolved
historical provenance limitations. TEN VAD was removed in PLVS v0.20.0, and the
releases that contained it have been withdrawn.

## Bundled fonts

PLVS embeds the following upright webfonts so interface typography is consistent across supported
platforms. The files are loaded only from the application bundle; PLVS does not request fonts from
a CDN or use a user's locally installed copy.

- **Inter 4.1** — `InterVariable-4.1.woff2`, weights 400–700. Copyright (c) 2016 The Inter Project
  Authors. Upstream release: <https://github.com/rsms/inter/releases/tag/v4.1>. SHA-256:
  `693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3`.
- **JetBrains Mono 2.304** — `JetBrainsMono-Regular-2.304.woff2` and
  `JetBrainsMono-SemiBold-2.304.woff2`. Copyright 2020 The JetBrains Mono Project Authors. Upstream
  release: <https://github.com/JetBrains/JetBrainsMono/releases/tag/v2.304>. SHA-256:
  `a9cb1cd82332b23a47e3a1239d25d13c86d16c4220695e34b243effa999f45f2` (Regular) and
  `918edad542a1da608fd2ba8daebaff9ac802309103fe760eed465b8b4e47faf1` (SemiBold).

Both families are distributed under the SIL Open Font License 1.1. Their complete upstream license
files are in `licenses/license-texts/Inter-OFL-1.1.txt` and
`licenses/license-texts/JetBrains-Mono-OFL-1.1.txt`.

## FFmpeg 7.1.5 sidecars

PLVS distributes `ffmpeg` and `ffprobe` from **FFmpeg 7.1.5** as separate
executables for File mode. The binaries are fetched from the PLVS
[`ffmpeg-sidecar-7.1.5-r2`](https://github.com/SounDoer/PLVS/releases/tag/ffmpeg-sidecar-7.1.5-r2)
release and are checksum-pinned by
[`scripts/fetch-ffmpeg-sidecar.mjs`](https://github.com/SounDoer/PLVS/blob/main/scripts/fetch-ffmpeg-sidecar.mjs).

- **License:** GNU Lesser General Public License, version 2.1 or later (LGPL-2.1-or-later). The build uses
  `--disable-gpl --disable-nonfree`; a complete copy is in
  `licenses/license-texts/LGPL-2.1-or-later.txt`.
- **Corresponding source and build scripts:**
  <https://github.com/SounDoer/PLVS/releases/download/ffmpeg-sidecar-7.1.5-r2/ffmpeg-7.1.5-plvs-source.zip>.
  This contains the unmodified FFmpeg 7.1.5 source archive, shared recipe, platform configuration,
  toolchain and dependency evidence, and exact distributed binary hashes.
- **Build parameters:** the shared trimmed configuration is recorded in
  [`docs/ffmpeg-sidecar-build.md`](https://github.com/SounDoer/PLVS/blob/main/docs/ffmpeg-sidecar-build.md).
  The three platform jobs and their checks are recorded in
  [`.github/workflows/build-ffmpeg-sidecars.yml`](https://github.com/SounDoer/PLVS/blob/main/.github/workflows/build-ffmpeg-sidecars.yml).
- **Independent and replaceable:** PLVS starts these programs as child processes and communicates
  through pipes; they are not linked into PLVS. On Windows and in the Portable ZIP they are
  `ffmpeg.exe` and `ffprobe.exe` beside `plvs.exe`. In a macOS bundle they are
  `PLVS.app/Contents/MacOS/ffmpeg` and `ffprobe`. Linux debs keep them under
  `/usr/lib/plvs/sidecars` (stable) or `/usr/lib/plvs-preview/sidecars` (Preview), never
  `/usr/bin`. Users may replace both files with compatible builds for the same platform.

Some supported compressed-media formats may be covered by patents in some jurisdictions. The LGPL
terms do not grant patent rights; PLVS makes no patent-license claim.

FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.

Windows sidecars also contain compiler/runtime support from MinGW-w64 and GCC. Their original
notices, including the GCC Runtime Library Exception, are in `licenses/NATIVE-NOTICES.txt`.

Rust standard-library notices are in `licenses/rust/COPYRIGHT-library.html` and its accompanying
license files. Windows installer notices for NSIS and nsis-tauri-utils are reproduced in
`licenses/NATIVE-NOTICES.txt`.

## Native inference runtime

The VAD integrations statically link **ONNX Runtime 1.24.2** through `ort-sys` 2.0.0-rc.12.
The interface crate's license does not cover the entire native runtime. Its MIT license and
matching upstream third-party notices are reproduced in `licenses/NATIVE-NOTICES.txt`, together
with the platform archive URLs and hashes. These are CPU builds supplied by pyke.io. The retained
upstream notices conservatively include optional components; listing one does not mean PLVS
enables that execution provider.

## Voice activity detection

PLVS embeds the following model weights in the application binary. A single engine is selected at
runtime.

- **Silero VAD v6.3** — model and `voice_activity_detector` **0.2.1** integration under MIT.
  Upstream model: <https://github.com/snakers4/silero-vad/tree/63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01>. Integration:
  <https://github.com/nkeenan38/voice_activity_detector>. The exact embedded model has SHA-256
  `f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31`.
- **FireRedVAD** — streaming model and CMVN data embedded by `firered-vad` **0.1.0**, under
  Apache-2.0. Copyright Xiaohongshu — Kaituo Xu, Wenpeng Li, Kai Huang, Kun Liu. Upstream:
  <https://github.com/FireRedTeam/FireRedVAD>. Rust integration:
  <https://github.com/uqio/firered-vad> (crate code MIT OR Apache-2.0). The embedded model SHA-256
  is `b3c97836130dc34fc32d56fab551e88cf9454511de2b3c250a5e6578dee74b93`; the embedded CMVN data
  SHA-256 is `c87f6f13edf0f0ec7535ddfc9cc3387d9268cb234b70182d566c5e2edf3ca473`.

The complete MIT and Apache-2.0 texts are in `licenses/license-texts/MIT.txt` and
`licenses/license-texts/Apache-2.0.txt`.

## Rust and JavaScript dependencies

The production dependency graphs are pinned by `src-tauri/Cargo.lock` and `package-lock.json`.
Most components are available under MIT and/or Apache-2.0. The current shipped graphs also contain
the following license families, so their complete texts are included rather than assuming that
MIT/Apache covers the entire product:

- **BSD-3-Clause** — including `alloc-no-stdlib`, `alloc-stdlib`, `atomic-write-file`, `subtle`,
  and the BSD portion of `brotli`.
- **ISC** — including the ISC portion of `ring`, plus `rustls-webpki`, `untrusted`,
  `@ungap/structured-clone`, and `lucide-react`.
- **0BSD** — `tslib` in the production JavaScript graph.
- **MPL-2.0** — `cssparser`, `cssparser-macros`, `dtoa-short`, `option-ext`, and `selectors` in the
  Tauri/WebView dependency graph.
- **Unicode-3.0** — Unicode/ICU data and support crates including `unicode-ident` and the ICU4X
  crates in the Rust graph.
- **Zlib** — `foldhash` and components that offer Zlib among their applicable license choices.
- **CDLA-Permissive-2.0** — the Mozilla root-certificate data distributed by
  `webpki-root-certs`.

Complete texts are provided in `licenses/license-texts/BSD-3-Clause.txt`, `ISC.txt`, `0BSD.txt`,
`MPL-2.0.txt`, `Unicode-3.0.txt`, `Zlib.txt`, and `CDLA-Permissive-2.0.txt`.

`licenses/DEPENDENCY-INVENTORY.txt` records the complete production package snapshot used for this
review, including component versions, declared licenses, and available upstream author/repository
metadata.

`licenses/COMPONENT-NOTICES.txt` preserves original license files and notices, including Lucide's
Feather-derived icon attribution and embedded third-party notices in Rust packages such as `ring`.
For MPL-2.0 components it provides the exact version's source-package download URL. Those sources
are available under MPL-2.0. The inventory is a conservative cross-platform superset; some packages
are used only during compilation or on targets PLVS does not distribute.

## Source adapted from shadcn/ui

Some interface components in `src/components/ui/`, the `cn` helper in `src/lib/utils.js` and the
base color values in `src/theme/shadcnSemanticPreset.js` are adapted from
[shadcn/ui](https://github.com/shadcn-ui/ui). This code is copied into PLVS and modified. It does
not appear in the dependency inventory. It is licensed under the MIT License:

> Copyright (c) 2023 shadcn
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software
> and associated documentation files (the "Software"), to deal in the Software without
> restriction, including without limitation the rights to use, copy, modify, merge, publish,
> distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
> Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
> BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
> DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Updating these notices

Dependency changes require review of the version-specific license materials before running
`npm run licenses:generate`. `npm run check` rejects unreviewed components, changed notices, stale
generated materials, and changes to registered native inputs. Release checks also download and
verify the published corresponding-source archives. See CONTRIBUTING.md for the review procedure.
