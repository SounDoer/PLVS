# FAQ & Known Limitations

What PLVS intentionally does not do, and why.

## Does PLVS process or change my audio?

No. PLVS is read-only monitoring — it never adds effects, EQ, or rerouting, and it never changes what
you hear.

## Why can't PLVS hear my ASIO interface?

ASIO, like WASAPI exclusive mode, bypasses the Windows audio mixer, so loopback capture cannot
intercept it. Switch your DAW to WASAPI shared mode, select your interface's loopback input under
**Inputs** if it has one, or route through a virtual audio device. See
[DAW playback on Windows](signal-source.md#daw-playback-on-windows).

## Can PLVS measure Dolby Atmos or spatial audio?

When the computer renders it, yes: PLVS measures the resulting PCM mix, such as the stereo output
of a headphone mode or the channels of a multichannel speaker configuration. When a player sends
the encoded Dolby Atmos or DTS stream unchanged to a receiver, there is no PCM on the computer to
measure. See [Signal Source](signal-source.md#encoded-and-spatial-audio).

## Can I export the metered data, like CSV?

[File Mode](file-mode.md#statistics-csv) exports whole-file statistics for selected results as CSV.
It also exports individual analysis reports. CSV export does not include Live measurements
or time series. [Agent Control](agent-control.md) can read current Live measurements.

## Are the dialogue readouts certified?

No. They are a monitoring estimate; see
[Dialogue-Gated Loudness](dialogue-gated-loudness.md#limits).

## Is Dock available on macOS?

Yes. macOS supports an always-on-top strip at the top or bottom of the screen, including over
native full-screen Spaces with **Above Full Screen** enabled (the default). The toolbar and editors
stay in that Space. This overlay needs no Accessibility permission. Optional **Reserve Space** uses
Accessibility permission to move or shrink ordinary application windows away from the strip;
native full-screen applications are not resized. See [Dock](workspace.md#dock).

## Is there a Linux build?

Yes. PLVS ships a `.deb` package for Ubuntu 24.04 x86_64. Current stable packages can download a
signed update in PLVS and install it through Ubuntu's administrator authentication and APT; older
packages need one manual update from GitHub Releases to add that support. [Dock](workspace.md#dock)
works on supported X11 and XWayland window backends. See [Getting Started](getting-started.md#linux).

## Is PLVS available as a plugin (VST/AU/AAX)?

No. PLVS is a standalone desktop app only.

## Why does my OS warn me when I first open PLVS?

Windows builds aren't code-signed yet, so SmartScreen may show its standard first-run warning.
Official macOS builds are Developer ID signed and Apple-notarized; Gatekeeper should accept an
unaltered download. See [Getting Started](getting-started.md) for installation details.

## Does PLVS send my audio anywhere?

PLVS analyzes audio on your computer. It never uploads audio or measurements to PLVS servers.
The desktop app has no default telemetry.

- Turn on [Web Display](system-settings.md#web-display) to share read-only meters and visible
  history with browsers on a trusted network. The link and readings travel unencrypted.
- Turn on [Hardware Display](hardware-display.md) to send readings and labels directly to a
  connected USB screen. Neither display receives a playable audio stream.
- If you enable [Agent Control](agent-control.md#what-leaves-your-computer), a chat app can
  read measurements and screenshots and may send them to its provider. A Live screen recording
  can include audio in the local MP4.

Update checks follow your preferences. Feedback and crash reports require a Send action.
PLVS never attaches audio samples to them.

The [Privacy Policy](https://plvs.soundoer.com/privacy/) explains the data in each request, where it
is processed, how long it is kept and how to request deletion.
