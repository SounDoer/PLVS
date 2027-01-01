# PLVS

**Real-time audio metering for listening closely. Free & open source.**

[![Latest Release](https://img.shields.io/github/v/release/SounDoer/PLVS?label=latest&style=flat-square)](https://github.com/SounDoer/PLVS/releases)
[![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/SounDoer/PLVS/ci.yml?label=ci&style=flat-square)](https://github.com/SounDoer/PLVS/actions/workflows/ci.yml)
[![Downloads](https://img.shields.io/github/downloads/SounDoer/PLVS/total?style=flat-square)](https://github.com/SounDoer/PLVS/releases)

<p align="center">
  <img src="https://raw.githubusercontent.com/SounDoer/PLVS-Website/main/website/assets/landing-hero.webp" alt="PLVS Default monitoring a 7.1.4 mix, with Level Meter above Spatial Scope" width="100%"/>
</p>

## What is PLVS?

PLVS (reads as _"plus"_) is a **read-only desktop companion** for **sound designers and mix
engineers** on Windows, macOS, and Linux. It shows your audio's level, shape, and movement
without changing what you hear. It can monitor system playback without a plug-in. On Windows,
ASIO and exclusive-mode playback bypass the system mixer. See
[DAW playback on Windows](docs/user/signal-source.md#daw-playback-on-windows) for capture options.

- **Level Meter, Loudness, Stats, Spectrum, Spectrogram, Vectorscope, Stereo Map, Waveform, and Spatial Scope** in
  one arrangeable workspace
- **System output, individual applications, physical inputs, and saved Live Mixes** with
  configurable channel mapping for metering. [Application capture](docs/user/signal-source.md#application)
  on Windows requires build 20348 or later.
- **Loudness** following ITU-R BS.1770 / EBU R128, with your own **Loudness Profiles** and optional
  **dialogue-gated** readouts
- **Multichannel** from mono through 9.1.6
- **Session history and snapshots**, plus **File Mode** for analysing local audio files
- **Dock mode**, compact views, and custom themes
- **[Remote Display](docs/user/system-settings.md#remote-display)** for monitoring and
  controlling Live from paired iPhones and iPads over USB or Wi-Fi on macOS and Windows.
- **[Web Display](docs/user/system-settings.md#web-display)** for up to four read-only
  browsers on a trusted local network. Sharing starts off and the connection is unencrypted.
- **[Hardware Display](docs/user/hardware-display.md)** for supported Guition USB screens
  running separately distributed PLVS Firmware
- **Multiple workbenches** for metering several Sources side by side, sharing one Library
- **[Sharesets Catalogue](https://plvs.soundoer.com/sharesets/)** with curated Themes, Presets, and Loudness Profiles
- **Agent Control** through `plvs-cli` or a desktop chat app that supports local MCP servers
- **Privacy** — audio analysis runs locally, with no default telemetry.
  [What you can share](docs/user/faq.md#does-plvs-send-my-audio-anywhere)

Read the **[User Guide](docs/user/README.md)**, also published at
[plvs.soundoer.com/docs](https://plvs.soundoer.com/docs/).

## Download

Get the latest version from [**GitHub Releases**](https://github.com/SounDoer/PLVS/releases) or the
[website](https://plvs.soundoer.com).

| Platform                  | Package                            | Notes                                    |
| ------------------------- | ---------------------------------- | ---------------------------------------- |
| **Windows 10/11 (x64)**   | `PLVS_<version>_x64-setup.exe`     | Installer                                |
| **Windows 10/11 (x64)**   | `PLVS-v<version>-x64-portable.zip` | Portable — keep extracted files together |
| **macOS (Apple Silicon)** | `PLVS-v<version>-aarch64.dmg`      | Requires macOS 14.2 or later             |
| **Ubuntu 24.04 (x86_64)** | `PLVS_<version>_amd64.deb`         | APT package with verified in-app updates |

Windows builds are not code-signed yet; choose **More info** → **Run anyway** if SmartScreen warns.
macOS builds are Developer ID signed and Apple-notarized for normal Gatekeeper verification. On
Linux, Dock requires an EWMH-capable X11 or XWayland window backend. Audio capture uses
PulseAudio or PipeWire's PulseAudio compatibility service. See
[Getting Started](docs/user/getting-started.md) for details.

## Documentation

- [**User Guide**](docs/user/README.md) — how to use PLVS
- [**CLI Reference**](docs/user/cli.md) — `plvs-cli` commands and JSON contract
- [**CHANGELOG**](CHANGELOG.md) — what changed in each version
- [**Developer documentation**](docs/README.md) — architecture, product boundaries, and decision
  records, for maintainers and agents

## Development

```bash
git clone https://github.com/SounDoer/PLVS.git
cd PLVS
npm install
npm run desktop:dev    # start the dev app
npm run check          # the full gate before sending a change
```

Setup requirements, build and release commands, and conventions are in
[CONTRIBUTING.md](CONTRIBUTING.md). Contributions are welcome.

## Acknowledgements

PLVS stands on the shoulders of excellent open-source work. In particular:

- **Voice activity detection** — dialogue-gated loudness can run on either of two selectable on-device VAD engines:
  - [**FireRedVAD**](https://github.com/FireRedTeam/FireRedVAD) _(default)_ — bundled via the [`firered-vad`](https://github.com/uqio/firered-vad) crate (Apache-2.0 model; MIT or Apache-2.0 integration).
  - [**Silero VAD v6.3**](https://github.com/snakers4/silero-vad/tree/v6.3) — bundled via the [`voice_activity_detector`](https://github.com/nkeenan38/voice_activity_detector) crate (MIT).
- [**CPAL**](https://github.com/RustAudio/cpal) — cross-platform audio capture (Apache-2.0).
- [**RustFFT**](https://github.com/ejmahler/RustFFT) & [**RealFFT**](https://github.com/HEnquist/realfft) — the FFT engine behind the spectrum and spectrogram (MIT / Apache-2.0).
- [**Rubato**](https://github.com/HEnquist/rubato) — sample-rate conversion (MIT).
- [**Tauri**](https://v2.tauri.app/) — the desktop application framework (MIT / Apache-2.0).
- [**shadcn/ui**](https://ui.shadcn.com/) — the starting point for several interface components (MIT).

Thanks to all the maintainers and contributors of these projects.

## License

PLVS is available under the [MIT License](LICENSE). Release packages also include
[third-party notices](THIRD-PARTY-NOTICES.md) and the referenced complete license texts.

PLVS Firmware for Hardware Display is a separate download outside the MIT License. It is free to
use on supported displays, and its source is not published. See the
[firmware license](firmware/README.md#license).
