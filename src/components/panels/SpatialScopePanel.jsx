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
import {
  SPATIAL_PLOT_RADIUS as PLOT_RADIUS,
  spatialScopeLabels,
  spatialScopeScene,
} from "../../math/spatialScopeScene.js";
import { SnapshotEmptyState } from "./SnapshotEmptyState.jsx";
import { nearestTimestampIndex } from "../../lib/snapshotResolve.js";
import { rowAt } from "../../lib/historyRow.js";
import { SPATIAL_BAND_COUNT } from "../../lib/WaveformVisualHistorySlab.js";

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
  scene,
  channelLabels,
  showAxes,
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
  const { centre } = scene;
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
  const labels = showAxes
    ? spatialScopeLabels(scene, channelLabels, (100 * labelMetrics.font) / labelMetrics.size)
    : [];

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
        {scene.rings.map((ring, index) => (
          <polygon
            key={index}
            fill="none"
            stroke={roles["data.grid"]}
            vectorEffect="non-scaling-stroke"
            points={ring.map((point) => point.join(",")).join(" ")}
          />
        ))}
        {scene.beds.map((bed, bedIndex) => {
          if (!bed) return null;
          const upper = bedIndex === 1;
          const group = bed.channels;
          const stroke = upper ? upperColor : mainColor;
          const vertices = bed.hull;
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
                const [x, y] = ch.end;
                const [tipX, tipY] = ch.tip;
                return (
                  <g key={ch.channelIndex}>
                    <line
                      x1={tipX}
                      y1={tipY}
                      x2={x}
                      y2={y}
                      stroke={roles["data.grid"]}
                      strokeDasharray="3 3"
                      strokeDashoffset={ch.radius > 0 ? 3 : 0}
                      vectorEffect="non-scaling-stroke"
                    />
                    {ch.radius > 0 && (
                      <line
                        x1={centre[0]}
                        y1={centre[1]}
                        x2={tipX}
                        y2={tipY}
                        stroke={roles["data.grid"]}
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                  </g>
                );
              })}
              {bands &&
                group.map((ch) => {
                  const [x, y] = ch.end;
                  const dx = x - centre[0];
                  const dy = y - centre[1];
                  const length = Math.hypot(dx, dy);
                  const path = length >= 0.01 ? profiles[ch.channelIndex] : "";
                  return (
                    path && (
                      <path
                        key={ch.channelIndex}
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
          scene.centres.map((point, bed) => {
            if (!point) return null;
            const [x, y] = point;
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
        {labels.map(({ channelIndex, label, x, y }) => (
          <text
            key={channelIndex}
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
  const directions =
    peakLabelContext?.spatialDirectionLabels?.length === rms.length
      ? peakLabelContext.spatialDirectionLabels
      : labels;
  const layered = panelControls?.spatialScopeView !== "spatial";
  const scene = spatialScopeScene({
    directions,
    rmsDb: rms,
    layered,
    azimuthDeg:
      panelControls?.spatialScopeAzimuthDeg ?? DEFAULT_PANEL_CONTROLS.spatialScopeAzimuthDeg,
    elevationDeg:
      panelControls?.spatialScopeElevationDeg ?? DEFAULT_PANEL_CONTROLS.spatialScopeElevationDeg,
  });
  if (!scene) return <SnapshotEmptyState message="Speaker directions unavailable" />;
  const index = !frequency
    ? -1
    : Number.isFinite(selectedMediaTimestampMs)
      ? nearestTimestampIndex(visualWaveformHist, selectedMediaTimestampMs)
      : (visualWaveformHist?.length ?? 0) - 1;
  const data = index < 0 ? null : rowAt(visualWaveformHist, index)?.spatialBands;
  const bands = data?.length === rms.length * SPATIAL_BAND_COUNT ? data : null;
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
          key={directions.join(":")}
          channelLabels={labels}
          scene={scene}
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
