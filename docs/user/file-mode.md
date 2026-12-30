# File Mode

Inspect a local audio file offline, using the same meter panels as live monitoring.

## Opening a file

In File Mode, drag an audio file or a video with an audio track over the window. Release it when
**Drop File to Analyze** appears. You can also choose **Open** in the transport pill.
PLVS analyzes files locally using bundled ffprobe and FFmpeg. Supported PCM includes big-endian
audio in AIFF and MOV files. If the bundled decoder does not support the selected track's codec,
PLVS shows the codec name in the error message.
Panels with a channel or channel pair selection use the selected audio track's channel layout
from the first analysis. If the track lacks the chosen channels, the panel uses its available
fallback and keeps the original selection for other files.

Hover over the metadata below the file name to open **File Info**. The file path and container
appear first, followed by the selected **Track** with its codec, sample rate, source bit depth
when available, and channel count. **Source Layout** shows what the track reports, or
**Unspecified**. **Calculation Layout** shows the layout used for loudness, followed by the
**Dialogue Detection** setting used for this analysis.
When PLVS infers a layout for a track with three or more channels, the result shows **Inferred**
and the warning next to the file name explains the assumption. When the layout is unknown, the
warning explains that loudness uses channels 1–2 and True Peak Max covers every channel.
For inferred Mono or Stereo, the inference appears in File Info.

A one-channel track uses [native Mono loudness](multichannel.md) whether its layout is
specified or inferred. Earlier versions measured two identical copies, so a new analysis
can read about 3.01 LU lower than an older export. Use **Reanalyze** to obtain current
readings before comparing reports or checking a Loudness Profile.

If you leave File Mode while choosing a file, the pending selection is discarded.

When a file contains multiple audio tracks, choose one in **Select Audio Track**, then choose
**Analyze**. The default-marked track is selected initially. PLVS checks the source again on
confirmation. If the file changed, PLVS uses its only audio track or asks you to choose again.
Cancelling leaves the current file and result unchanged. To choose another track, open or drop the file again; each track has its own
analysis entry. Reopening an unchanged file and track reuses its existing result when Dialogue
Detection settings match. Otherwise, reopening analyzes it again in the same entry. Agent Control's
`transport file analyze` follows the same rules and takes `--track <index>` for a file with several
audio tracks.
Reanalyze keeps the original track while the source is unchanged. If the source contents changed,
PLVS uses the replacement's only audio track or opens **Select Audio Track** when several are
available. It creates a new entry and preserves the old result. Cancelling the picker leaves the
current result intact. Missing sources do not remove results or reports already in memory.

Source versions use a content fingerprint taken when the file is opened and checked again after
decoding; Cancel also stops a fingerprint read in progress. Completed
duration comes from decoded audio frames; container duration is only a progress estimate.
Cancel can stop an active decoder even while it is waiting for more data.

The pill shows progress and **Cancel** while the current file is working, **Retry** after a
failure, and the duration after success. **Result** returns from a selected
time without resetting zoom or scroll.
While File analysis runs, live meter readings update up to 30 times per second and charts advance
with the analysis. The timeline receives every analysis checkpoint, and the final result appears
when analysis finishes.

**Cancel** also stops the initial file read for Open, Reanalyze, and Restore History. If
cancellation fails while the file is still being read or analyzed, PLVS continues to show its progress.
A result that finishes before cancellation takes effect is kept.

## Batch import

Select several files with **Open**, or drop them together into File Mode. PLVS analyzes one file at
a time. Dropping more files while the batch is running adds them to the end of the queue. Open
**Files** to check the queue and inspect results as they complete. The panels follow each file as
it starts. Select a finished file to keep inspecting it while the queue runs. Select the running
file to resume following the queue.

- For a file with several audio tracks, use **Choose Track…** in **Files**. The queue continues
  while the file waits. Confirming a track adds it to the end of the queue.
- A failed file stays in the list with its error. Use **Retry** to add it to the end of the queue.
  If the file changed and now has several audio tracks, use **Choose Track…** again. Any previous
  successful result remains available for inspection and export.
