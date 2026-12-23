# Multichannel

PLVS follows your source's channel layout, with a manual choice when needed.

For loudness, PLVS counts a Mono input once in both Live and File Mode. If a player or
audio device sends the same signal to left and right at full level, PLVS receives two
channels. That signal typically reads 3.01 LU higher than the original Mono input.
Sample Peak and True Peak stay the same for identical copies. Mix routing and gains
apply before metering.

## Automatic layout detection

Mono, stereo, LCR, quad, 5.0, 5.1, 7.0, and 7.1 are recognised from the channel count when native
mappings are unavailable. For three or more channels, **Status Notices** then shows **Channel
Layout Inferred**, because the count alone cannot tell a surround feed from separate microphones.
Inputs on macOS and Linux report no speaker layout, so a multichannel input is always inferred
this way until you set its layout.

In File mode, PLVS uses the channel layout stored in the file, such as 5.1(side), 7.1(wide) or
7.1.4, including files with more than eight channels and files whose channels use a non-standard
order. Channels keep their stored positions; PLVS does not remix them into a default layout. A
layout that matches no standard layout shows **Custom**, labels each channel by its role, and
measures loudness with that role's weight. A file without a stored layout, or one with channels
PLVS has no role for, falls back to the channel count. Live overrides apply only to Live.
File Info shows both the reported **Source Layout** and the **Calculation Layout** used by PLVS.

For system output monitoring, PLVS follows the selected output's configured speakers on Windows,
macOS and Linux. Stereo produces two monitored channels; 5.1 produces six; 7.1 produces eight.
The interface may expose more physical channels than the speaker configuration uses. PLVS extracts
only the assigned speaker channels and places recognised layouts in standard channel order, without
mixing them together. For example, a 16-channel interface configured as Stereo produces **L** and
**R**, even when the system assigns those speakers to device channels 3 and 4.

7.1 Wide places one extra front speaker between each of left and right and the centre (**Lc** and
**Rc**) instead of rear surrounds. PLVS recognises it from the system mapping and measures its loudness
with all its channels. In macOS Audio MIDI Setup, the speaker configuration named **7.1** is this
wide layout; the standard 7.1 layout with rear surrounds is named **7.1 Rear Surround**.

Speaker roles also include the top-centre positions above the front, middle and rear of the room
(**Ctf**, **Ctm** and **Ctr**). An output or file that reports Lt/Rt matrix-encoded stereo is
measured as left and right.

On macOS, a two-channel output with unlabeled channels can use the left and right assignments
that Core Audio provides for stereo playback, including on built-in speakers.

On Windows, if the audio engine supplies a complete, explicitly mapped L/R stereo stream while
the output retains a surround speaker configuration that includes L/R, PLVS monitors that stereo
stream. This can occur when changing spatial sound settings. It measures the supplied stereo mix,
not separate surround channels or spatial audio objects. This does not select the first two
channels of a wider device stream.

Every panel, loudness and dialogue analysis, True Peak Max, measured-source recording and exported
session data use this same monitored signal. Screen recordings retain their stereo AAC encoding
from the monitored source. True Peak Max covers every monitored channel, including
LFE, rather than other device tracks outside the selected system speaker configuration. Physical
inputs and files keep their own source channel count.

PLVS reads Windows speaker masks, macOS speaker assignments, or Linux PulseAudio/PipeWire channel
maps. Assignments belong to the capture session rather than saved manual settings. A system mapping
change starts a fresh measurement, including when the speaker count stays the same. Snapshot keeps
the preceding session's recorded labels. If the system speaker configuration cannot be established
safely, capture reports an error instead of silently selecting a stereo pair or measuring unrelated
tracks. A configured channel with an unsupported role remains visible with an unknown-layout warning.
Windows application capture uses its explicitly requested capture format.

<span id="system-settings-channels"></span>

## Manual layouts

In Live, open **Channels** at the top of [Sources](signal-source.md). Standard layouts from
mono through 9.1.6 are available. Manual layouts describe roles within the monitored signal; they do not expand it to additional
device channels. Assign a role to an individual channel when a source uses a
different channel order; the layout then shows **Custom** until you choose a standard layout again.
The layout in the **Channels** header opens a menu when another layout can be chosen or a manual
choice can be reset. **Reset** stays at the bottom of the menu and is enabled when the current
roles differ from the source's automatic roles. Choosing a layout or editing a role to match the
automatic roles and their order clears the manual choice. When there are no actions, the header
shows the layout as text.

When PLVS cannot identify a complete layout, it says so, and loudness uses channels 1 and 2 only until you set
one. The toolbar status entry explains this condition in both normal and Dock modes, without
occupying space inside Stats or Loudness. Channels above 8 are never guessed from the count alone.

## Per-panel behaviour

- **Level Meter** shows every monitored channel individually.
- **Loudness** uses BS.1770 channel weighting for the detected or selected layout, excluding LFE.
- **True Peak Max** covers every monitored channel.
- **Spectrum**, **Spectrogram**, **Vectorscope**, and **Stereo Map** let you choose which channel or
  channel pair to view. If the current source lacks the channels you chose, the panel shows the
  first available ones and the setting reads **(Unavailable)**; your choice is kept and comes back
  when you switch to a source that has those channels.

Channel roles can be edited and reset under **Channels** in Sources. Manual choices apply to Live
sources with the same channel count. A Mix shows its resolved layout and roles as read-only.
To change them, use **Mix Format** in the Mix editor.
