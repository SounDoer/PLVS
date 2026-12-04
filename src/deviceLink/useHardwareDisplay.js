import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { listRuntimeInstances } from "../ipc/commands.js";
import { isTauri } from "../ipc/env.js";
import { ownsCoordinatorResources } from "../lib/runtimeRole.js";
import { settingsStore } from "../persistence/index.js";
import {
  clearRetiredDisplayWorkbench,
  getDeviceLinkInfo,
  listDeviceLinkDisplays,
  onDeviceLinkEvent,
} from "../ipc/deviceLink.js";
import { readHardwareDisplay, updateHardwareDisplay } from "./hardwareDisplayStore.js";
import { describeHardwareDisplayStatus, hardwareDisplayOverview } from "./hardwareDisplay.js";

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
 * @returns {{ running: boolean, displayId: string | null, status: any, screenOn?: boolean | null } | null}
 */
export function useDeviceLinkInfo(setting) {
  const [info, setInfo] = useState(null);
  const versions = useRef({ connection: 0, power: 0 });
  const refreshInfo = useCallback((active) => {
    const { connection, power } = versions.current;
    return getDeviceLinkInfo()
      .then((next) => {
        if (!active() || connection !== versions.current.connection) return;
        setInfo((current) => {
          if (
            power !== versions.current.power &&
            current?.status?.state === "connected" &&
            current.status.connectionId === next.status?.connectionId
          ) {
            return { ...next, screenOn: current.screenOn };
          }
          return next;
        });
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    let disposed = false;
    let unlisten = null;
    onDeviceLinkEvent((event) => {
      if (disposed) return;
      if (event?.state === "stopped") {
        versions.current.connection++;
        setInfo({ displayId: null, running: false, status: null });
      } else if (LINK_STATES.has(event?.state)) {
        versions.current.connection++;
        setInfo((current) => ({
          displayId: current?.displayId ?? null,
          running: true,
          status: event,
          screenOn: null,
        }));
      } else if (event?.state === "deviceStatus") {
        versions.current.power++;
        const screenOn = event.status?.screenOn ?? null;
        setInfo((current) =>
          current?.status?.state === "connected" &&
          current.status.connectionId === event.connectionId &&
          current.screenOn !== screenOn
            ? { ...current, screenOn }
            : current
        );
      }
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop();
      })
      .catch(() => {});
    void refreshInfo(() => !disposed);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshInfo]);
  // The bridge applies a changed setting in its own effect; read after it has.
  const settingKey = JSON.stringify(setting ?? null);
  useEffect(() => {
    let disposed = false;
    const timer = setTimeout(() => refreshInfo(() => !disposed), 100);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [settingKey, refreshInfo]);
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
        const { enabled, workbenchId } = readHardwareDisplay();
        if (
          enabled &&
          ownsCoordinatorResources() &&
          workbenchId !== null &&
          !list.some((instance) => instance.workspaceId === workbenchId)
        ) {
          // Rust rechecks liveness and restore eligibility. The shared settings refresh publishes
          // a successful write to the Settings, Tray and Agent Control owners.
          void clearRetiredDisplayWorkbench(workbenchId).catch(() => {});
        }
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
  const instances = useRuntimeInstances(setting.enabled);
  const overview = useMemo(() => hardwareDisplayOverview(setting, instances), [setting, instances]);
  return { ...overview, instances };
}

/**
 * This Workbench's link status while its link runs, null otherwise: what it publishes for the other
 * Workbenches, Settings and the Tray to read.
 */
export function useOwnHardwareDisplayStatus() {
  const { hardwareDisplay } = useHardwareDisplaySetting();
  const info = useDeviceLinkInfo(hardwareDisplay);
  return useMemo(
    () =>
      hardwareDisplay.enabled && info?.running ? describeHardwareDisplayStatus(true, info) : null,
    [hardwareDisplay.enabled, info]
  );
}
