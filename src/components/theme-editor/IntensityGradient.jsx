import { Button } from "@/components/ui/button";
import { useContext, useRef, useState, useLayoutEffect } from "react";
import { Trash2 } from "lucide-react";
import { AddButton } from "../AddButton.jsx";
import { IconButton } from "../IconButton.jsx";
import { ColorControl } from "../ColorControl.jsx";
import { ThemeEditingContext } from "./ThemeEditingContext.js";
import { mixOpaqueColors } from "../../theme/colorMix.js";

function interiorPercent(left, right, requested) {
  const min = Math.ceil(left * 100 - 1e-8) + 1;
  const max = Math.floor(right * 100 + 1e-8) - 1;
  return max < min ? null : Math.max(min, Math.min(max, Math.round(requested)));
}

function insertion(stops, percent) {
  let best = null;
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1],
      b = stops[i];
    if (percent != null && (percent <= 100 * a.position || percent >= 100 * b.position)) continue;
    const gap = b.position - a.position;
    const pct = interiorPercent(a.position, b.position, percent ?? (a.position + b.position) * 50);
    if (pct == null || (best && gap <= best.gap)) continue;
    const position = pct / 100;
    const color = mixOpaqueColors(a.color, b.color, (position - a.position) / gap);
    best = { index: i, gap, stop: { position, color } };
  }
  return best;
}

function lanesFor(stops, width) {
  const ends = [];
  return stops.map(({ position }) => {
    const x = position * width;
    const available = ends.findIndex((end) => end <= x);
    const lane = available === -1 ? ends.length : available;
    ends[lane] = x + 18;
    return lane;
  });
}

export function IntensityGradient({ stops, onStops, onStop, memory }) {
  const { onGesture } = useContext(ThemeEditingContext);
  const [selected, setSelected] = useState(memory.selected ?? 0);
  const [width, setWidth] = useState(260);
  const bar = useRef(null);
  const drag = useRef(null);
  useLayoutEffect(() => {
    const element = bar.current;
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(
    () => () => {
      if (drag.current) onGesture?.(false);
    },
    [onGesture]
  );
  const index = Math.min(selected, stops.length - 1);
  const endpoint = index === 0 || index === stops.length - 1;
  const stop = stops[index];
  const lanes = lanesFor(stops, width);
  const candidate = insertion(stops, null);
  function select(i) {
    memory.selected = i;
    setSelected(i);
  }
  function add(item) {
    if (!item) return;
    const next = stops.slice();
    next.splice(item.index, 0, item.stop);
    select(item.index);
    onStops(next);
  }
  function remove(i) {
    if (i === 0 || i === stops.length - 1) return;
    select(i - 1);
    onStops(stops.filter((_, n) => n !== i));
  }
  function move(i, percent) {
    if (!Number.isFinite(percent) || i === 0 || i === stops.length - 1) return;
    const next = interiorPercent(stops[i - 1].position, stops[i + 1].position, percent);
    if (next == null || next / 100 === stops[i].position) return;
    onStops(stops.map((s, n) => (i === n ? { ...s, position: next / 100 } : s)));
  }
  return (
    <div className="mx-2 flex flex-col gap-2">
      <Button
        variant="ghost"
        type="button"
        ref={bar}
        aria-label="Intensity palette preview"
        className="h-5 cursor-copy rounded-xs border border-border"
        style={{
          background:
            "linear-gradient(to right, " +
            stops.map((s) => s.color + " " + s.position * 100 + "%").join(", ") +
            ")",
        }}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          add(
            e.detail ? insertion(stops, ((e.clientX - rect.left) * 100) / rect.width) : candidate
          );
        }}
      />
      <div className="relative" style={{ height: 18 * (1 + Math.max(...lanes)) }}>
        {stops.map((s, i) => (
          <Button
            variant="ghost"
            key={i}
            type="button"
            data-theme-target={"palette.intensity.stops." + i}
            aria-pressed={index === i}
            aria-label={"Select stop " + (i + 1)}
            onFocus={() => select(i)}
            onClick={() => select(i)}
            className="absolute p-0 size-4 -translate-x-1/2 touch-none rounded-full border border-foreground aria-pressed:ring-2 aria-pressed:ring-primary"
            style={{ left: s.position * 100 + "%", top: 18 * lanes[i], backgroundColor: s.color }}
            onPointerDown={(e) => {
              select(i);
              if (i === 0 || i === stops.length - 1 || e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { x: e.clientX, pointer: e.pointerId, start: s.position };
              onGesture?.(true);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (d && d.pointer === e.pointerId && e.currentTarget.hasPointerCapture(e.pointerId))
                move(i, 100 * (d.start + (e.clientX - d.x) / bar.current.clientWidth));
            }}
            onLostPointerCapture={() => {
              drag.current = null;
              onGesture?.(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Delete") remove(i);
              else if (["ArrowRight", "ArrowUp", "ArrowLeft", "ArrowDown"].includes(e.key))
                move(i, s.position * 100 + (["ArrowRight", "ArrowUp"].includes(e.key) ? 1 : -1));
              else return;
              e.preventDefault();
            }}
          />
        ))}
      </div>
      <div className="flex items-center gap-2">
        <div className="flex-1">
          <ColorControl
            key={index}
            label={"Stop " + (index + 1)}
            value={stop.color}
            allowAlpha={false}
            onChange={(color) => onStop(index, color)}
          />
        </div>
        <input
          type="number"
          className="plvs-input w-16 text-right tabular-nums"
          disabled={endpoint}
          min={0}
          max={100}
          step={1}
          key={index + "-" + stop.position}
          defaultValue={Number((stop.position * 100).toFixed(2))}
          aria-label={"Stop " + (index + 1) + " position"}
          onBlur={(e) => {
            const input = e.currentTarget;
            if (input.value !== input.defaultValue) move(index, input.valueAsNumber);
            input.value = input.defaultValue;
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              e.currentTarget.value = e.currentTarget.defaultValue;
            }
            if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
          }}
        />
        %
        <IconButton
          tip="Remove Stop"
          aria-label={"Remove stop " + (index + 1)}
          disabled={endpoint}
          icon={<Trash2 className="size-[length:var(--ui-icon)]" />}
          onClick={() => remove(index)}
        />
      </div>
      <AddButton label="Add Stop" disabled={!candidate} onClick={() => add(candidate)} />
    </div>
  );
}
