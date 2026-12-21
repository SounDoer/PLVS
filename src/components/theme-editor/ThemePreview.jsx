import { CHART_FILL_OPACITY } from "@/lib/chartFill.js";
import { useLayoutEffect, useMemo, useState } from "react";
import { Title as PreviewTitle, Description as PreviewDescription } from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { HoverTip } from "../HoverTip.jsx";
import { compileTheme } from "../../theme/compileTheme.js";
import { analyzeResolvedThemeVisuals } from "../../theme/themeVisualAnalysis.js";
import { Button } from "../ui/button.jsx";
import { Dialog, DialogContent } from "../ui/dialog.jsx";
import { LAYER_PRIORITY } from "../ui/layers.js";
import { ThemeVisualReview } from "./ThemeWarningSummary.jsx";
import { TabButton } from "../ui/tab-button.jsx";

function PreviewCard({ title, children }) {
  return (
    <section className="min-h-24 rounded-xs border border-border bg-card p-3 text-card-foreground">
      <div className="mb-2 text-[length:var(--ui-font-m)] font-semibold">{title}</div>
      {children}
    </section>
  );
}

function OverviewScene() {
  return (
    <div className="grid grid-cols-2 gap-3">
      <PreviewCard title="Surfaces">
        <div className="grid grid-cols-3 gap-1 text-[length:var(--ui-font-s)]">
          <div className="rounded-xs bg-card p-2">Panel</div>
          <div className="rounded-xs bg-popover p-2">Raised</div>
          <div className="rounded-xs bg-secondary p-2">Control</div>
          <div className="rounded-xs bg-muted p-2 text-muted-foreground">Muted</div>
        </div>
      </PreviewCard>
      <PreviewCard title="Text & Content">
        <p className="text-foreground">Primary value −14.2 LUFS</p>
        <p className="text-[length:var(--ui-font-m)] text-[color:var(--ui-text-annotation)]">
          Secondary label
        </p>
        <p className="text-[length:var(--ui-font-s)] text-muted-foreground">
          Tertiary description and metadata
        </p>
        <div className="mt-2 flex flex-wrap gap-1 text-[length:var(--ui-font-s)]">
          <span className="rounded-xs bg-primary px-2 py-1 text-primary-foreground">Accent</span>
          <span className="rounded-xs bg-[color:var(--ui-interface-success)] px-2 py-1 text-[color:var(--ui-content-on-success)]">
            Success
          </span>
          <span className="rounded-xs bg-[color:var(--ui-interface-warning)] px-2 py-1 text-[color:var(--ui-content-on-warning)]">
            Warning
          </span>
          <span className="rounded-xs bg-destructive px-2 py-1 text-destructive-foreground">
            Danger
          </span>
        </div>
      </PreviewCard>
      <PreviewCard title="Feedback & Transport">
        <div className="flex flex-col gap-1 text-[length:var(--ui-font-m)]">
          <span className="text-[color:var(--ui-feedback-success)]">Export complete</span>
          <span className="text-[color:var(--ui-feedback-warning)]">History truncated</span>
          <span className="text-[color:var(--ui-feedback-danger)]">Audio unavailable</span>
          <div className="mt-1 flex gap-2">
            <span className="text-[color:var(--ui-activity-live)]">● LIVE</span>
            <span className="text-[color:var(--ui-activity-snapshot)]">● SNAP</span>
          </div>
        </div>
      </PreviewCard>
      <PreviewCard title="Measurement Status">
        <div className="flex h-12 items-end gap-3">
          <span className="h-6 w-4 rounded-xs bg-[color:var(--ui-level-safe)]" />
          <span className="h-9 w-4 rounded-xs bg-[color:var(--ui-level-warning)]" />
          <span className="h-12 w-4 rounded-xs bg-[color:var(--ui-level-critical)]" />
          <div className="ml-2 flex flex-col text-[length:var(--ui-font-s)]">
            <span className="text-[color:var(--ui-stats-warning-value)]">−16.9 LUFS</span>
            <span className="text-[color:var(--ui-stats-critical-value)]">−0.2 dBTP</span>
          </div>
        </div>
      </PreviewCard>
      <PreviewCard title="Controls">
        <div className="flex flex-wrap gap-2">
          <Button>Primary</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="destructive">Delete</Button>
          <Button disabled>Disabled</Button>
          <Button variant="ghost" className="bg-ui-hover text-foreground">
            Selected
          </Button>
        </div>
      </PreviewCard>
    </div>
  );
}

