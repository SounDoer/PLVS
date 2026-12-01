import { useId, useRef, useState } from "react";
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

function SpatialPlot({ field, showAxes, elevated, frequency, bands, layered }) {
  const { roles } = useResolvedTheme();
  const [angle, setAngle] = useState(null);
  const drag = useRef(null);
  const plotId = useId();
  const mainColor = frequency ? roles["core.primaryData"] : "var(--primary)";
  const upperColor = roles["core.secondaryData"];
  const [yaw, tilt] = layered
    ? [0, Math.PI / 2]
    : (angle ?? (elevated ? [0.28, 0.52] : [0, Math.PI / 2]));
  const project = ([x, y, z], radius = 1) => {
    const depth = x * Math.sin(yaw) + z * Math.cos(yaw);
    return [
      50 + radius * 39 * (x * Math.cos(yaw) - z * Math.sin(yaw)),
      (elevated && !layered ? 60 : 50) -
        radius * 39 * (y * Math.cos(tilt) + depth * Math.sin(tilt)),
    ];
  };
  const centre = project([0, 0, 0]);

  const separateCentre =
    !frequency &&
    field.channels.some((ch) => ch.label === "L") &&
    field.channels.some((ch) => ch.label === "R")
      ? field.channels.find((ch) => ch.label === "C")
      : undefined;
  return (
    <div className="relative size-[min(100cqw,100cqh)]">
      <svg
        viewBox="0 0 100 100"
        className="h-full w-full touch-none"
        role="img"
        aria-label={frequency ? "spatial scope frequency" : "spatial scope balance"}
        onDoubleClick={() => {
          if (!layered) setAngle(null);
        }}
        onPointerDown={(e) => {
          if (layered || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = [e.clientX, e.clientY, yaw, tilt];
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onPointerMove={(e) => {
          if (layered || !drag.current) return;
          const [x, y, startYaw, startTilt] = drag.current;
          setAngle([
            startYaw + (e.clientX - x) * 0.009,
            Math.min(Math.PI / 2, Math.max(0.12, startTilt + (e.clientY - y) * 0.009)),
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
          const points = frequency
            ? ""
            : contour.map((ch) => project(ch.vector, ch.radius).join(",")).join(" ");
          const clipId = plotId + (upper ? "-upper" : "-main");
          const clipToContour = !frequency && contour.length >= 3;
          const lone =
            contour.length === 1 &&
            contour[0].radius > 0 &&
            project(contour[0].vector, contour[0].radius);
          return (
            <g key={String(upper)}>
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
                      strokeDasharray={frequency ? undefined : "3 3"}
                      vectorEffect="non-scaling-stroke"
                    />
                    {!frequency && ch.radius > 0 && (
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
                    {frequency &&
                      Array.from({ length: SPATIAL_BAND_COUNT }, (_, i) => {
                        const code = bands?.[ch.channelIndex * SPATIAL_BAND_COUNT + i];
                        if (!code || code <= 1) return null;
                        const [x1, y1] = project(ch.vector, (i + 0.12) / SPATIAL_BAND_COUNT);
                        const [x2, y2] = project(ch.vector, (i + 0.95) / SPATIAL_BAND_COUNT);
                        return (
                          <line
                            key={i}
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            stroke={stroke}
                            strokeOpacity={(code - 1) / 254}
                            strokeWidth="5"
                            vectorEffect="non-scaling-stroke"
                          />
                        );
                      })}
                  </g>
                );
              })}
              {!frequency && lone && (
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
              {!frequency && contour.length > 1 && (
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
        className="pointer-events-none absolute inset-0 size-full text-[length:var(--ui-fs-axis)]"
        aria-hidden="true"
      >
        {!frequency &&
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
        {showAxes &&
          field.channels.map((ch) => {
            const [x, y] = project(ch.vector, layered && ch.upper ? 0.93 : 1.12);
            return (
              <text
                key={ch.label}
                x={x + "%"}
                y={y + "%"}
                textAnchor="middle"
                dominantBaseline="middle"
                fill={
                  layered && ch.upper ? roles["core.secondaryData"] : "var(--ui-text-annotation)"
                }
              >
                {ch.label}
              </text>
            );
          })}
      </svg>
    </div>
  );
}

export function SpatialScopePanel() {
  const { displayAudio, peakLabelContext } = useFrameData();
  const { showAxes } = usePanelPresentation();
  const { panelControls } = usePanelInstanceData();
  const { visualWaveformHist, selectedMediaTimestampMs } = useHistoryData();
  const frequency = panelControls?.spatialScopeMode === "frequency";
  const rms = displayAudio?.rmsDb ?? [];
  if (!rms.length) return <SnapshotEmptyState message="No channel readings" />;
  const labels = getPeakMeterChannelLabels(rms.length, peakLabelContext);
  const layered = !frequency && panelControls?.spatialScopeView !== "spatial";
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
          frequency={frequency}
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
                ? "20 Hz → 20 kHz"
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
