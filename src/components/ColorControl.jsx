import { Button } from "@/components/ui/button";
import { ThemeEditingContext } from "./theme-editor/ThemeEditingContext.js";
import { CopyTextButton } from "./CopyTextButton.jsx";
import { RangeInput } from "@/components/ui/range-input.jsx";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { HexColorPicker } from "react-colorful";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toEditable, fromEditable } from "../theme/colorIO.js";
import { normalizeOpaqueColor } from "../theme/themeColorMath.js";
import { HoverTip } from "./HoverTip.jsx";
import { ThemeEditorSwatch } from "./theme-editor/ThemeEditorSwatch.jsx";

/**
 * @param {{ label: string, value: string, onChange: (css: string) => void, allowAlpha?: boolean, onRestore?:()=>void, description?: string }} props
 */
export function ColorControl({
  label,
  value,
  onChange,
  allowAlpha = true,
  onRestore,
  description,
}) {
  const { colors, onGesture } = useContext(ThemeEditingContext);
  const [opening, setOpening] = useState(null);
  useEffect(() => {
    if (!opening || !onGesture) return;
    const end = () => onGesture(false);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
    return () => {
      end();
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", end);
    };
  }, [opening, onGesture]);
  const descriptionId = useId();
  const skipBlur = useRef(false);
  const edit = toEditable(value);
  const [hex, setHex] = useState(edit.hex);
  const [alpha, setAlpha] = useState(edit.alpha);
  const [colorText, setColorText] = useState(edit.hex);

  useEffect(() => {
    const next = toEditable(value);
    setHex(next.hex);
    setAlpha(next.alpha);
    setColorText(next.hex);
  }, [value]);

  function emit(nextHex, nextAlpha) {
    setHex(nextHex);
    setAlpha(nextAlpha);
    setColorText(nextHex);
    if (nextHex.toLowerCase() === edit.hex.toLowerCase() && nextAlpha === edit.alpha) return;
    onChange(fromEditable(nextHex, nextAlpha));
  }

  return (
    <HoverTip
      tip={description}
      side="right"
      align="start"
      tipClassName="w-max max-w-64 whitespace-normal"
    >
      <Popover
        onOpenChange={(open) =>
          setOpening(open ? { value, restore: onRestore ?? (() => onChange(value)) } : null)
        }
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={label}
            aria-describedby={description ? descriptionId : undefined}
            // Focus outlines are suppressed by the app-level interaction contract.
            // Keep this trigger free of a local ring so it cannot reintroduce one.
            className="-ml-1 flex items-center gap-2 rounded-xs px-1 py-0 text-left hover:bg-ui-hover focus-visible:bg-ui-hover data-[state=open]:bg-ui-hover"
          >
            <ThemeEditorSwatch color={value} />
            <span className="text-[length:var(--ui-font-m)]">{label}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent className="flex w-56 flex-col gap-3 p-3">
          <div onPointerDownCapture={() => onGesture?.(true)}>
            <HexColorPicker
              aria-label={`${label} picker`}
              className="plvs-color-picker"
              color={hex}
              onChange={(next) => emit(next, alpha)}
            />
          </div>
          {allowAlpha ? (
            <RangeInput
              valueLabel={`${Math.round(alpha * 100)}%`}
              aria-label={`${label} alpha`}
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={alpha}
              onInput={(e) =>
                emit(hex, parseFloat(/** @type {HTMLInputElement} */ (e.target).value))
              }
              className="plvs-range w-full"
              style={{ "--range-pct": `${Math.max(0, Math.min(100, alpha * 100))}%` }}
            />
          ) : null}
          <div className="flex items-center gap-2">
            {opening && !allowAlpha ? (
              <div className="flex h-[var(--ui-height-s)] w-12 overflow-hidden rounded-xs border border-border">
                <Button
                  variant="ghost"
                  type="button"
                  className="h-full flex-1 p-0"
                  aria-label="restore opening color"
                  style={{ backgroundColor: opening.value }}
                  onClick={opening.restore}
                />
                <span className="flex-1" style={{ backgroundColor: hex }} />
              </div>
            ) : (
              <ThemeEditorSwatch color={fromEditable(hex, alpha)} />
            )}
            <input
              aria-label={`${label} hex`}
              value={colorText}
              onInput={(event) => {
                const raw = /** @type {HTMLInputElement} */ (event.target).value;
                setColorText(raw);
              }}
              aria-invalid={!normalizeOpaqueColor(colorText) || undefined}
              onBlur={() => {
                if (skipBlur.current) {
                  skipBlur.current = false;
                  return;
                }
                const normalized = normalizeOpaqueColor(colorText);
                if (normalized) emit(normalized, allowAlpha ? alpha : 1);
                else setColorText(hex);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  event.stopPropagation();
                  skipBlur.current = true;
                  setColorText(hex);
                  event.currentTarget.blur();
                }
              }}
              // `min-w-0` lets the field shrink past a text input's intrinsic width
              // (default `size=20`), which otherwise pushes it out of the popover.
              className="plvs-input min-w-0 flex-1"
            />
            {!allowAlpha && <CopyTextButton value={hex.toUpperCase()} ariaLabel="copy hex" />}
          </div>
          {colors.length > 0 && (
            <div role="group" aria-label="theme colors" className="grid grid-cols-9 gap-1">
              <span className="col-span-9 text-[length:var(--ui-font-s)] text-muted-foreground">
                Theme Colors
              </span>
              {colors.map(({ label: source, value: color }, i) => (
                <HoverTip
                  key={source}
                  className={i === 6 ? "col-start-1" : ""}
                  tip={source + " · " + color.toUpperCase()}
                >
                  <Button
                    variant="ghost"
                    type="button"
                    aria-label={"use " + source}
                    className="block h-auto p-0 aspect-square w-full rounded-xs border border-border hover:border-foreground"
                    style={{ backgroundColor: color }}
                    onClick={() => emit(color, 1)}
                  />
                </HoverTip>
              ))}
            </div>
          )}
        </PopoverContent>
      </Popover>
      {description ? (
        <span id={descriptionId} className="sr-only">
          {description}
        </span>
      ) : null}
    </HoverTip>
  );
}
