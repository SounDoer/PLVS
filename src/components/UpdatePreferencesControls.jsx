import { useState } from "react";
import { CircleHelp } from "lucide-react";
import { HoverTip } from "./HoverTip.jsx";
import { IconAction } from "./ui/icon-action";
import { Switch } from "./ui/switch";
import { Button } from "./ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { INTERFACE_SIZE_OPTIONS } from "../preferences/interfaceSize.js";

export function UpdatePreferencesControls({
  preferences,
  onChange,
  installationSupported = false,
  installationUnavailableReason = null,
  disabled = false,
  uiTargets = false,
}) {
  const downloadHelp = !installationSupported
    ? (installationUnavailableReason ??
      "Automatic downloads require the installed version of PLVS. Download updates manually from Releases.")
    : !preferences.autoCheck
      ? "Turn on Auto Check for Updates to enable automatic downloads."
      : "Download PLVS and display firmware updates in the background. PLVS asks before installing each update.";
  return (
    <div className="flex flex-col gap-[var(--ui-space-1)] text-[length:var(--ui-font-m)]">
      <p className="max-w-[28rem] text-muted-foreground">
        Update preferences apply to PLVS and firmware for a connected Hardware Display. Each
        installation needs your confirmation.
      </p>
      <label className="flex min-h-[var(--ui-height-m)] items-center justify-between gap-4 text-muted-foreground">
        <HoverTip tip="Check for PLVS updates and firmware updates for a connected Hardware Display.">
          <span>Auto Check for Updates</span>
        </HoverTip>
        <Switch
          aria-label="automatically check for updates"
          data-ui-target={uiTargets ? "setting:updates.autoCheck" : undefined}
          checked={preferences.autoCheck}
          disabled={disabled}
          onCheckedChange={(autoCheck) =>
            onChange({ autoCheck, ...(!autoCheck ? { autoDownload: false } : {}) })
          }
        />
      </label>
      {!installationSupported && installationUnavailableReason ? (
        <p className="max-w-[28rem] text-[length:var(--ui-font-m)] text-muted-foreground">
          {installationUnavailableReason}
        </p>
      ) : null}
      <div className="flex min-h-[var(--ui-height-m)] items-center justify-between gap-4 text-muted-foreground">
        <div className="flex items-center gap-1">
          <span>Auto Download Updates</span>
          <HoverTip
            tip={downloadHelp}
            side="top"
            align="start"
            className="inline-flex shrink-0"
            tipClassName="w-max max-w-[18rem] whitespace-normal"
          >
            <IconAction aria-label={`auto download help: ${downloadHelp}`} className="p-1">
              <CircleHelp className="size-[1em]" aria-hidden />
            </IconAction>
          </HoverTip>
        </div>
        <Switch
          aria-label="automatically download updates"
          data-ui-target={uiTargets ? "setting:updates.autoDownload" : undefined}
          checked={preferences.autoDownload}
          disabled={disabled || !preferences.autoCheck || !installationSupported}
          onCheckedChange={(autoDownload) => onChange({ autoDownload })}
        />
      </div>
    </div>
  );
}

export function UpdatePreferencesSettings({
  preferences,
  onChange,
  installationSupported,
  installationUnavailableReason = null,
  uiTargets = false,
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function change(patch) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onChange(patch);
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <UpdatePreferencesControls
        preferences={preferences}
        onChange={change}
        installationSupported={installationSupported}
        installationUnavailableReason={installationUnavailableReason}
        disabled={busy}
        uiTargets={uiTargets}
      />
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function UpdateSetupContent({
  preferences,
  appearance,
  interfaceSize,
  askToSendCrashReports,
  onAppearanceChange,
  onInterfaceSizeChange,
  onCrashReportChange,
  onChange,
  onSave,
  installationSupported,
  installationUnavailableReason = null,
  busy,
  error,
}) {
  return (
    <>
      <div className="mt-3 flex flex-col gap-[var(--ui-space-1)] text-[length:var(--ui-font-m)]">
        <div className="flex min-h-[var(--ui-height-m)] items-center justify-between gap-4 text-muted-foreground">
          <span>Interface Size</span>
          <Select value={interfaceSize} onValueChange={onInterfaceSizeChange} disabled={busy}>
            <SelectTrigger aria-label="interface size" variant="flush">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" variant="flush">
              {INTERFACE_SIZE_OPTIONS.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex min-h-[var(--ui-height-m)] items-center justify-between gap-4 text-muted-foreground">
          <span>Appearance</span>
          <Select value={appearance} onValueChange={onAppearanceChange} disabled={busy}>
            <SelectTrigger aria-label="appearance" variant="flush">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" variant="flush">
              <SelectItem value="system">Follow System</SelectItem>
              <SelectItem value="plvs-light">Light</SelectItem>
              <SelectItem value="plvs-dark">Dark</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <UpdatePreferencesControls
          preferences={preferences}
          onChange={onChange}
          installationSupported={installationSupported}
          installationUnavailableReason={installationUnavailableReason}
          disabled={busy}
        />
        <div className="flex min-h-[var(--ui-height-m)] items-center justify-between gap-4 text-muted-foreground">
          <div className="flex items-center gap-1">
            <span>Ask to Send Crash Reports</span>
            <HoverTip
              tip="Saves crash reports locally either way. When enabled, PLVS asks before sending one after a crash."
              side="top"
              className="inline-flex shrink-0"
              tipClassName="w-max max-w-[18rem] whitespace-normal"
            >
              <IconAction aria-label="ask to send crash reports help" className="p-1">
                <CircleHelp className="size-[1em]" aria-hidden />
              </IconAction>
            </HoverTip>
          </div>
          <Switch
            aria-label="ask to send crash reports"
            checked={askToSendCrashReports}
            disabled={busy}
            onCheckedChange={onCrashReportChange}
          />
        </div>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-[length:var(--ui-font-m)] text-destructive">
          {error}
        </p>
      ) : null}
      <div className="mt-3 flex justify-end gap-2">
        <Button disabled={busy} data-ui-target="welcome:continue" onClick={onSave}>
          Continue
        </Button>
      </div>
    </>
  );
}
