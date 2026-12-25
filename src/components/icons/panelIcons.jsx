/**
 * Custom domain iconography for PLVS's nine metering panels.
 *
 * Visual contract (harmonized with `lucide-react` and `docs/design-system/components.md`):
 * - 24x24 logical canvas (`viewBox="0 0 24 24"`)
 * - Uniform single-tone `currentColor` (no mixed stroke opacities)
 * - `strokeWidth={2}`, `strokeLinecap="round"`, `strokeLinejoin="round"`
 * - Sizing is supplied by the caller (`size-[1em]`, `size-[1.25em]`, or `--ui-icon`).
 */

/**
 * @typedef {import("react").SVGProps<SVGSVGElement>} PanelIconProps
 */

/**
 * @param {PanelIconProps & { name: string, children: import("react").ReactNode }} props
 */
function PanelIconBase({ name, strokeWidth = 2, children, ...props }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-panel-icon={name}
      {...props}
    >
      {children}
    </svg>
  );
}

/**
 * Segmented dual-channel LED level bars with floating peak-hold segment.
 * @param {PanelIconProps} props
 */
export function LevelMeterIcon(props) {
  return (
    <PanelIconBase name="levelMeter" {...props}>
      <path d="M 4 19 H 9.5" />
      <path d="M 4 14.5 H 9.5" />
      <path d="M 4 10 H 9.5" />
      <path d="M 14.5 19 H 20" />
      <path d="M 14.5 14.5 H 20" />
      <path d="M 14.5 10 H 20" />
      <path d="M 14.5 5 H 20" />
    </PanelIconBase>
  );
}

/**
 * Dashed LUFS target reference line above a rolling loudness history trajectory.
 * @param {PanelIconProps} props
 */
export function LoudnessIcon(props) {
  return (
    <PanelIconBase name="loudness" {...props}>
      <path d="M 3 6 H 6" />
      <path d="M 10.5 6 H 13.5" />
      <path d="M 18 6 H 21" />
      <path d="M 3 18 L 7.5 14.5 L 11 16 L 15.5 10 H 21" />
    </PanelIconBase>
  );
}

/**
 * Framed tabular numeric readout rows for loudness and peak metrics.
 * @param {PanelIconProps} props
 */
export function StatsIcon(props) {
  return (
    <PanelIconBase name="stats" {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M 7 9.5 H 8.5" />
      <path d="M 12.5 9.5 H 17" />
      <path d="M 7 14.5 H 9.5" />
      <path d="M 13.5 14.5 H 17" />
    </PanelIconBase>
  );
}

/**
 * 45-degree stereo phase diamond enclosing a vertical Lissajous phase oval.
 * @param {PanelIconProps} props
 */
export function VectorscopeIcon(props) {
  return (
    <PanelIconBase name="vectorscope" {...props}>
      <path d="M 12 2.5 L 21.5 12 L 12 21.5 L 2.5 12 Z" />
      <ellipse cx="12" cy="12" rx="2.8" ry="6" />
    </PanelIconBase>
  );
}

/**
 * Smooth FFT frequency-response contour above a grounded frequency axis.
 * @param {PanelIconProps} props
 */
export function SpectrumIcon(props) {
  return (
    <PanelIconBase name="spectrum" {...props}>
      <path d="M 3 19 H 21" />
      <path d="M 3 15 C 5.5 15, 6.5 5.5, 9.5 5.5 C 12.2 5.5, 12.8 13.5, 15.2 12 C 17.2 10.8, 18.5 14.5, 21 14.5" />
    </PanelIconBase>
  );
}

/**
 * Cascading three-ridge time-frequency spectrogram waterfall.
 * @param {PanelIconProps} props
 */
export function SpectrogramIcon(props) {
  return (
    <PanelIconBase name="spectrogram" {...props}>
      <path d="M 3 8 C 6 8, 7 4.5, 9.5 4.5 C 12 4.5, 13 8, 21 8" />
      <path d="M 3 13.5 C 8 13.5, 9.5 10, 12 10 C 14.5 10, 15.5 13.5, 21 13.5" />
      <path d="M 3 19 C 11 19, 12.5 15.5, 15 15.5 C 17.5 15.5, 18.5 19, 21 19" />
    </PanelIconBase>
  );
}

/**
 * Centerline-free bipolar time-domain amplitude envelope.
 * @param {PanelIconProps} props
 */
export function WaveformIcon(props) {
  return (
    <PanelIconBase name="waveform" {...props}>
      <path d="M 4 10.5 V 13.5" />
      <path d="M 8 8.5 V 15.5" />
      <path d="M 12 4.5 V 19.5" />
      <path d="M 16 6.5 V 17.5" />
      <path d="M 20 9.5 V 14.5" />
    </PanelIconBase>
  );
}

/**
 * Vertical center mono spine with horizontal L/R stereo width spread across frequency bands.
 * @param {PanelIconProps} props
 */
export function StereoMapIcon(props) {
  return (
    <PanelIconBase name="stereo-map" {...props}>
      <path d="M 12 3.5 V 20.5" />
      <path d="M 8 7.5 H 16" />
      <path d="M 4 12 H 20" />
      <path d="M 6.5 16.5 H 17.5" />
    </PanelIconBase>
  );
}

/**
 * Pentagonal multichannel surround field with center-to-front speaker spokes.
 * @param {PanelIconProps} props
 */
export function SpatialScopeIcon(props) {
  return (
    <PanelIconBase name="spatial-scope" {...props}>
      <path d="M 12 3 L 20.5 9.2 L 17.2 19.5 H 6.8 L 3.5 9.2 Z" />
      <path d="M 12 12 V 3" />
      <path d="M 12 12 L 20.5 9.2" />
      <path d="M 12 12 L 3.5 9.2" />
    </PanelIconBase>
  );
}

export const PANEL_ICONS = Object.freeze({
  levelMeter: LevelMeterIcon,
  loudness: LoudnessIcon,
  stats: StatsIcon,
  vectorscope: VectorscopeIcon,
  spectrum: SpectrumIcon,
  spectrogram: SpectrogramIcon,
  waveform: WaveformIcon,
  "stereo-map": StereoMapIcon,
  "spatial-scope": SpatialScopeIcon,
});
