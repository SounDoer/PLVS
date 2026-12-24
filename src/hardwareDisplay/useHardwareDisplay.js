import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { listRuntimeInstances } from "../ipc/commands.js";
import { isTauri } from "../ipc/env.js";
import { useCoordinatorRole } from "../lib/runtimeRole.js";
import { settingsStore } from "../persistence/index.js";
import {
  getHardwareDisplayInfo,
  listHardwareDisplays,
  onHardwareDisplayEvent,
} from "../ipc/hardwareDisplay.js";
import {
  ownWorkspaceId,
  readHardwareDisplay,
  updateHardwareDisplay,
} from "./hardwareDisplayStore.js";
import {
  drivesHardwareDisplay,
  describeHardwareDisplayStatus,
  hardwareDisplayAvailable,
  hardwareDisplayOverview,
} from "./hardwareDisplay.js";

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
  const setHardwareDisplay = useCallback((patch, explicitTrial = undefined) => {
    setSetting(updateHardwareDisplay(patch, explicitTrial));
  }, []);
  return { hardwareDisplay: setting, setHardwareDisplay };
}

/**
 * The link's latest connection event in this Workbench, from Rust (which keeps it for windows that
 * open later) and then from each event. Read again whenever `setting` changes, which starts, stops
 * or restarts the link.
 * @param {unknown} setting
 * @returns {{ running: boolean, displayId: string | null, status: any, screenOn?: boolean | null } | null}
 */
export function useHardwareDisplayInfo(setting) {
  const [info, setInfo] = useState(null);
  const settingKey = useMemo(() => JSON.stringify(setting ?? null), [setting]);
  useEffect(() => {
    let disposed = false;
    let unlisten = null;
    let latest = null;
    let request = 0;
    const refresh = async () => {
      const revision = ++request;
      try {
        const next = await getHardwareDisplayInfo();
        if (disposed || revision !== request) return;
        latest = next;
        setInfo(next);
      } catch {
        // The next link event can recover a missed read.
      }
    };
    onHardwareDisplayEvent((event) => {
      if (disposed) return;
      const connectionChanged = event?.state === "stopped" || LINK_STATES.has(event?.state);
      const screenChanged =
        event?.state === "deviceStatus" &&
        (latest?.status?.connectionId !== event.connectionId ||
          (latest?.screenOn ?? null) !== (event.status?.screenOn ?? null));
      if (connectionChanged || screenChanged) void refresh();
    })
      .then((stop) => {
        if (disposed) {
          stop();
        } else {
          unlisten = stop;
          // A connection event can arrive between mounting and attaching the native listener.
          void refresh();
        }
      })
      .catch(() => {});
    void refresh();
    // The bridge may start or stop the link from its own effect after the setting changes.
    const timer = setTimeout(refresh, 100);
    return () => {
      disposed = true;
      clearTimeout(timer);
      unlisten?.();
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
      listHardwareDisplays()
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

/** How often the running Workbenches are listed while the display is on. */
const INSTANCES_EVERY_MS = 2000;

/**
 * The running Workbenches with their published state, listed every two seconds while anything in
 * this Workbench subscribes: one poll however many views ask.
 */
const instancesFeed = (() => {
  /** @type {any[] | null} */
  let instances = null;
  const listeners = new Set();
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  const refresh = () =>
    listRuntimeInstances()
      .then((list) => {
        if (!Array.isArray(list)) return;
        if (JSON.stringify(list) === JSON.stringify(instances)) return;
        instances = list;
        listeners.forEach((listener) => listener());
      })
      .catch(() => {});
  return {
    /** @param {() => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      if (timer === null) {
        void refresh();
        timer = setInterval(refresh, INSTANCES_EVERY_MS);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer !== null) {
          clearInterval(timer);
          timer = null;
          instances = null;
        }
      };
    },
    read: () => instances,
  };
})();

const noSubscription = () => () => {};
const nothing = () => null;

/**
 * The running Workbenches (`{ instanceId, workspaceId, displayName, trayState, ... }[]`), null
 * until listed or while `active` is false.
 * @param {boolean} active
 */
export function useRuntimeInstances(active) {
  const live = active && isTauri();
  return useSyncExternalStore(
    live ? instancesFeed.subscribe : noSubscription,
    live ? instancesFeed.read : nothing,
    nothing
  );
}

/**
 * Which Workbench drives the display and how its connection stands, the same in every Workbench.
 * @param {import("./hardwareDisplay.js").HardwareDisplaySetting} setting
 */
export function useHardwareDisplayOverview(setting) {
  // A build without Hardware Display never polls for a saved choice, even if one is on.
  const instances = useRuntimeInstances(setting.enabled && hardwareDisplayAvailable());
  const overview = useMemo(() => hardwareDisplayOverview(setting, instances), [setting, instances]);
  return { ...overview, instances };
}

/**
 * This Workbench's link status while its link runs, null otherwise: what it publishes for the other
 * Workbenches, Settings and the Tray to read.
 */
export function useOwnHardwareDisplayStatus() {
  const { hardwareDisplay } = useHardwareDisplaySetting();
  const info = useHardwareDisplayInfo(hardwareDisplay);
  const driver = drivesHardwareDisplay(hardwareDisplay, {
    ownWorkspaceId: ownWorkspaceId(),
    isMain: useCoordinatorRole(),
  });
  return useMemo(
    () => (driver && info?.running ? describeHardwareDisplayStatus(true, info) : null),
    [driver, info]
  );
}
