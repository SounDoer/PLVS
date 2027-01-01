# Hardware Display

Use a Guition USB screen to show a PLVS Workbench and control its Transport
by touch. PLVS measures audio on your computer. The display runs PLVS Firmware.
If a board already shows **Waiting for PLVS**, start with the next section.
For a board still running its factory demo, see [First installation](#first-installation).

## Connect a display

1. Use a USB data cable and the board’s high-speed (HS) USB-C port. On the
   10.1-inch model, use the middle USB-C port. Position the camera above the screen.
2. In PLVS, open **Settings → Hardware Display** and turn it on. This setting
   starts off. When it’s off, PLVS does not scan for displays.
3. Choose your **Device**. If you have two of the same model, compare the
   serial endings or hover over each name to see the full USB serial number.
4. Choose a running **Workbench**. **Follow Desktop** follows its layout.
   Select a saved **Preset** for a different layout on the display. Both
   show the same measurement and playback position.

You can minimize the Workbench. Closing it leaves the display waiting until
you choose another running Workbench. See [System Settings](system-settings.md#hardware-display)
for layout, Hold, Live and File behavior.

During Live, PLVS sends new Loudness, Waveform and Spectrogram history
without waiting for the next desktop redraw. On a busy computer, the graphs
may advance several steps together as they catch up.

If the display reconnects during a Live Snapshot, PLVS rebuilds the
Spectrogram heatmap from the frozen history, newest columns first.
Use **Live** to return to the current reading. PLVS
refuses late Start or Stop requests while you review a Snapshot. Wait for
a start or stop to finish before using another control. In File mode, use
Desktop to select files, move the cursor or clear results. Switching to File
blocks any Live Clear request that has yet to reach the Workbench.

With current PLVS and firmware, a touch applies to the measurement and view
you pressed. If **State Changed** appears, check the current controls before
tapping again. **Send Failed** means the display could not send your request.
PLVS refreshes a missed status change automatically. If the measurement or
layout stays out of sync, or the display missed the start of a measurement,
the display may briefly reconnect while PLVS
restores the layout and retained history. It never repeats a touch for you.

When both PLVS and the display support the new dashboard, the Footer shows
the audio source, Loudness Profile and Preset. The read-only File Summary
keeps whole-file readings visible when you browse a position. Only complete
metric columns that fit are shown. The filename uses the space left by those
columns. Short Footer values leave room for longer names. Some multilingual
names may shorten earlier because PLVS renders them before sending them.
The warning indicator accounts for views in the selected display Preset
that the file analysis did not compute. Check additional values on Desktop.

On displays with the PLVS logo, **Waiting for PLVS** shows the initial USB
instructions. **Connecting…** means the display is receiving its first layout.
If **Waiting for a Workbench** persists, check the selected Workbench in
**Settings → Hardware Display**. For **Connection Lost**, check the USB cable
and make sure PLVS is running. For **Too Many Panels** or **Layout Too Complex**,
choose a simpler Preset. If a touch action shows **Unconfirmed** or **No Reply**,
check the result on Desktop before repeating it.

**Auto-hide Controls** follows Desktop or the selected Preset. Tap a passive panel, a gap
between panels or the File Summary to reveal the bars for three seconds.
Tap again to dismiss them. The first tap only reveals controls. Older
combinations keep the original Header and layout. At **Extra Large**, PLVS
uses slightly smaller text for controls and metric labels on older screens
so the display can apply the selected size to the rest of the layout.

### Switch between displays

Once you’ve selected each display in **Device**, you can swap them by USB.
If the selected display is missing and one previously selected display is
the only compatible screen connected for about two seconds, PLVS switches
to it and restores its Workbench and Preset. This also works at startup
when the selected Workbench is running.

PLVS keeps your selection while several displays are connected or firmware
is installing. To use a new display or choose between two connected screens,
select it in **Device**. If its saved Workbench is closed, open that Workbench
or choose another one.

### Screen power

When you quit PLVS or turn off **Hardware Display**, the screen returns to
**Waiting for PLVS**. The backlight turns off after 60 seconds, just as it
does at power-on. If the connection drops unexpectedly, the screen shows
**Connection Lost** and goes dark after 30 seconds. You may also see this
message if either side runs an older version or the exit message can’t reach the display.

Tap once to wake the screen. That tap doesn’t operate a control.
Reconnecting wakes a screen that slept automatically.

Use **Display → Turn Display Off** to keep it dark, even after reconnecting.
Use **Wake Display** or tap the panel to wake it. Stopping measurement keeps
a connected display awake. The screen stays awake during installation.

## Update PLVS Firmware

Open **Settings → Hardware Display → Firmware**. Check the installed version
and choose **Check**. **No Update Published** means PLVS has no offer for
this model. **Up to Date** means no newer version is available.

**Dev** before the version identifies development firmware in either mode.
Stable firmware shows just the version. Older firmware may omit the Dev label.
The firmware and desktop app can use different builds.

- **Auto Check for Updates** checks on an eligible connection and every
  12 hours. **Auto Download Updates** saves the verified update in the
  background. These preferences also apply to desktop updates.
- Choose **View Update** to read what changed since the version on this
  display. Both models share a version number. A fix can affect just one.
- If PLVS itself needs an update, install that first. Come back to
  **Firmware** after PLVS restarts. Each installation requires confirmation.

When Agent Control is enabled, a client may confirm a specific reviewed offer with the
[firmware commands](cli.md#hardware-display-firmware). Installation and retry use the risky MCP tool.

Check the model, full serial number and versions in the dialog, then choose
**Install Firmware**. PLVS downloads the package if needed and checks it
again before writing. A previously verified download can install offline.
An offline computer cannot learn that an update has been withdrawn. When
possible, check online before installing a saved update. When PLVS verifies
a withdrawal, it removes the withdrawn download, even if the previous
version is offered again. An installed display stays on its current version.

**Keep the USB cable connected and the computer awake.** PLVS continues
metering and collecting history, including in Live. The selected display
pauses its normal updates during the transfer. You can’t close the dialog,
cancel installation, switch devices or quit PLVS during installation.
If another Workbench tries to restart PLVS, the request is refused before
it can stop measurement or cancel file analysis.

Turning off automatic downloads during installation keeps the confirmed
transfer running. PLVS clears automatically downloaded firmware when the
transfer ends. Downloads you requested manually are kept.

The dialog shows separate percentages for downloading and writing firmware.
After **Updating Firmware…** reaches 100%, wait for the display to restart. PLVS
checks that the same display returns on the expected version and restores
the Workbench. Verify that the picture and touch controls work.

## Supported boards

Match the full product code on your board or its original packaging. The
USB product name is a convenience when the display is already running.

| Display                | Required Guition product code | LCD V2 and touch   | Model ID in downloads            |
| ---------------------- | ----------------------------- | ------------------ | -------------------------------- |
| Guition ESP32-P4 7"    | `JC1060P470C_I_W_Y`           | JD9165 and GT911   | `guition-jc1060p470c-i-w-y-lcd2` |
| Guition ESP32-P4 10.1" | `JC8012P4A1C_I_W_Y`           | JD9365 and GSL3680 | `guition-jc8012p4a1c-i-w-y-lcd2` |

Both require **LCD V2**, **16 MB flash** and an ESP32-P4 **v3.x**.
Use the compatibility table in the GitHub release notes to find the minimum
PLVS version for your exact model. The table does not certify individual chip revisions.
ESP32-P4 v1.x and LCD V1 are unsupported.

**Confirm the LCD separately.** Look for an explicit LCD V2 designation on
the panel label or documentation for your exact unit. If the marking is
unclear, obtain confirmation from the manufacturer or seller for that
product and batch. A V2 or V3 suffix on a board label, chip revision,
screen size, controller name or running firmware alone cannot establish
the LCD revision. If you can’t verify the combination, stop before writing.

## Firmware license

PLVS Firmware is free to use on the supported displays. It is separate from the open-source
desktop app and its source is not published. See the
[firmware license](https://github.com/SounDoer/PLVS/blob/main/firmware/README.md#license).

## First installation

PLVS Firmware ships separately from the desktop app. If there is no published
`firmware-v` release for your board yet, wait for the first compatible release.
The desktop download does not include an initial image.

This procedure replaces the factory bootloader, partition layout and
application. Use it only on your own supported development board. Normal
[firmware updates](#update-plvs-firmware) use the desktop app. If you use
an assistant, give it the model and the step you need help with. Keep the
backup private and approve any write separately.

### Prepare your computer

Use Python 3.10 or newer, [esptool](https://docs.espressif.com/projects/esptool/en/latest/esp32p4/installation.html)
and [Minisign](https://jedisct1.github.io/minisign/). Open a new, private
folder for this one board. Use the same terminal and folder throughout.

On Windows in PowerShell, run

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install esptool==5.7.0
```

On macOS or Linux, run

```sh
python3 -m venv .venv
.venv/bin/python -m pip install esptool==5.7.0
```

In the remaining commands, replace `PYTHON` with `.\.venv\Scripts\python.exe`
on Windows or `.venv/bin/python` on macOS and Linux. Replace `PORT` and
`IMAGE.bin` with the values for your device and file. Leave filenames
and binary contents unchanged.

### Verify the download

1. Open [PLVS releases](https://github.com/SounDoer/PLVS/releases) and
   find the intended **PLVS Firmware** release. Check the tag begins with
   `firmware-v`. The desktop release marked Latest is separate.
2. Download `PLVS-<MODEL_ID>-<VERSION>-initial.bin` for the exact model
   above, plus `SHA256SUMS.txt` and `SHA256SUMS.txt.sig` from that release.
   The merged image contains the display application. Install PLVS
   separately on your computer. Never flash a `.plvsfw` package with esptool.
3. Obtain `firmware/firmware.pub` from a trusted copy of the PLVS desktop
   release source. Save it as `firmware.pub`. Use the dedicated firmware
   public key. If the trusted key is missing or you can’t establish its
   origin, stop.
4. Decode the public key and detached signature, verify the checksum list,
   then print the downloaded image’s SHA-256.

```text
PYTHON -c "import base64,pathlib; [pathlib.Path(out).write_bytes(base64.b64decode(pathlib.Path(src).read_bytes().strip(),validate=True)) for src,out in [('firmware.pub','firmware.key.pub'),('SHA256SUMS.txt.sig','checksums.minisig')]]"
minisign -V -p firmware.key.pub -m SHA256SUMS.txt -x checksums.minisig
PYTHON -c "import hashlib,pathlib; print(hashlib.sha256(pathlib.Path('IMAGE.bin').read_bytes()).hexdigest())"
```

Continue only if Minisign reports success and the hash matches the line
with the **exact filename** in the verified list. Stop if any file is
missing or different.

### Identify the programming port

Close PLVS and all serial monitors. Connect only the intended display to a
data cable. For the 7-inch model, use **USB Serial/JTAG**. For the 10.1-inch
model, use **USB-TTL** (CH340). Save the HS port for ordinary use.

Compare the ports before and after connecting. On Windows, look under
**Ports (COM & LPT)** in Device Manager, for example `COM7`. On macOS,
look for a new `/dev/cu.*` entry. On Linux, look for a new `/dev/ttyACM*`
or `/dev/ttyUSB*` entry and make sure your user has serial access.
If the port is ambiguous, stop. Opening the port can reset the board.

```text
PYTHON -m esptool --port PORT --no-stub flash-id
PYTHON -m esptool --port PORT read-mac
PYTHON -m esptool --port PORT get-security-info
```

Confirm the chip and detected flash size against [Supported boards](#supported-boards).
Record the MAC privately to identify the unit during recovery. Stop if
Secure Boot, flash encryption or download restrictions are active, or
if their state is uncertain. Never bypass a protection warning.

### Save a recoverable backup

Read the full 16 MiB twice without starting the factory application between
reads. Choose a fresh directory so you don’t overwrite an earlier backup.

```text
PYTHON -m esptool --port PORT --after no-reset read-flash 0 0x1000000 factory-a.bin
PYTHON -m esptool --port PORT --before no-reset --after no-reset read-flash 0 0x1000000 factory-b.bin
PYTHON -c "import hashlib,pathlib; files=[pathlib.Path(p).read_bytes() for p in ('factory-a.bin','factory-b.bin')]; print([(len(data),hashlib.sha256(data).hexdigest()) for data in files])"
```

Both files must contain **16,777,216 bytes** and have identical SHA-256
hashes. If they differ, stop. Save a second private copy, its hash, the
product code and the unit’s MAC away from the working folder. Flash dumps
may contain private data. Never upload them or use one on a different unit.

### Write the initial image

**This step overwrites the factory installation.** Check your backup,
board, port and verified image one more time. If you disconnected or
changed ports, repeat identification before continuing. Keep power stable.

```text
PYTHON -m esptool --port PORT --after no-reset write-flash 0x0 IMAGE.bin
PYTHON -m esptool --port PORT --before no-reset verify-flash 0x0 IMAGE.bin
```

Wait for successful verification. Power-cycle the board, move the cable
to the HS port and [connect it to PLVS](#connect-a-display). Confirm the
name and version in the waiting screen footer or Settings. Check the
picture orientation, colors and touch at the center and edges.

## Recovery

If startup fails before the new firmware is confirmed, the display can
return to its previous application. **Previous Firmware Restored** means
the fallback was verified. Reconnect and check the installed version.
After a successful boot, use a newer signed update for fixes.

To restore the factory installation on your own development board, repeat
[port identification](#identify-the-programming-port). Match the exact
unit’s MAC to the saved record. Check the saved backup size and SHA-256
again. If any check fails, stop. Restoring overwrites the entire flash,
including PLVS Firmware and any newer settings.

```text
PYTHON -m esptool --port PORT --after no-reset write-flash 0x0 factory-a.bin
PYTHON -m esptool --port PORT --before no-reset verify-flash 0x0 factory-a.bin
```

After successful verification, power-cycle the unit and confirm that its
factory application starts. If it doesn’t, stop and seek support before
attempting another write.

## Troubleshooting

- **Device missing or Waiting for PLVS.** Check the HS port, a known data
  cable, serial access and the selected Workbench. Close other USB clients.
  Try a direct connection without a hub.
- **Black screen.** Tap once, then try **Wake Display**. Check power and
  the USB port. A factory demo needs the first installation procedure.
- **Frozen or distorted picture.** Check whether the Workbench is stopped
  or showing a Snapshot. After any installation finishes, reconnect and
  check the model, panel revision and orientation. Stop if these are uncertain.
- **Touch doesn’t work.** A wake tap is consumed. Try a control again with
  the screen awake. Check the edges and center. Report any offset or
  unresponsive area.
- **Firmware Check Failed.** PLVS could not check for updates or verify the
  selected update. This can happen on connection before you start an
  installation. Check your internet connection. For **PLVS Update Required**,
  update the desktop app first. For **Firmware Update Required**, use **Firmware**.
- **Firmware Download Failed.** Check your connection and free disk space.
  If the download failed after you chose **Install Firmware**, choose
  **Install Firmware** again in the dialog to retry the same update.
  To look for another update, dismiss the dialog with **Cancel** or
  **Skip This Time**, then choose **Check** in Settings.
- **Check or download failed in Settings.** Choose **Try Again** to repeat
  the check after a manual or background failure. If you see
  **Saved Update Ready**, choose **View Update** to
  review the saved version before deciding whether to install it. If you
  opened the dialog with the keyboard and the new download failed, focus
  returns to **View Update** when the saved update is ready again, unless
  you have already clicked, scrolled or used the keyboard elsewhere in
  the original window. Using the update dialog itself keeps focus return
  active.
- **Firmware Cache Error.** PLVS could not open or manage its saved files.
  Check available disk space and access to the PLVS data folder.
- **Install fails or the display doesn’t return.** Keep power connected
  until PLVS reports a result. Check the same device’s version after
  reconnecting. If PLVS reports **Firmware Update Failed**, note which
  step failed. Avoid repeated writes if the board won’t boot.

If the problem persists, open **Feedback**. Include the model, installed
and target versions and the step that failed. You can send text alone or
choose **Attach Diagnostics**. Keep serial numbers, MAC addresses, backups
and raw USB logs private. After an installation failure, automatic checks
won’t replace the failure in diagnostics. Preview the attachment before
checking again manually or retrying the installation.
