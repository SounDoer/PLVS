import { useCallback, useEffect, useState } from "react";
import { settingsStore } from "../persistence/index.js";
import { getDeviceLinkInfo, listDeviceLinkDisplays, onDeviceLinkEvent } from "../ipc/deviceLink.js";
import { readHardwareDisplay, updateHardwareDisplay } from "./hardwareDisplayStore.js";

/** How often Settings lists the possible displays while it shows them. */
const LIST_EVERY_MS = 2000;
const LINK_STATES = new Set(["searching", "opened", "connected", "incompatible", "disconnected"]);

/** The Hardware Display setting, kept current across surfaces and Workbenches. */
export function useHardwareDisplaySetting() {
  const [setting, setSetting] = useState(readHardwareDisplay);
  useEffect(() => {
    const refresh = () => {
      const next = readHardwareDisplay();
      setSetting((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    };
    refresh();
    return settingsStore.subscribe(refresh);
  }, []);
  const setHardwareDisplay = useCallback((patch) => {
    setSetting(updateHardwareDisplay(patch));
  }, []);
  return { hardwareDisplay: setting, setHardwareDisplay };
}

/**
 * The link's latest connection event in this Workbench, from Rust (which keeps it for windows that
 * open later) and then from each event. Read again whenever `setting` changes, which starts, stops
 * or restarts the link.
 * @param {unknown} setting
 * @returns {{ running: boolean, displayId: string | null, status: any } | null}
 */
export function useDeviceLinkInfo(setting) {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    let disposed = false;
    let unlisten = null;
    const refresh = () =>
      getDeviceLinkInfo()
        .then((next) => {
          if (!disposed) setInfo(next);
        })
        .catch(() => {});
    onDeviceLinkEvent((event) => {
      // Each connection event is the status itself; Rust keeps the same one for `refresh`.
      if (LINK_STATES.has(event?.state)) {
        setInfo((current) => ({
          displayId: current?.displayId ?? null,
          running: true,
          status: event,
        }));
      }
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    void refresh();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  // The bridge applies a changed setting in its own effect; read after it has.
  const settingKey = JSON.stringify(setting ?? null);
  useEffect(() => {
    let disposed = false;
    const timer = setTimeout(() => {
      getDeviceLinkInfo()
        .then((next) => {
          if (!disposed) setInfo(next);
        })
        .catch(() => {});
    }, 100);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [settingKey]);
  return info;
}

/**
 * The possible displays plugged in, listed every two seconds while `active`. Listing never opens a
 * port.
 * @param {boolean} active
 */
export function useHardwareDisplayCandidates(active) {
  const [candidates, setCandidates] = useState(null);
  useEffect(() => {
    if (!active) return undefined;
    let disposed = false;
    const list = () =>
      listDeviceLinkDisplays()
        .then((next) => {
          if (!disposed) setCandidates(next);
        })
        .catch(() => {
          if (!disposed) setCandidates([]);
        });
    void list();
    const timer = setInterval(list, LIST_EVERY_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [active]);
  return candidates;
}
