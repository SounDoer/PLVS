import { useCallback, useMemo } from "react";
import { normalizePanelControls } from "../lib/panelControls.js";
import { usePanelInstanceData } from "./AudioDataContext.jsx";
/**
 * A panel's view of one axis kind: the range to draw, whether it came from the group, and one
 * setter that already knows where to write.
 *
 * `localKeys` names the panel's own control keys, and is the answer when no shared viewport is on
 * offer — a panel rendered outside a workspace leaf, which is how the panel tests mount them. That
 * path is the unlinked one, so it needs no separate behaviour, only a place to read and write.
 *
 * @param {string} kindId
 * @param {{ minKey: string, maxKey: string }} localKeys
 */
export function useAxisViewport(kindId, localKeys) {
  const instance = usePanelInstanceData();
  const viewport = instance?.axisViewports?.[kindId] ?? null;
  const { setAxisViewportRange, onPanelControlsChange, panelControls } = instance ?? {};

  const setRange = useCallback(
    (min, max) => {
      if (viewport) {
        setAxisViewportRange?.(kindId, min, max);
        return;
      }
      onPanelControlsChange?.(
        normalizePanelControls({
          ...panelControls,
          [localKeys.minKey]: min,
          [localKeys.maxKey]: max,
        })
      );
    },
    [kindId, localKeys, onPanelControlsChange, panelControls, setAxisViewportRange, viewport]
  );

  const setLinked = useCallback(
    (linked) => instance?.setAxisViewportLinked?.(kindId, linked),
    [instance, kindId]
  );

  const local = useMemo(
    () => (viewport ? null : normalizePanelControls(panelControls ?? {})),
    [viewport, panelControls]
  );
  const min = viewport ? viewport.min : local[localKeys.minKey];
  const max = viewport ? viewport.max : local[localKeys.maxKey];

  return useMemo(
    () => ({
      min,
      max,
      linked: viewport?.linked ?? false,
      linkable: viewport != null,
      setRange,
      setLinked,
    }),
    [max, min, setLinked, setRange, viewport]
  );
}

/**
 * The membership-only view used by controls that do not edit a min/max range directly.
 */
export function useAxisViewportLink(kindId) {
  const instance = usePanelInstanceData();
  const viewport = instance?.axisViewports?.[kindId] ?? null;
  const setLinked = useCallback(
    (linked) => instance?.setAxisViewportLinked?.(kindId, linked),
    [instance, kindId]
  );

  return useMemo(
    () => ({
      linked: viewport?.linked ?? false,
      linkable: viewport != null,
      setLinked,
    }),
    [setLinked, viewport]
  );
}
