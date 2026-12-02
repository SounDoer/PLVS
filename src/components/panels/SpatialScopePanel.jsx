import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../../lib/panelControls.js";
import { SPECTRUM_FILL_TOP } from "../../lib/chartFill.js";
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

const PLOT_RADIUS = 39;
const MAX_BAND_HALF_WIDTH = PLOT_RADIUS * 0.09;

// Stored band levels span -84..0 dBFS in codes 1..255. Use the analyser's
// rounding to identify the code for the fixed display ceiling of -12 dBFS.
const BAND_FULL_WIDTH_CODE = 1 + Math.round(((-12 + 84) / 84) * 254);

// Same 1 kHz anchor as the analyser. Put the end bands at the
// logarithmic midpoints of their clipped 20 Hz and 20 kHz ranges.
const bandPositions = Array.from({ length: SPATIAL_BAND_COUNT }, (_, index) => {
  const edge = (offset) =>
    Math.log((1000 * 2 ** ((index - 16 + offset) / 3)) / 20) / Math.log(1000);
  return ((index === 0 ? 0 : edge(-0.5)) + (index === SPATIAL_BAND_COUNT - 1 ? 1 : edge(0.5))) / 2;
});

function bandProfile(bands, channelIndex) {
  const shapes = [];
  let edge = [];
  let previous = 0;
  for (let i = 0; i <= SPATIAL_BAND_COUNT; i++) {
    const x = i === SPATIAL_BAND_COUNT ? PLOT_RADIUS : bandPositions[i] * PLOT_RADIUS;
    const width =
      i === SPATIAL_BAND_COUNT
        ? 0
        : Math.min(
            1,
            Math.max(0, bands[channelIndex * SPATIAL_BAND_COUNT + i] - 1) /
              (BAND_FULL_WIDTH_CODE - 1)
          ) * MAX_BAND_HALF_WIDTH;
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
  azimuthDeg,
  elevationDeg,
  onCameraChange,
  onSnapshot,
  onReturnToLive,
}) {
  const { roles } = useResolvedTheme();
  const drag = useRef(null);
  const lastRightUp = useRef(null);
  // A slab read returns a new view over the same immutable row. Keep only the
  // current row's geometry as the camera moves or a live level changes.
  const source = bands instanceof Uint8Array ? bands.buffer : bands;
  const offset = bands?.byteOffset ?? 0;
  const count = bands?.length ?? 0;
  const profiles = useMemo(() => {
    if (!count) return [];
    const row = Array.isArray(source) ? source : new Uint8Array(source, offset, count);
    return Array.from({ length: count / SPATIAL_BAND_COUNT }, (_, ch) => bandProfile(row, ch));
  }, [source, offset, count]);
  const mainColor = snapshot ? "var(--ui-spectrum-primary-snap)" : "var(--primary)";
  const upperColor = snapshot ? "var(--ui-spectrum-secondary-snap)" : roles["core.secondaryData"];
  const yaw = layered ? 0 : (azimuthDeg * Math.PI) / 180;
  const tilt = layered ? Math.PI / 2 : (elevationDeg * Math.PI) / 180;
  const project = ([x, y, z], radius = 1) => {
    const depth = x * Math.sin(yaw) + z * Math.cos(yaw);
    return [
      50 + radius * PLOT_RADIUS * (x * Math.cos(yaw) - z * Math.sin(yaw)),
      (elevated && !layered ? 60 : 50) -
        radius * PLOT_RADIUS * (y * Math.cos(tilt) + depth * Math.sin(tilt)),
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
      const radius = (distance || PLOT_RADIUS) + em;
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
          drag.current = [e.clientX, e.clientY, azimuthDeg, elevationDeg];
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
            onCameraChange(
              DEFAULT_PANEL_CONTROLS.spatialScopeAzimuthDeg,
              DEFAULT_PANEL_CONTROLS.spatialScopeElevationDeg
            );
          } else lastRightUp.current = now;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onPointerMove={(e) => {
          if (layered || !drag.current) return;
          const [x, y, startYaw, startTilt] = drag.current;
          onCameraChange(startYaw + (e.clientX - x) * 0.4, startTilt - (e.clientY - y) * 0.3);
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
          const active = group.filter((ch) => ch.radius > 0);
          const stereo = group.length === 2 && group[0].label === "L" && group[1].label === "R";
          const hasFrontEdge =
            active.some((ch) => ch.label === "L") && active.some((ch) => ch.label === "R");
          const contour = hasFrontEdge ? active.filter((ch) => ch.label !== "C") : active;
          const vertices = contour.map((ch) => project(ch.vector, ch.radius));
          if (stereo && vertices.length) vertices.push(centre);
          // When C sits behind the front edge, end its solid spoke at that edge.
          // Intersect in speaker space so rotating the camera cannot change the result.
          let centreSpokeRadius;
          if (hasFrontEdge && active.some((ch) => ch.label === "C")) {
            const left = contour.findLast((ch) => ch.azimuth < 0);
            const right = contour.find((ch) => ch.azimuth > 0);
            const lx = left.vector[0] * left.radius;
            const rx = right.vector[0] * right.radius;
            centreSpokeRadius =
              (rx * left.vector[2] * left.radius - lx * right.vector[2] * right.radius) / (rx - lx);
          }
          const points = vertices.map((point) => point.join(",")).join(" ");
          const ink = snapshot
            ? stroke
            : upper
              ? "var(--ui-spectrum-secondary)"
              : "var(--ui-spectrum-primary)";
          const lone = vertices.length === 1 && vertices[0];
          return (
            <g key={String(upper)}>
              {group.map((ch) => {
                const [x, y] = project(ch.vector);
                const radius = ch.label === "C" ? (centreSpokeRadius ?? ch.radius) : ch.radius;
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
                        x2={centre[0] + (x - centre[0]) * radius}
                        y2={centre[1] + (y - centre[1]) * radius}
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
                  const length = Math.hypot(dx, dy);
                  const path = length >= 0.01 ? profiles[ch.channelIndex] : "";
                  return (
                    path && (
                      <path
                        key={ch.label}
                        d={path}
                        transform={`translate(${centre[0]} ${centre[1]}) rotate(${(Math.atan2(dy, dx) * 180) / Math.PI}) scale(${length / PLOT_RADIUS} 1)`}
                        fill={ink}
                        fillOpacity={SPECTRUM_FILL_TOP}
                        stroke="none"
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
              {vertices.length === 2 && (
                <line
                  x1={vertices[0][0]}
                  y1={vertices[0][1]}
                  x2={vertices[1][0]}
                  y2={vertices[1][1]}
                  stroke={stroke}
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {vertices.length >= 3 && (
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
  const { panelControls, onPanelControlsChange } = usePanelInstanceData();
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
          azimuthDeg={
            panelControls?.spatialScopeAzimuthDeg ?? DEFAULT_PANEL_CONTROLS.spatialScopeAzimuthDeg
          }
          elevationDeg={
            panelControls?.spatialScopeElevationDeg ??
            DEFAULT_PANEL_CONTROLS.spatialScopeElevationDeg
          }
          onCameraChange={(spatialScopeAzimuthDeg, spatialScopeElevationDeg) =>
            onPanelControlsChange?.(
              normalizePanelControls({
                ...panelControls,
                spatialScopeAzimuthDeg,
                spatialScopeElevationDeg,
              })
            )
          }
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
      {frequency && !bands && (
        <div className="text-center text-[length:var(--ui-fs-axis)] text-muted-foreground">
          No frequency data at this time
        </div>
      )}
    </div>
  );
}
