import { useId, useLayoutEffect, useRef, useState } from "react";
import { SPECTRUM_FILL_TOP, SPECTRUM_FILL_BOTTOM } from "../../lib/chartFill.js";
import { useResolvedTheme } from "../../theme/useResolvedTheme.js";
import {
  useFrameData,
  usePanelPresentation,
  useHistoryData,
  usePanelInstanceData,
} from "../../workspace/AudioDataContext.jsx";
import { getPeakMeterChannelLabels } from "../../math/peakMeterChannelLabels.js";
import { spatialBalance } from "../../math/spatialBalance.js";
import { SnapshotEmptyState } from "./SnapshotEmptyState.jsx";
import { nearestTimestampIndex } from "../../lib/snapshotResolve.js";
import { rowAt } from "../../lib/historyRow.js";
import { SPATIAL_BAND_COUNT } from "../../lib/WaveformVisualHistorySlab.js";

// Same 1 kHz anchor as the analyser. Put the end bands at the
// logarithmic midpoints of their clipped 20 Hz and 20 kHz ranges.
const bandPositions = Array.from({ length: SPATIAL_BAND_COUNT }, (_, index) => {
  const edge = (offset) =>
    Math.log((1000 * 2 ** ((index - 16 + offset) / 3)) / 20) / Math.log(1000);
  return ((index === 0 ? 0 : edge(-0.5)) + (index === SPATIAL_BAND_COUNT - 1 ? 1 : edge(0.5))) / 2;
});

function bandProfile(bands, channelIndex, length) {
  if (length < 0.01) return "";
  const shapes = [];
  let edge = [];
  let previous = 0;
  for (let i = 0; i <= SPATIAL_BAND_COUNT; i++) {
    const x = i === SPATIAL_BAND_COUNT ? length : bandPositions[i] * length;
    const width =
      i === SPATIAL_BAND_COUNT
        ? 0
        : (Math.max(0, bands[channelIndex * SPATIAL_BAND_COUNT + i] - 1) / 254) * 1.35;
    if (width > 0) {
      if (!edge.length) edge.push([previous, 0]);
      edge.push([x, width]);
    } else if (edge.length) {
      const opposite = edge
        .slice(1)
        .reverse()
        .map(([px, py]) => [px, -py]);
      shapes.push("M" + [...edge, [x, 0], ...opposite].map((p) => p.join(",")).join(" L") + " Z");
      edge = [];
    }
    previous = x;
  }
  return shapes.join(" ");
}

