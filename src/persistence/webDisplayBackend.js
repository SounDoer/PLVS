/**
 * Persistence backend of the Web Display page: a read-only mirror of the Workbench that
 * serves it. The cache starts from PLVS's `snapshot` (installed as `window.__PLVS_INITIAL_STATE__`
 * by the Web Display entry) and follows each `changed` message, notifying subscribers the
 * way the multi-instance backend does when another Workbench writes.
 *
 * Web Display owns no Workspace or Library data. Dropping a write can leave local React
 * state ahead of the mirror until PLVS next sends that key.
 */
const MIRRORED_KEYS = [
  "plvs:settings",
  "plvs:workspace",
  "plvs:presets",
  "plvs:themes",
  "plvs:sourceMixes",
];

function clone(value) {
  return value == null ? value : structuredClone(value);
}

function isDocument(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * @param {Record<string, any>} seed the snapshot state
 * @param {{ subscribeChanges: (fn: (key: string, value: any) => void) => () => void } | null} connection
 */
export function createWebDisplayBackend(seed, connection) {
  const cache = new Map(
    MIRRORED_KEYS.filter((key) => isDocument(seed?.[key])).map((key) => [key, clone(seed[key])])
  );
  const subscribers = new Map();
  const warned = new Set();

  function dropWrite(key) {
    if (import.meta.env?.DEV && !warned.has(key)) {
      warned.add(key);
      console.warn(`[PLVS] Web Display is read-only; a write to "${key}" was dropped.`);
    }
  }

  connection?.subscribeChanges((key, value) => {
    if (!MIRRORED_KEYS.includes(key)) return;
    if (isDocument(value)) cache.set(key, clone(value));
    else cache.delete(key);
    for (const listener of subscribers.get(key) || []) listener({ origin: "remote" });
  });

  return {
    /** @param {string} key */
    get(key) {
      return clone(cache.get(key) ?? null);
    },
    /** @param {string} key */
    set(key) {
      dropWrite(key);
    },
    /** @param {string} key */
    remove(key) {
      dropWrite(key);
    },
    async flush() {},
    /** @param {string} key */
    subscribe(key, fn) {
      if (!subscribers.has(key)) subscribers.set(key, new Set());
      subscribers.get(key).add(fn);
      return () => subscribers.get(key)?.delete(fn);
    },
  };
}