function PreviewGrid({ color }) {
  return (
    <g stroke={color} strokeWidth="var(--ui-chart-guide-width)">
      <path vectorEffect="non-scaling-stroke" d="M40 0V48M80 0V48M120 0V48" />
      <path vectorEffect="non-scaling-stroke" d="M0 16H160M0 32H160" />
    </g>
  );
}

function Trace({ color, secondColor, gridColor, fillOpacity = 0 }) {
  const traces = [
    [secondColor, "M0 40 C30 32 40 18 62 30 S100 12 160 26"],
    [color, "M0 36 C25 35 28 8 48 22 S78 40 92 15 120 34 160 12"],
  ].filter(([ink]) => ink);
  return (
    <svg
      viewBox="0 0 160 48"
      className="h-12 w-full"
      aria-hidden="true"
      data-theme-preview-grid={gridColor ? "" : undefined}
    >
      {gridColor ? <PreviewGrid color={gridColor} /> : null}
      {traces.map(([ink, path], index) => (
        <g key={index}>
          <path d={`${path} L160 48H0Z`} fill={ink} fillOpacity={fillOpacity} />
          <path
            d={path}
            fill="none"
            stroke={ink}
            strokeWidth="var(--ui-chart-trace-width)"
            vectorEffect="non-scaling-stroke"
          />
        </g>
      ))}
    </svg>
  );
}

function ModulesScene({ intensityGradient, gridColors, resolved, history }) {
  const waveformRole = history ? "waveform.snapshot" : "waveform.trace";
  return (
    <div className="grid grid-cols-2 gap-3">
      <PreviewCard title="Level Meter">
        <div className="meter-gradient h-14 w-8 rounded-xs" />
      </PreviewCard>
      <PreviewCard title="Loudness">
        <Trace
          color="var(--ui-loudness-momentary)"
          secondColor="var(--ui-loudness-shortterm)"
          gridColor="var(--ui-loudness-grid)"
        />
      </PreviewCard>
      <PreviewCard title="Stats">
        <div className="grid grid-cols-2 text-[length:var(--ui-font-s)]">
          <span className="text-muted-foreground">Integrated</span>
          <span className="text-right text-[color:var(--ui-stats-warning-value)]">−16.9 LUFS</span>
          <span className="text-muted-foreground">TP Max</span>
          <span className="text-right text-[color:var(--ui-stats-critical-value)]">−0.2 dBTP</span>
        </div>
      </PreviewCard>
      <PreviewCard title="Vectorscope">
        <div
          data-theme-preview-guides=""
          className="relative mx-auto size-14 rounded-full border border-[color:var(--ui-vectorscope-guides-stroke)]"
        >
          <span className="absolute top-1/2 left-1/2 size-3 -translate-1/2 rounded-full bg-[color:var(--ui-vectorscope-trace)]" />
          <span className="absolute right-0 bottom-0 size-2 rounded-full bg-[color:var(--ui-vectorscope-correlation-warning)]" />
        </div>
      </PreviewCard>
      <PreviewCard title="Spectrum">
        <Trace
          color="var(--ui-spectrum-primary)"
          secondColor="var(--ui-spectrum-secondary)"
          gridColor="var(--ui-spectrum-grid)"
          fillOpacity={CHART_FILL_OPACITY}
        />
      </PreviewCard>
      <PreviewCard title="Spectrogram">
        <div
          className="relative h-12 overflow-hidden rounded-xs"
          style={{ background: intensityGradient }}
        >
          <svg
            data-theme-preview-grid=""
            viewBox="0 0 160 48"
            className="absolute inset-0 size-full"
            aria-hidden="true"
          >
            <PreviewGrid color={gridColors.spectrogram} />
          </svg>
        </div>
      </PreviewCard>
      <PreviewCard title="Waveform">
        <svg viewBox="0 0 160 48" className="h-12 w-full" aria-hidden="true">
          {[waveformRole].map((role) => (
            <g key={role} transform="translate(0 12)">
              <path
                d="M0 12L20 9L40 2L60 7L80 4L100 8L120 1L140 7L160 12L140 17L120 23L100 16L80 20L60 17L40 22L20 15Z"
                fill={resolved.roles[role]}
                fillOpacity={CHART_FILL_OPACITY}
                stroke={resolved.roles[role]}
                strokeWidth="var(--ui-chart-envelope-width)"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          ))}
        </svg>
      </PreviewCard>
      <PreviewCard title="Stereo Map">
        <Trace
          color={resolved.roles[history ? "stereoMap.primarySnapshot" : "stereoMap.primary"]}
          secondColor={
            resolved.roles[history ? "stereoMap.secondarySnapshot" : "stereoMap.secondary"]
          }
          gridColor={gridColors.stereoMap}
          fillOpacity={CHART_FILL_OPACITY}
        />
      </PreviewCard>
    </div>
  );
}

