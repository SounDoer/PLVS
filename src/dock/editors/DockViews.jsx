import { FocusSwitch } from "../../components/FocusViewPopover.jsx";
import { Label } from "../../components/ui/label";
import { RangeInput } from "../../components/ui/range-input.jsx";
import { useState } from "react";
import { SettingsSelect } from "../../components/panel-settings/SettingsWidgets.jsx";
import { DockEditorShell } from "./DockEditorShell.jsx";
import { isDockReserveSpaceSupported, isDockAboveFullScreenSupported } from "../../lib/platform.js";
import { ResetAction } from "../../components/ResetAction.jsx";

export function DockViews({ state, onAction }) {
  const [positionOpen, setPositionOpen] = useState(false);
  const positions = [
    { key: "off", label: "Off" },
    { key: "top", label: "Top" },
    { key: "bottom", label: "Bottom" },
  ];
  const opacity = Number.isFinite(state.dockSurfaceOpacity) ? state.dockSurfaceOpacity : 100;
  const supportsReservation = isDockReserveSpaceSupported();
  return (
    <DockEditorShell
      title="Views"
      headerAction={
        <ResetAction
          label="reset view settings"
          tip="Reset View Settings"
          isDefault={!state.canResetDockView}
          confirmation={{
            armed: state.dockViewResetArmed === true,
            setArmed: (armed) => onAction("arm-view-reset", { armed, session: state.session }),
            dismissOnConfirm: false,
          }}
          onReset={() => onAction("reset-dock-view", { session: state.session })}
        />
      }
    >
      <div className="grid gap-1 p-1">
        <div className="flex items-center justify-between gap-3 px-2 py-1">
          <span className="min-w-0 text-[length:var(--ui-fs-control)] leading-none font-normal text-foreground">
            Dock
          </span>
          <SettingsSelect
            label={positions.find((position) => position.key === state.edge)?.label ?? "Bottom"}
            ariaLabel="Dock position"
            uiTarget="view:dock"
            options={positions}
            value={state.edge}
            open={positionOpen}
            onOpenChange={setPositionOpen}
            onChange={(edge) =>
              edge === "off" ? onAction("restore-window") : onAction("set-edge", { edge })
            }
          />
        </div>
        {supportsReservation && (
          <FocusSwitch
            id="dock-reserve-space"
            label="Reserve Space"
            checked={state.reserveSpace === true}
            onCheckedChange={() => onAction("toggle-reserve-space")}
          />
        )}
        {isDockAboveFullScreenSupported() && (
          <FocusSwitch
            id="dock-above-full-screen"
            label="Above Full Screen"
            checked={state.aboveFullScreen !== false}
            onCheckedChange={() => onAction("toggle-above-full-screen")}
          />
        )}
        <FocusSwitch
          id="dock-hide-axes-labels"
          label="Hide Axes & Labels"
          checked={state.hideAxesAndLabels === true}
          onCheckedChange={(value) => onAction("set-hide-axes-labels", { value })}
        />
        <div className="flex items-center justify-between gap-3 px-2 py-1">
          <Label
            htmlFor="dock-surface-opacity"
            className="min-w-0 text-[length:var(--ui-fs-control)] font-normal text-foreground"
          >
            Surface Opacity
          </Label>
          <RangeInput
            valueLabel={`${opacity}%`}
            id="dock-surface-opacity"
            aria-label="Surface opacity"
            type="range"
            min={0}
            max={100}
            step={1}
            value={opacity}
            onInput={(e) =>
              onAction("set-dock-surface-opacity", {
                value: Number(/** @type {HTMLInputElement} */ (e.target).value),
              })
            }
            className="plvs-range w-20"
            style={{ "--range-pct": `${opacity}%` }}
          />
        </div>
      </div>
    </DockEditorShell>
  );
}