- **Stop** on the current row stops that file and the queue continues. **Cancel Batch…** stops the
  batch and cancels pending files after confirmation. Completed results and files waiting for track
  selection stay in **Files**. Both actions also stop the initial file probe if analysis has not
  started. If the current file cannot be stopped, the remaining files stay queued.
- **Resume Batch** restarts the interrupted file from the beginning and continues the remaining
  files in order using their original queued settings. Files skipped with **Stop** can be added
  back individually with **Add to Queue**, or retried when the queue is idle. Different audio tracks
  from the same file can each be added for retry.

**Export Statistics…** is available as soon as there is a successful result. It defaults to all
successful results in the session, including results from earlier imports.

The **Dialogue Detection** button takes the place of **Sources** in the toolbar. It defaults to
off and PLVS remembers your choice. Toggle it to apply the change to the next Open, drop, or
Reanalyze. Existing results keep their original analysis settings, shown in File Summary details.
With detection off, PLVS still calculates programme loudness, peaks, and chart history. Dialogue
readings show **Off** in Stats for that result, even if you enable detection for the next file.

## File Summary

With **Auto-hide Controls** on, File Summary keeps its own row above the panels.
Move the pointer to the top edge to reveal the toolbar.

Open **Files** at the left of the summary bar to switch files, analyze again, export a report, or remove an entry. An
analysis on a different file stays in the background; its progress and cancellation are on that
file's row. During reanalysis, the previous result remains visible and you can keep inspecting a
time point. A successful reanalysis replaces the result. The whole-file metrics on the right stay
independent of timeline inspection.

Long filenames in the summary bar and **Files** menu are shortened in the middle to keep the
ending visible. Hover over a shortened name to see the full filename. The summary bar gives
selected metrics priority and uses spare space to show more of the filename.

Use **Clear All Files…** at the bottom of the **Files** menu to remove all entries and results after
confirmation. If the current analysis cannot be stopped, the queue and results are kept so you
can retry. Audio files on disk are kept.
The toolbar **Clear** action and its shortcut remove only the selected file result.

Hover the file metadata text, warning icon, or metric controls for details. Click to keep the same details
open, and click again, press Escape, or click outside to close them. Peak details include each
decoded channel's maximum and occurrence time. **Loudest Range** shows the start and end of the loudest
Momentary or Short-term window within the track. A settings warning explains which changes need
reanalyzing without discarding the previous result.

Select a peak time in the details to jump to it, or select a loudest range to jump to its end.
PLVS selects that point in the browsing timeline and scrolls it into view at the current zoom.
A peak marked **Before Start** takes you to the first available point. If browsing history has been
released, choose **Restore History** before jumping.

**Summary Metrics** chooses and orders the displayed readings, including no readings at all.
Integrated, LRA, and True Peak Max are the defaults. A narrow window puts remaining readings under
**+N**. The choice is a global preference, independent of Presets and the Stats panel.

## Statistics CSV