function Switches({ label, options, value, onSelect, disabled = false }) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex rounded-xs border border-border bg-muted p-1"
    >
      {options.map(([id, name]) => (
        <Button
          variant="ghost"
          type="button"
          key={id}
          role="tab"
          aria-selected={value === id}
          disabled={disabled}
          className="rounded-xs px-2 py-1 text-[length:var(--ui-font-m)] hover:bg-ui-hover aria-selected:bg-secondary aria-selected:font-semibold disabled:opacity-50"
          onClick={() => onSelect(id)}
        >
          {name}
        </Button>
      ))}
    </div>
  );
}

/** @param {{ original?: import("../../theme/themeSchema.js").ThemeDocument,memory?:any,draft: import("../../theme/themeSchema.js").ThemeDocument, onClose: (...args: any[]) => any, onJump?: (...args: any[]) => any }} props */
export function ThemePreview({ draft: current, original = current, memory = {}, onClose, onJump }) {
  const [page, setPage] = useState(memory.page ?? "overview");
  const [dataState, setDataState] = useState(memory.dataState ?? "live");
  const [version, setVersion] = useState(memory.version ?? "draft");
  const draft = version === "draft" ? current : original;
  useLayoutEffect(() => {
    Object.assign(memory, { page, dataState, version });
  }, [memory, page, dataState, version]);
  const resolved = useMemo(() => compileTheme(draft), [draft]);
  const visualWarnings = useMemo(() => analyzeResolvedThemeVisuals(resolved).warnings, [resolved]);
  const style = useMemo(() => ({ ...resolved.css, colorScheme: resolved.colorScheme }), [resolved]);
  const history = dataState === "snapshot";
  const intensityRole = history ? "history.intensity" : "palette.intensity.stops";
  const intensityGradient = `linear-gradient(to right, ${resolved.roles[intensityRole]
    .map((stop) => `${stop.color} ${stop.position * 100}%`)
    .join(", ")})`;
  const gridColors = {
    spectrogram: resolved.roles["spectrogram.grid"],
    stereoMap: resolved.roles["stereoMap.grid"],
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        dimmed={false}
        aria-label="Theme preview"
        size="custom"
        layer={LAYER_PRIORITY}
        className="theme-preview max-h-[90vh] w-[calc(100%-3rem)] max-w-3xl bg-background p-0 text-foreground"
        style={style}
      >
        <header className="flex items-center gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <PreviewTitle className="font-semibold">Theme Preview</PreviewTitle>
            <PreviewDescription className="sr-only">Compare Draft and Original</PreviewDescription>
          </div>
          <HoverTip tip="Close Theme Preview" align="end">
            <Button variant="ghost" size="icon" aria-label="Close theme preview" onClick={onClose}>
              <X />
            </Button>
          </HoverTip>
        </header>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1">
          <div role="tablist" aria-label="Theme preview scenes" className="flex">
            {[
              ["overview", "Overview"],
              ["modules", "Panels"],
              ["review", "Visual Review"],
            ].map(([id, label]) => (
              <TabButton
                key={id}
                selected={page === id}
                onClick={() => setPage(id)}
                className="py-2"
              >
                {label}
              </TabButton>
            ))}
          </div>
          <div className="flex gap-2">
            <Switches
              label="Preview version"
              options={[
                ["draft", "Draft"],
                ["original", "Original"],
              ]}
              value={version}
              onSelect={setVersion}
            />
            <Switches
              label="Preview data state"
              options={[
                ["live", "Live"],
                ["snapshot", "Snapshot"],
              ]}
              value={dataState}
              onSelect={setDataState}
              disabled={page === "review"}
            />
          </div>
        </div>
        <div
          key={page}
          data-history={history ? "" : undefined}
          data-ui-target="scroll:theme-preview"
          className="overflow-y-auto p-4"
        >
          {page === "overview" ? (
            <OverviewScene />
          ) : page === "modules" ? (
            <ModulesScene
              intensityGradient={intensityGradient}
              gridColors={gridColors}
              resolved={resolved}
              history={history}
            />
          ) : (
            <ThemeVisualReview
              warnings={visualWarnings}
              values={resolved.roles}
              overrides={draft.overrides}
              onJump={version === "draft" ? onJump : null}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