function SpatialPlot({
  field,
  showAxes,
  elevated,
  energyCenters,
  snapshot,
  bands,
  layered,
  onSnapshot,
  onReturnToLive,
}) {
  const { roles } = useResolvedTheme();
  const [angle, setAngle] = useState(null);
  const drag = useRef(null);
  const lastRightUp = useRef(null);
  const plotId = useId();
  const mainColor = "var(--primary)";
  const upperColor = roles["core.secondaryData"];
  const [yaw, tilt] = layered ? [0, Math.PI / 2] : (angle ?? [0.28, 0.52]);
  const project = ([x, y, z], radius = 1) => {
    const depth = x * Math.sin(yaw) + z * Math.cos(yaw);
    return [
      50 + radius * 39 * (x * Math.cos(yaw) - z * Math.sin(yaw)),
      (elevated && !layered ? 60 : 50) -
        radius * 39 * (y * Math.cos(tilt) + depth * Math.sin(tilt)),
    ];
  };
  const centre = project([0, 0, 0]);
  const labelSvg = useRef(null);
  const [labelMetrics, setLabelMetrics] = useState({ size: 320, font: 12 });
  useLayoutEffect(() => {
    const svg = labelSvg.current;
    if (!svg || typeof ResizeObserver !== "function") return;
    const measure = () =>
      setLabelMetrics({
        size: svg.getBoundingClientRect().width || 320,
        font: parseFloat(getComputedStyle(svg).fontSize) || 12,
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  const labels = [];
  if (showAxes) {
    const em = (100 * labelMetrics.font) / labelMetrics.size;
    for (const ch of field.channels) {
      const [x, y] = project(ch.vector);
      const bedCenter = ch.upper && !layered ? project([0, Math.SQRT1_2, 0]) : centre;
      let angle = Math.atan2(y - bedCenter[1], x - bedCenter[0]);
      const distance = Math.hypot(x - bedCenter[0], y - bedCenter[1]);
      if (distance < 0.001) angle = -Math.PI / 2;
      const radius = (distance || 39) + em * 1.15;
      // Try nearby positions along the rim only when projected labels collide.
      let position;
      for (const step of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6]) {
        const a = angle + (step * em) / radius;
        const width = (ch.label.length * 0.65 + 0.25) * em;
        position = {
          label: ch.label,
          x: Math.max(width / 2, Math.min(100 - width / 2, bedCenter[0] + radius * Math.cos(a))),
          y: Math.max(em / 2, Math.min(100 - em / 2, bedCenter[1] + radius * Math.sin(a))),
          width,
        };
        if (
          labels.every(
            (other) =>
              Math.abs(other.x - position.x) >= (width + other.width) / 2 ||
              Math.abs(other.y - position.y) >= em * 1.1
          )
        )
          break;
      }
      labels.push(position);
    }
  }

  const separateCentre =
    field.channels.some((ch) => ch.label === "L") && field.channels.some((ch) => ch.label === "R")
      ? field.channels.find((ch) => ch.label === "C")
      : undefined;
  return (
    <div className="relative size-[min(100cqw,100cqh)]">
      <svg
        viewBox="0 0 100 100"
        className="h-full w-full touch-none"
        role="img"
        aria-label="spatial scope"
        onClick={(e) => {
          if (e.button === 0) onSnapshot();
        }}
        onDoubleClick={(e) => {
          if (e.button === 0) onReturnToLive();
        }}
        onContextMenu={(e) => {
          if (!layered) e.preventDefault();
        }}
        onPointerDown={(e) => {
          if (layered || e.button !== 2) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = [e.clientX, e.clientY, yaw, tilt];
        }}
        onPointerUp={(e) => {
          if (!drag.current || e.button !== 2) return;
          const [x, y] = drag.current;
          drag.current = null;
          const now = Date.now();
          if (Math.abs(e.clientX - x) > 4 || Math.abs(e.clientY - y) > 4)
            lastRightUp.current = null;
          else if (lastRightUp.current !== null && now - lastRightUp.current <= 400) {
            lastRightUp.current = null;
            setAngle(null);
          } else lastRightUp.current = now;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onPointerMove={(e) => {
          if (layered || !drag.current) return;
          const [x, y, startYaw, startTilt] = drag.current;
          setAngle([
            startYaw + ((e.clientX - x) * 0.4 * Math.PI) / 180,
            Math.min(
              Math.PI / 2,
              Math.max(0.12, startTilt - ((e.clientY - y) * 0.3 * Math.PI) / 180)
            ),
          ]);
        }}
      >
        {(elevated && !layered ? [0, Math.PI / 4] : [0]).map((el) => (
          <polygon
            key={el}
            fill="none"
            stroke={roles["data.grid"]}
            vectorEffect="non-scaling-stroke"
            points={Array.from({ length: 96 }, (_, i) => {
              const a = (i * Math.PI) / 48;
              return project([
                Math.cos(el) * Math.sin(a),
                Math.sin(el),
                Math.cos(el) * Math.cos(a),
              ]).join(",");
            }).join(" ")}
          />
        ))}
        {[false, true].map((upper) => {
          const group = field.channels.filter((ch) => ch.upper === upper);
          if (!group.length) return null;
          const stroke = upper ? upperColor : mainColor;
          const contour =
            separateCentre && !upper ? group.filter((ch) => ch !== separateCentre) : group;
          const points = contour.map((ch) => project(ch.vector, ch.radius).join(",")).join(" ");
          const gradientId = plotId + (upper ? "-upper-fill" : "-main-fill");
          const ink = upper
            ? snapshot
              ? "var(--ui-spectrum-secondary-snap)"
              : "var(--ui-spectrum-secondary)"
            : snapshot
              ? "var(--ui-spectrum-primary-snap)"
              : "var(--ui-spectrum-primary)";
          const clipId = plotId + (upper ? "-upper" : "-main");
          const clipToContour = contour.length >= 3;
          const lone =
            contour.length === 1 &&
            contour[0].radius > 0 &&
            project(contour[0].vector, contour[0].radius);
          return (
            <g key={String(upper)}>
              {bands && (
                <defs>
                  <linearGradient id={gradientId} x1="0%" x2="0%" y1="0%" y2="100%">
                    <stop offset="0%" stopColor={ink} stopOpacity={SPECTRUM_FILL_TOP} />
                    <stop offset="50%" stopColor={ink} stopOpacity={SPECTRUM_FILL_BOTTOM} />
                    <stop offset="100%" stopColor={ink} stopOpacity={SPECTRUM_FILL_TOP} />
                  </linearGradient>
                </defs>
              )}
              {clipToContour && (
                <defs>
                  <clipPath id={clipId}>
                    <polygon points={points} />
                  </clipPath>
                </defs>
              )}
              {group.map((ch) => {
                const [x, y] = project(ch.vector);
                return (
                  <g key={ch.label}>
                    <line
                      x1={centre[0]}
                      y1={centre[1]}
                      x2={x}
                      y2={y}
                      stroke={roles["data.grid"]}
                      strokeDasharray="3 3"
                      vectorEffect="non-scaling-stroke"
                    />
                    {ch.radius > 0 && (
                      <line
                        x1={centre[0]}
                        y1={centre[1]}
                        x2={clipToContour ? x : centre[0] + (x - centre[0]) * ch.radius}
                        y2={clipToContour ? y : centre[1] + (y - centre[1]) * ch.radius}
                        clipPath={clipToContour ? `url(#${clipId})` : undefined}
                        stroke={roles["data.grid"]}
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                  </g>
                );
              })}
              {bands &&
                group.map((ch) => {
                  const [x, y] = project(ch.vector);
                  const dx = x - centre[0];
                  const dy = y - centre[1];
                  const path = bandProfile(bands, ch.channelIndex, Math.hypot(dx, dy));
                  return (
                    path && (
                      <path
                        key={ch.label}
                        d={path}
                        transform={`translate(${centre[0]} ${centre[1]}) rotate(${(Math.atan2(dy, dx) * 180) / Math.PI})`}
                        fill={`url(#${gradientId})`}
                        stroke={ink}
                        strokeWidth="var(--ui-spectrum-stroke-width)"
                        strokeOpacity="0.5"
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    )
                  );
                })}
              {lone && (
                <circle
                  cx={lone[0]}
                  cy={lone[1]}
                  r="0.1"
                  stroke={stroke}
                  fill={stroke}
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {contour.length > 1 && (
                <polygon
                  points={points}
                  fill="none"
                  stroke={stroke}
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </g>
          );
        })}
      </svg>
      <svg
        ref={labelSvg}
        className="pointer-events-none absolute inset-0 size-full text-[length:var(--ui-fs-axis)]"
        aria-hidden="true"
      >
        {energyCenters &&
          field.centres.map((point, bed) => {
            if (!point) return null;
            const [x, y] = project(point);
            const color = bed ? upperColor : mainColor;
            return (
              <circle
                key={bed}
                cx={x + "%"}
                cy={y + "%"}
                r="3.25"
                fill={bed ? "none" : color}
                stroke={color}
                strokeWidth="1.5"
              />
            );
          })}
        {labels.map(({ label, x, y }) => (
          <text
            key={label}
            x={x + "%"}
            y={y + "%"}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="var(--ui-text-annotation)"
          >
            {label}
          </text>
        ))}
      </svg>
    </div>
  );
}

export function SpatialScopePanel() {
  const { displayAudio, peakLabelContext } = useFrameData();
  const { showAxes } = usePanelPresentation();
  const { panelControls } = usePanelInstanceData();
  const {
    visualWaveformHist,
    selectedMediaTimestampMs,
    selectedOffset,
    historyChartInteractive,
    totalSamples,
    captureCurrentSnapshot,
    setSelectedOffset,
  } = useHistoryData();
  const frequency = panelControls?.spatialScopeFrequencyBands === true;
  const rms = displayAudio?.rmsDb ?? [];
  if (!rms.length) return <SnapshotEmptyState message="No channel readings" />;
  const labels = getPeakMeterChannelLabels(rms.length, peakLabelContext);
  const layered = panelControls?.spatialScopeView !== "spatial";
  const field = spatialBalance(labels, rms, layered);
  if (!field) return <SnapshotEmptyState message="Speaker directions unavailable" />;
  const index = !frequency
    ? -1
    : Number.isFinite(selectedMediaTimestampMs)
      ? nearestTimestampIndex(visualWaveformHist, selectedMediaTimestampMs)
      : (visualWaveformHist?.length ?? 0) - 1;
  const data = index < 0 ? null : rowAt(visualWaveformHist, index)?.spatialBands;
  const bands = data?.length === rms.length * SPATIAL_BAND_COUNT ? data : null;
  const elevated = field.channels.some((ch) => ch.upper);
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 items-center justify-center [container-type:size]">
        <SpatialPlot
          layered={layered}
          snapshot={selectedOffset >= 0}
          energyCenters={panelControls?.spatialScopeEnergyCenters === true}
          onSnapshot={() => {
            if (historyChartInteractive && totalSamples > 0) captureCurrentSnapshot?.();
          }}
          onReturnToLive={() => {
            if (historyChartInteractive) setSelectedOffset?.(-1);
          }}
          bands={bands}
          key={labels.join(":")}
          field={field}
          elevated={elevated}
          showAxes={showAxes}
        />
      </div>
      <div className="flex items-center justify-center gap-2">
        <span className="text-center text-[length:var(--ui-fs-axis)] text-muted-foreground">
          {frequency && !bands
            ? "No frequency data at this time"
            : showAxes
              ? frequency
                ? "−60 → 0 dBFS · 20 Hz → 20 kHz"
                : "−60 → 0 dBFS"
              : ""}
        </span>
        {field.lfe !== undefined && (
          <span className="text-center text-[length:var(--ui-fs-axis)] text-muted-foreground">
            LFE {Number.isFinite(field.lfe) ? field.lfe.toFixed(1) + " dBFS" : "—"}
          </span>
        )}
      </div>
    </div>
  );
}
