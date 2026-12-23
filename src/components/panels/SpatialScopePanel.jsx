import { usePanelSnapshotHistory } from "../../hooks/usePanelSnapshotHistory.js";
import {
  spatialBandNotice,
  SPATIAL_SCOPE_NO_READINGS,
  SPATIAL_SCOPE_NO_DIRECTIONS,
} from "../../lib/panelEmptyMessages.js";
import { PanelNotice } from "./PanelNotice.jsx";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_PANEL_CONTROLS, normalizePanelControls } from "../../lib/panelControls.js";
import { CHART_FILL_OPACITY } from "../../lib/chartFill.js";
import { useResolvedTheme } from "../../theme/useResolvedTheme.js";
import {
  useFrameData,
  usePanelPresentation,
  usePanelInstanceData,
} from "../../workspace/AudioDataContext.jsx";
import { getPeakMeterChannelLabels } from "../../math/peakMeterChannelLabels.js";
import {
  SPATIAL_BAND_POSITIONS,
  spatialBandWidth,
  spatialScopeBandRow,
  spatialScopeLabels,
  spatialScopeScene,
} from "../../math/spatialScopeScene.js";
import { SnapshotEmptyState } from "./SnapshotEmptyState.jsx";
import { SPATIAL_BAND_COUNT } from "../../lib/WaveformVisualHistorySlab.js";