For scripted export, see [File analysis automation](cli.md#file-analysis-automation).

At the bottom of the **Files** menu, choose **Export Statistics…**. All successful results are selected by
default. Choose any number of them, including one, and then **Export CSV…**. An entry with a
previous successful result remains eligible while it is reanalyzing. The export uses the selected
successful results and the Loudness Profile active when you choose Export CSV. If a selected result
has been removed, PLVS asks you to review the selection before exporting the remaining results. The suggested
filename starts with `plvs-file-statistics-` and includes the local export time to the second. The timestamp inside the CSV uses UTC.

Each row contains one result, with numeric measurements and positions in seconds, plus channel
columns through the highest selected channel count. A nonexistent channel's columns are empty;
an unavailable measurement has an explicit reason. The complete Profile rules and metric verdicts
are repeated on every row. A metric with no rule is `notApplicable`.

The CSV uses UTF-8 with a byte order mark, comma-separated fields, and quoted multiline text.
Text that starts with `=`, `+`, `-`, `@`, a tab or a line break, such as a file named
`-6dB Mix.wav`, is prefixed with an apostrophe so a spreadsheet shows it as text instead of running
it as a formula. Scripts that read the CSV see that apostrophe. Numeric cells are unaffected. Full
file paths are omitted. `result_id` identifies one successful analysis within the app session.
Reanalysis gets a new ID when it succeeds. Exporting the retained result during reanalysis or
restoring its browsing history keeps the original ID.
This is whole-file statistics; time series are not included.

Where the system uses a comma as the decimal separator, double-clicking the CSV can open it in
Excel as a single column. Import it with **Data › From Text/CSV** and choose comma as the
delimiter instead.

## Scrubbing

Move through the file's timeline and every panel updates to match, exactly like live monitoring.
Analysis stays read-only and local to the current session. File history covers the complete file and
does not use the Live **History Length** setting. Long files use fewer display checkpoints while
remaining navigable from beginning to end. At the end of the file, cumulative peak and
loudness maxima include the final fraction of a second. Earlier selections exclude later peaks.
For files shorter than 100 ms, the end checkpoint shows measured peaks even when there
is too little audio for a loudness reading.

Spectrum, Vectorscope, and Stereo Map use the nearest visual checkpoint. A view shows no data when
that checkpoint has no analysis for its current settings.

Spectrum uses your **Speed** setting as the file is analyzed. Rise and fall follow
time in the audio, so decoding the same file faster does not shorten a sound's
effect on the curve. Set **Speed** to 0 before analysis for an unsmoothed time
response. Frequency smoothing remains a separate control.

Linked Waveform, Loudness and Spectrogram panels use the same media-time window and selection.
A short final interval keeps its actual duration. Space before the file begins stays blank.

The time axis, **Time Range** fields, and chart hover readouts use positions measured from the
start of the file. Hover readouts show the file time in `HH:MM:SS.mmm`. Clicking or dragging in
Spectrogram selects the time shown at that position, including when the file is shorter than the
minimum timeline window.

File zoom and scroll on the shared time axis are temporary. Returning to Live or
restarting PLVS restores the Live time range. Applying a Preset in File Mode
sets the Live range to the one in that Preset.

Changing Live History Length does not reset the File timeline's zoom, scroll, or selected time.
Changing **Dialogue Detector** in Settings also preserves File entries and results; a
running analysis continues with the conditions captured when the run was requested, including
while file metadata is being read. Reanalyze the file
to use a different detector. Live measurements retain their existing reset behavior.

Reanalysis retains the previous completed result and its browsing history until the replacement
succeeds. You can continue inspecting and exporting that result while the new run is in progress.
Cancelling or failing a replacement does not discard the previous successful result.

Completed statistics remain available for every entry during the session. Browsing histories share
an internal resource budget; PLVS releases the least recently viewed eligible history first. The
current file and an active task's previous/staging histories are protected, so this budget is a
retention target rather than a hard memory ceiling. Live history is managed independently.

When history has been released, selecting the file keeps its statistics and reports available and
does not start analysis. Choose **Restore History** to rebuild browsing data with the original
track and analysis conditions. Restoration does not replace the statistical result or its analysis
time. Missing or changed sources cannot restore the old history; **Reanalyze** uses current settings
and creates a new entry when the source changed. Failed or cancelled restoration preserves the result.

## Reports

The File footer omits the Live source, including when browsing a Snapshot. Switching back
to Live restores the source label. This also applies to screens following File mode.

Exported report filenames start with `plvs-report-` followed by the audio filename stem.
When analysis completes, the file's row in the **Files** menu can export a report: **Export Markdown**,
**Export JSON**, or **Copy as Markdown**. Reports include the channel layout and the verdicts of the
active [Loudness Profile](loudness-profiles.md).

Markdown reports escape tildes in file and profile names so paired tildes stay visible
in readers that support strikethrough.

Markdown has five chapters: **Summary**, **File**, **Measurements**, **Loudness Profile**, and
**Analysis Details**. Reports always include the whole track's measurements, independent of the
visible summary. They evaluate the Loudness Profile active at export, including an unsaved preview,
and count each configured metric once at its worst verdict. Fail takes precedence over Warn, then
Not Fully Evaluated, then OK. The verdict ignores rules that do not apply to a whole file.
For example, Momentary and Short-term describe individual moments. Use Momentary Max
and Short-term Max for whole-file limits. Markdown marks excluded rules **Not Applicable**.
Missing readings for applicable rules still count as **Not Evaluated**. If the Profile is off
or has no applicable rules, the overall result is **Not Evaluated**.

Compare **Source Layout** with **Calculation Layout**. **Layout Source** identifies a
declared mapping, an inference from channel count, a custom mapping or an unknown layout.
For inferred layouts, verify the channel order before relying on the result.

JSON report schema version 3 removes `source.path`. Use `source.fileName`, `source.version` and
the selected track to identify the result. `source.durationMs` describes decoded audio;
`source.declaredDurationMs` preserves the container estimate separately. Reports omit full local
paths and retain the run's original analysis conditions, regardless of later setting changes.
Unavailable values are `null` with codes in `unavailableReasons`; Markdown groups shared causes.
Detector failures leave the affected dialogue values unavailable while retaining programme results.

Integrated, Loudness Range, Max, and dialogue results in the report are calculated from the complete
decoded audio track, independently of the display checkpoints used for scrubbing.

Completed file summaries and JSON/Markdown reports include whole-file Sample Peak Max and True
Peak Max for every decoded channel. `summary.channelPeaks` is ordered by zero-based `channelIndex`;
Each entry carries its result-bound channel label, with generic labels for unknown layouts.
`samplePeakMaxDb` and `truePeakMaxDbtp` are the maxima across **all** channels, including channels
outside the loudness layout. Unavailable values (including digital silence) are JSON `null` and
shown as a dash in text. The compatibility fields `samplePeakMaxLDb` and `samplePeakMaxRDb` mean
decoded channels 1 and 2; mono duplicates channel 1 in both.

### Maximum locations

File analysis records where each maximum occurs in the audio track. Live does not record these
positions. `summary.maximaLocations` contains `samplePeakMax`, `truePeakMax`, `mMaxWindowEnd`, and
`stMaxWindowEnd`. Every available location has `framePosition` and `timeSeconds`, relative to the
start of the decoded audio track at its analysis sample rate. Global peak locations also carry
zero-based `channelIndex`. Each `channelPeaks` entry has `samplePeakMaxLocation` and
`truePeakMaxLocation`. Missing locations, including silence and older results, are JSON `null` and
a dash in Markdown/text. Integrated, LRA and dialogue metrics do not have locations.

Sample Peak uses its zero-based sample frame index. Momentary/Short-term Max uses the exclusive
**Window End**: after the first decoded sample this is frame 1, at `1 / sampleRateHz` seconds.
The existing full-length windows and silence before the track start are unchanged. Equal maxima
keep the earliest source position; global peak ties at the same position use the lowest channel
index. Locations identify maxima at the meter's internal precision, before report rounding.

True Peak preserves the existing comparison of direct samples and FIR-interpolated candidates.
For interpolation phase `p` (1, 2 or 3) evaluated while processing source frame `n`, the source coordinate is
`n + p / 4 - 15.875` frames (4×, 32-tap-per-phase FIR). The original direct-sample candidate uses
`n`. Locations therefore have eighth-frame precision. A delayed candidate can tie an already
processed direct sample but still occur earlier in source time. Negative coordinates in the
existing start-padding region are retained and labelled **Before Start**, never clamped to zero.
The existing algorithm does not flush an extra zero-padded FIR tail after end-of-file; adding
locations does not introduce new candidates or change the measured maximum. Near the end, locations
refer to the direct samples and delayed interpolation candidates the meter actually evaluated.
