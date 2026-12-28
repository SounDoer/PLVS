# Signal Source

Open **Sources** in the toolbar to choose any kind of input — you pick a signal, not an
underlying API. An **Input** or **Output** row selects the device. The footer and system tray
show the selected source as
`Output · name`, `Input · name`, or `Application · name`.
If you make another selection while PLVS is checking a source, the latest selection takes priority.
If the source switches but PLVS reports a save error, choose that source again to retry saving
without restarting the measurement.

In the main toolbar, hover over a truncated source status to read its full text.

## Automatic

Binds to your system's current default output and follows it when the default changes. A good
default for most sessions.
Outputs with the same name and format are tracked separately. If a device-list refresh fails,
PLVS keeps the last successful list and waits for a confirmed change before treating a source as disconnected.

## System playback

Monitor whatever your system is currently playing, with no virtual audio routing. On Windows this
uses WASAPI loopback; on macOS it uses the native system-audio tap available on macOS 14.2 and later.
On macOS, starting while the selected output is completely idle is supported; PLVS wakes the device
silently and releases that temporary wake-up as soon as capture begins.

A macOS **Multi-Output Device** is measured through the first device in its list, which carries
the same audio at its real level. Measuring the Multi-Output Device itself would read too low
when that first device has more than two channels. An **Aggregate Device** combines several
devices into one wider output; PLVS cannot measure it yet and asks you to select one of the
devices it combines.