function bandProfile(bands, channelIndex, plotRadius, bandHalfWidth) {
  const shapes = [];
  let edge = [];
  let previous = 0;
  for (let i = 0; i <= SPATIAL_BAND_COUNT; i++) {
    const x = i === SPATIAL_BAND_COUNT ? plotRadius : SPATIAL_BAND_POSITIONS[i] * plotRadius;
    const width =
      i === SPATIAL_BAND_COUNT
        ? 0
        : spatialBandWidth(bands[channelIndex * SPATIAL_BAND_COUNT + i]) * bandHalfWidth;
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
  const { centre, plotRadius, bandHalfWidth } = scene;
  const profiles = useMemo(() => {
    if (!count) return [];
    const row = Array.isArray(source) ? source : new Uint8Array(source, offset, count);
    return Array.from({ length: count / SPATIAL_BAND_COUNT }, (_, ch) =>
      bandProfile(row, ch, plotRadius, bandHalfWidth)
    );
  }, [source, offset, count, plotRadius, bandHalfWidth]);
  const mainColor = snapshot ? "var(--ui-spectrum-primary-snap)" : "var(--primary)";
  const upperColor = snapshot ? "var(--ui-spectrum-secondary-snap)" : roles["core.secondaryData"];
  const labelSvg = useRef(null);
  const fontProbe = useRef(null);
  const [labelMetrics, setLabelMetrics] = useState(null);
  const names = JSON.stringify(channelLabels);
  useLayoutEffect(() => {
    const svg = labelSvg.current;
    const probe = fontProbe.current;
    if (!svg || !probe || typeof ResizeObserver !== "function") return;
    const measure = () => {
      const font = parseFloat(getComputedStyle(svg).fontSize);
      setLabelMetrics({
        size: svg.getBoundingClientRect().width,
        font,
        height: font,
        widths: Array.from(probe.children, (el) => Math.ceil(el.getBoundingClientRect().width)),
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    for (const el of probe.children) observer.observe(el);
    return () => observer.disconnect();
  }, [names]);
  const labels = showAxes
    ? spatialScopeLabels(
        scene,
        channelLabels,
        labelMetrics ?? {
          size: 320,
          font: 12,
          height: 12,
          widths: channelLabels.map((name) => name.length * 12 * 0.65),
        }
      )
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
            strokeWidth="var(--ui-chart-guide-width)"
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
                      strokeWidth="var(--ui-chart-guide-width)"
                      strokeDasharray="var(--ui-chart-dash)"
                      strokeDashoffset={ch.radius > 0 ? "var(--ui-chart-dash-length)" : 0}
                      vectorEffect="non-scaling-stroke"
                    />
                    {ch.radius > 0 && (
                      <line
                        x1={centre[0]}
                        y1={centre[1]}
                        x2={tipX}
                        y2={tipY}
                        stroke={roles["data.grid"]}
                        strokeWidth="var(--ui-chart-guide-width)"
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
                        transform={`translate(${centre[0]} ${centre[1]}) rotate(${(Math.atan2(dy, dx) * 180) / Math.PI}) scale(${length / plotRadius} 1)`}
                        fill={ink}
                        fillOpacity={CHART_FILL_OPACITY}
                        stroke="none"
                      />
                    )
                  );
                })}
              {vertices.length === 2 && (
                <line
                  x1={vertices[0][0]}
                  y1={vertices[0][1]}
                  x2={vertices[1][0]}
                  y2={vertices[1][1]}
                  stroke={stroke}
                  strokeWidth="var(--ui-chart-trace-width)"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {vertices.length >= 3 && (
                <polygon
                  points={points}
                  fill="none"
                  stroke={stroke}
                  strokeWidth="var(--ui-chart-trace-width)"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </g>
          );
        })}
      </svg>
      {/* Measure even suppressed names so a font swap can restore the entire group. */}
      <span
        ref={fontProbe}
        aria-hidden
        className="pointer-events-none invisible absolute inset-0 overflow-hidden text-[length:var(--ui-font-s)]"
      >
        {channelLabels.map((name, index) => (
          <span
            key={index}
            data-glyph={name}
            className="block h-[1em] w-max whitespace-nowrap before:content-[attr(data-glyph)]"
          />
        ))}
      </span>
      <svg
        ref={labelSvg}
        className="pointer-events-none absolute inset-0 size-full select-none text-[length:var(--ui-font-s)]"
        aria-hidden="true"
      >
        {scene.beds.map((bed, index) => {
          if (bed?.hull.length !== 1) return null;
          const [x, y] = bed.hull[0];
          return (
            <circle
              key={index}
              cx={x + "%"}
              cy={y + "%"}
              r="1"
              fill={index ? upperColor : mainColor}
            />
          );
        })}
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
                strokeWidth="var(--ui-chart-trace-width)"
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
  const { panelControls, onPanelControlsChange, panelVisible } = usePanelInstanceData();
  const {
    panelNotice,
    running,
    sourceMode,
    visualWaveformHist,
    selectedMediaTimestampMs,
    visualTimestampMs,
    selectedOffset,
    historyChartInteractive,
    totalSamples,
    captureCurrentSnapshot,
    setSelectedOffset,
  } = usePanelSnapshotHistory();
  if (panelVisible === false) return null;
  const frequency = panelControls?.spatialScopeFrequencyBands === true;
  const rms = displayAudio?.rmsDb ?? [];
  if (!rms.length)
    return panelNotice ? (
      <PanelNotice>{panelNotice}</PanelNotice>
    ) : (
      <SnapshotEmptyState message={SPATIAL_SCOPE_NO_READINGS} />
    );
  const labels = getPeakMeterChannelLabels(rms.length, peakLabelContext);
  const directions =
    peakLabelContext?.spatialDirectionLabels?.length === rms.length
      ? peakLabelContext.spatialDirectionLabels
      : labels;
  const layered = panelControls?.spatialScopeView !== "spatial";
  const scene = spatialScopeScene({
    showAxes,
    directions,
    rmsDb: rms,
    layered,
    azimuthDeg:
      panelControls?.spatialScopeAzimuthDeg ?? DEFAULT_PANEL_CONTROLS.spatialScopeAzimuthDeg,
    elevationDeg:
      panelControls?.spatialScopeElevationDeg ?? DEFAULT_PANEL_CONTROLS.spatialScopeElevationDeg,
  });
  if (!scene)
    return panelNotice ? (
      <PanelNotice>{panelNotice}</PanelNotice>
    ) : (
      <SnapshotEmptyState message={SPATIAL_SCOPE_NO_DIRECTIONS} />
    );
  const bands = frequency
    ? spatialScopeBandRow(
        visualWaveformHist,
        visualTimestampMs ?? selectedMediaTimestampMs,
        rms.length
      )
    : null;
  const liveElapsedMs =
    sourceMode === "live" && running && selectedOffset < 0 ? displayAudio?.frameElapsedMs : null;
  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col">
      <PanelNotice unavailable={spatialBandNotice(frequency, bands, liveElapsedMs)}>
        {panelNotice}
      </PanelNotice>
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
    </div>
  );
}
