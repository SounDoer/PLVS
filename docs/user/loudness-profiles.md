# Loudness Profiles

A Loudness Profile is an editable rule set for judging a measurement. PLVS starts with its built-in
**PLVS Default** profile, and Sharesets can provide curated profiles based on published standards or platform
guidance. Profiles are monitoring aids, not certification or endorsement; review their rules and
linked sources against the requirements for your work.

## What a profile contains

- **Reference** — a LUFS value drawn as the reference line on the Loudness panel. It judges nothing
  by itself.
- **Rules** — each rule picks a Stats metric, a side (`>` or `<`), a threshold, and a severity,
  **Warn** or **Fail**. One metric can carry several rules, so a target range is two rules.

Profile alerts compare the reading shown in Stats with the threshold shown in the editor.
For example, a rule of `> -23.0 LUFS` first fires at **-22.9 LUFS**. A reading of **-23.0 LUFS**
does not trigger it. File reports use the same comparison. JSON retains the underlying measurements.

Integrated loudness is not judged until the measurement has settled.
For an approximate Live reading (≈), the profile uses the displayed number as usual.
When Stats shows **≈ —**, that metric stays pending until a number returns.

Dialogue Coverage and Dialogue Range are PLVS auxiliary metrics. A Custom Profile may judge them,
but a profile claiming a published standard should use only metrics and limits supported by that
standard's source.

In a narrow editor, a rule’s threshold and severity move below its metric. You can
resize the window while editing without losing the current entry. If a metric name is
cut off, hover over the selector or Tab to it to read the full name.

## Where profiles apply

- The Loudness panel's reference line
- The colouring of Stats readouts that breach a rule
- The True Peak Max marker on the Level Meter
- The Level Meter's Momentary and Short-term Axis Marker, and its Momentary and Short-term bar colours under Level Zones
- The verdicts in a [File Mode](file-mode.md) report

The Level Meter colours its Momentary and Short-term bars from rules on that metric and on its Max
(Momentary Max, Short-term Max) that set an upper limit ("above"). This applies when the Level
Meter's **Bar Colors** is **Level Zones**; the default Gradient does not follow the Profile. A lower
limit ("below") is not drawn on the bar — live loudness falls between phrases, so the bar would sit
red — but Stats still judges it.

## Managing profiles

Select, create, rename, reorder, and delete profiles from the Loudness Profile menu. A new
installation starts with the editable **PLVS Default** profile described in
[Getting Started](getting-started.md); edit or delete it freely.
In Dock mode, the Dock toolbar offers the same profile management, including Add Profile and each
profile's Edit, Export, and Delete actions. Editing opens a draggable window with the same fields,
preview, Save, Cancel, and unsaved-change confirmation. Switching between Dock and the normal window
keeps the draft open.

Profiles can be exported and imported from [System Settings](system-settings.md).