On Linux, PLVS uses the output's monitor source through PulseAudio or PipeWire's PulseAudio
compatibility service (`pipewire-pulse`). **Automatic** follows the default output's monitor; if
that monitor is unavailable, capture reports an error instead of switching to a microphone.
Physical inputs use the same audio service. Direct ALSA capture is unavailable. See
[Getting Started](getting-started.md#linux) for the Linux package.

For a single system output or input, PLVS sends each complete audio buffer to the meters as
soon as it is ready. On Linux this normally happens about every 20 ms. The visible update rate
depends on the device and the workload. Loudness measurements keep the same timing on all
three platforms.

ASIO drivers bypass the Windows audio mixer, so loopback cannot hear them. See
[DAW playback on Windows](#daw-playback-on-windows) for ways to measure a DAW.

System output monitoring follows the system's speaker configuration: Stereo shows and measures two
channels, while 5.1 shows and measures six, even if the interface exposes additional device tracks.
All panels and measured-source recordings use that same signal. Changing the system speaker
configuration starts a fresh measurement. See [Multichannel](multichannel.md).

On Windows, a complete L/R stereo mix supplied by the audio engine can be monitored even when
the output retains a surround configuration that includes L/R, such as during spatial sound
changes. PLVS measures the supplied mix rather than reconstructing separate surround channels.
If a Spatial Sound change invalidates the live system playback stream, PLVS attempts to reopen
the output and starts a fresh measurement when capture resumes. If Windows invalidates the
replacement stream during another change, PLVS waits briefly before retrying, then shows an error
if the stream keeps failing.

## Encoded and spatial audio

PLVS measures the PCM audio that the operating system delivers to the selected output. Spatial
audio that is rendered on the computer is measured as that rendered result: for example Apple
Music spatial audio, Windows Sonic or Dolby Atmos for Headphones, or a player that decodes Dolby
Atmos to 5.1 or 7.1. Headphone modes produce a stereo mix; a multichannel output receives one
channel per configured speaker.

PLVS cannot measure audio that never passes through the system mix as PCM:

- ASIO and WASAPI exclusive-mode playback on Windows, for both system playback and Application
  sources. See [DAW playback on Windows](#daw-playback-on-windows).
- Dolby Atmos, DTS or other encoded streams sent unchanged to a receiver over HDMI or S/PDIF. The
  receiver decodes them, so the computer holds no speaker channels to meter. On Windows such
  playback usually takes the output exclusively and PLVS reports that
  [another app has exclusive use of the output](troubleshooting.md#output-in-use).
- Individual audio objects. PLVS meters speaker channels and does not decode or render object
  or scene-based audio.

## Physical input

Monitor a microphone or line input directly.

## Application

Meter one running audio application instead of the complete system mix.

- **Windows** needs build 20348 or later. Applications using ASIO or WASAPI exclusive mode bypass
  this capture path.
- **macOS** 14.2 or later lists applications currently connected to Core Audio, groups an
  application's helper processes with it, and follows the output those processes use.
- **Linux** lists applications with playback streams on PulseAudio or PipeWire's PulseAudio
  server. A program that closes all of its playback streams disappears until it reconnects.
  During active standalone capture, an App that loses its usable channel map waits for a supported
  layout to return.

If a selected application disappears while Live is active, PLVS waits for the same application
to return. Sources, the Tray and Status show **Selected Application Unavailable**. Capture starts a
fresh measurement once the application returns and audio comes in. Select **Stop** to cancel waiting.

## DAW playback on Windows

A DAW that plays through an ASIO driver, or through WASAPI in exclusive mode, sends its audio
straight to the interface without passing through the Windows audio mixer. PLVS cannot hear that
audio from the output, and selecting the DAW under **Applications** shows silence. Use one of these
routes instead:

- **WASAPI shared mode.** Set the DAW's audio system to WASAPI or Windows Audio with exclusive
  mode turned off. PLVS can then measure the output or the DAW as an Application source. Latency
  is usually higher than with ASIO.
- **The interface's loopback input.** Many professional audio interfaces can return their
  playback mix as an extra recording input, often named Loopback. Turn it on in the interface's
  control software if needed, then select it under **Inputs** in **Sources**. The DAW keeps
  using ASIO.
- **A virtual audio device.** Send the DAW's output to a virtual device that Windows can see,
  such as VB-Cable or VoiceMeeter's virtual ASIO driver, and select that device in **Sources**.

On macOS, DAWs play through Core Audio, so system playback and Application sources can measure
them without extra routing.

## Mixes

Mixes are available on Windows, macOS, and Linux. On Windows, Application members use the same
capture layout as a standalone Application source. PLVS uses Mono, Stereo, 5.1, or 7.1 based on the
default playback device, with Stereo as the fallback. The capture can contain fewer active channels.
**Mix Format** determines where those source channels can be routed in the measurement.

On macOS, a standalone Application and the same Mix member use the speaker mapping of the
application's output stream. An application routed to a specific device can start capture
even when the default output is unavailable. A Stereo output exposes L and R even in a 7.1.4 Mix. Applications
using different outputs can expose different roles in the same Mix. Core Audio reports the
rendered stream layout, so stereo content played through a surround output can have additional
silent lanes. When the application has no single reliably mapped output, PLVS requests a Stereo
mixdown. A paused application keeps its last known capture layout while its running processes
release their output devices. A saved Mix remembers its application roles so that available
members can start after relaunch while an application is closed or has no active render device. An Output member requires a mapped, single-stream output. A
Multi-Output Device is measured through its first active member. On Linux, Application members
measure their playback streams through PulseAudio or PipeWire's PulseAudio server. The Linux
application list depends on the identity metadata supplied by each playback client. Standalone
Application capture and Mix members use the same roles from the playback stream and its output
monitor. Stereo applications expose only L/R, including in a wider Mix. A Mono stream uses its
monitor’s Mono channel when available; otherwise the audio server supplies the compatible L/R
capture. Native multichannel
streams retain the independent roles available at that monitor; channels already lost when an
application renders to a narrower output cannot be recovered. Silence does not determine the
layout. Mix Format and Follow Output select destination roles, without widening application sources.
If an App temporarily loses its usable monitor layout, its last known routing is retained while
other Mix members continue. Standalone App capture keeps the previous measurement while waiting
for a usable App; its first captured audio starts the replacement measurement and clock. Older saved Mixes without recorded application roles retain their
original L/R members; a newly added application needs a usable layout before the Mix can be saved.

In the main window or Dock, choose **Add Mix** at the bottom of **Sources**. Check applications or
channels from one or more input devices. Under **Output**, choose one mapped playback device on
its own or with input channels. One checked source is enough to save. Output and application
selections cannot be saved together.
PLVS generates a name from the selection. Use the pencil to enter your own name.
**Save** adds the Mix under **Mixes**, below **Applications**, and selects it for the current Workbench.
In either window, expand **Mixes** in **Sources** to select, edit, or delete a saved Mix. You can
also select a saved Mix in the system Tray's **Source** submenu for your Workbench.

**Mix Format** defaults to **Follow Output**. It uses the selected playback device's layout or the
system default output's layout if the Mix contains no output. You can choose a fixed format from
Mono through 9.1.6. If the reference layout is temporarily unavailable, PLVS uses its last
confirmed layout or falls back to Stereo. The Mix
format affects PLVS measurements while audio continues to play through its existing route.

Auto passes matching speaker roles through and folds roles missing from the target format.
Center Surround folds into a complete rear pair, then a complete side pair, then front L/R
in order of availability. A
physical input channel defaults to Center where available, or to both Stereo sides at −3 dB
per side. A Stereo source leaves other channels silent in a larger layout. The dropdown beside
each checked source shows its current route. Use it to choose one destination or a stereo
pair, turn a mono route **Off**, or restore Auto. The stereo pair shortcut updates both lanes
together during preview. For a multichannel Application member, it moves the L and R channels.
Application route overrides for source channels absent
on a narrower device stay saved and apply again when those source channels return.
**Per-Channel Settings** expands a
multi-channel source into one dropdown per original channel. Each dropdown offers Auto, one
speaker role, or Off. The Mix format also supplies the channel
roles shown under **Channels** in Sources. A format
change that removes a custom destination requires a routing edit before the new configuration
can be measured.

While Live is running, opening a saved Mix from another Source immediately previews its current
routing if valid. Valid edits preview immediately. An edit that temporarily leaves a
route invalid keeps the last valid capture while its routing still applies. If a device change
alters the source or target layout and invalidates that preview, Live returns to the selected source.
**Cancel** returns to the Source that was selected before editing. **Save** selects the saved Mix
for the current Workbench and continues measuring the same capture when the preview already matches.
Switching between different capture configurations starts a new measurement.
Finish editing the Mix before choosing another Source.
If PLVS finds a replacement for an older saved Source identifier, it waits until the Mix editor
closes before changing the selected Source.

If the selected input is already audible through the selected output or an application in the
Mix, PLVS counts that input twice. If one source goes away, capture can continue with the others while
PLVS waits for it to return. The Live transport clock continues while capture remains running,
even during gaps without audio. The Mix row shows unavailable members. Applications with no
current audio can stay selected.
**Status Notices** identifies unavailable members. After they return, **Incomplete Mix
Measurement** indicates that Integrated and Max include the incomplete intervals. Clear or a new
measurement clears that indication.

Hover over or focus a Mix row to reveal its Edit and Delete controls.
To reconnect a missing device or application, edit the Mix and choose **Replace…** under the
unavailable source. Expand the device first for an Input. Choose an unused source of the same
kind. On Linux, applications reporting an invalid channel layout cannot replace a Mix member.
PLVS keeps the selected channel numbers and routing overrides, including **Off**.
For example, if channel 4 goes to Ls, its replacement must provide channel 4. To use a smaller
device, first deselect the missing channels or return unavailable output overrides to Auto.
**Save** updates the shared Mix. **Cancel** leaves the saved Mix untouched.

Changing the members or input channels of the active Mix starts a new measurement. Opening that
Mix to inspect it or changing only its name keeps the current measurement. Saved mixes are available
to Workbenches on the same installation. Each Workbench remembers its own Source selection
independently of Presets.

## Long source lists

Output, Input, Applications, and Mixes are grouped into collapsible sections with source counts. The
picker scrolls when the available sources do not fit on screen. Application rows show a single
name. Hover or focus a row to see its window title when it adds context. The system tray's
**Source** submenu offers the same source groups, including running applications.

In the window and Dock, **Channels** at the top of **Sources** shows the current channel count and
layout. Expand it to see the roles in channel order. The expanded or collapsed state follows you
when switching sources. See [Multichannel](multichannel.md#manual-layouts) for editing and reset.

When you resume the same Live measurement, Stats keeps the last completed
loudness readings until the first 100 ms of new audio has been measured.
Momentary and Short-term start fresh windows. Integrated and Loudness Range
continue across the pause.

## When capture is interrupted

If you select **Stop** while capture is starting, Live shows **Stopping…** until the native
capture has stopped.

PLVS tells you instead of showing stale readings. A stalled stream, dropped audio, or a changed
default output is shown as a notice. When **Automatic** follows a new default output,
open **Measurement Restarted** to see which device PLVS is measuring. On Windows, when a system
audio change such as toggling Spatial Sound invalidates the device, PLVS rebuilds the stream and
starts a fresh measurement automatically.

PLVS briefly retries a recording input if the audio system invalidates its stream or the input
briefly disappears during Live capture. On Linux, it also retries when the audio server ends
the stream PLVS uses to meter playback or reports a service interruption. A retry of a selected
device must match the original endpoint. If PLVS reports that the selected audio source changed,
select **Start** to retry. If capture still won't start, reselect the source and try again.
On Windows, if a recording stream delivers no data for five seconds without another reported
stream error, PLVS tries the same input once if it can still find it. This includes a sound
interface's own loopback input.

Live stops when the computer goes to sleep, and Status shows **Stopped for System Sleep**. After
waking, select **Start** to continue the measurement, as after any Stop. To meter for long
periods, keep the computer from sleeping in your system's power settings.

PLVS keeps the previous measurement while it tries to recover. **Measurement Restarted** in
Status means that audio is coming in again and a fresh measurement has started. Readings such as
Integrated Loudness and Loudness Range start over.

If an input or output you selected by name stays unavailable, PLVS stops measuring, keeps your
selection, and shows **Source Disconnected** in Status. Reconnect the device or choose another in
**Sources**, then select **Start** to begin a fresh measurement.
