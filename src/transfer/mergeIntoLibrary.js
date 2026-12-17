import { normalizeDockControlsByPanelId } from "../dock/dockModuleControls.js";
import { migrateStoredMaxHold } from "./portablePresetV2.js";
import {
  LOUDNESS_PROFILE_OFF,
  parseSelection,
  profileSelectionId,
} from "../lib/loudnessProfileCatalog.js";
import {
  PortableThemeError,
  serializePortableTheme,
  themeToPortable,
} from "../theme/portableTheme.js";
import { randomUuid } from "../lib/randomUuid.js";

/// The conflict rules for importing a pack, as a pure function: no store, no React, no IO.
///
/// Import is *merge-only* -- nothing local is ever overwritten or deleted -- so the result is
/// simply a list of items to append plus a plan describing what happened to each incoming item.
/// That is also why the review dialog can show the outcome before anything is written: this
/// function produces the whole answer without touching the library.

/** @type {() => string} */
const defaultMakeId = () => randomUuid();

/// Value equality over the plain-JSON documents these libraries store. `JSON.stringify` would be
/// shorter and wrong: a preset normalizer spreads the incoming object, so key order follows the
/// file rather than the local entry, and two identical presets would compare as different.
export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, index) => deepEqual(value, b[index]));
  }
  if (typeof a !== "object") return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
}

/// ` (2)`, incrementing until free. Applies to the incoming item only; a local name never changes.
/**
 * @param {string} name
 */
function freeName(name, taken) {
  if (!taken.has(name)) return name;
  let n = 2;
  while (taken.has(`${name} (${n})`)) n += 1;
  return `${name} (${n})`;
}

/**
 * @param {Array<{id: string, name: string}>} existing normalized items already in the library
 * @param {Array<{id: string, name: string}>} incoming normalized items from the pack
 * @returns {{ additions: {id: string, name: string}[], plan: Array<{sourceId: string, finalId: string, name: string,
 *   disposition: "added" | "skipped" | "duplicated"}> }}
 */
export function planMerge(existing, incoming, { makeId = defaultMakeId, equal = deepEqual } = {}) {
  const byId = new Map(existing.map((item) => [item.id, item]));
  const takenNames = new Set(existing.map((item) => item.name));
  const additions = [];
  /** @type {ReturnType<typeof planMerge>["plan"]} */
  const plan = [];

  for (const item of incoming) {
    const local = byId.get(item.id);

    if (local && equal(local, item)) {
      plan.push({ sourceId: item.id, finalId: item.id, name: item.name, disposition: "skipped" });
      continue;
    }

    const disposition = local ? "duplicated" : "added";
    const finalId = local ? makeId() : item.id;
    const name = freeName(item.name, takenNames);
    const added = { ...item, id: finalId, name };

    takenNames.add(name);
    byId.set(finalId, added);
    additions.push(added);
    plan.push({ sourceId: item.id, finalId, name, disposition });
  }

  return { additions, plan };
}

function portableThemesEqual(a, b) {
  return serializePortableTheme(themeToPortable(a)) === serializePortableTheme(themeToPortable(b));
}

function portableThemeIdentity(theme) {
  try {
    return serializePortableTheme(themeToPortable(theme));
  } catch (error) {
    // A local Theme this build cannot express portably can never equal incoming content.
    if (error instanceof PortableThemeError) return null;
    throw error;
  }
}

/// Plans a standalone portable Theme (clipboard, sharesets download). It carries no ID, so its
/// identity is its content: equal content anywhere in the library is skipped, anything else is
/// added under a freshly minted local ID rather than colliding with a placeholder.
function planContentMerge(existing, incoming, makeId) {
  const byIdentity = new Map();
  for (const item of existing) {
    const identity = portableThemeIdentity(item);
    if (identity && !byIdentity.has(identity)) byIdentity.set(identity, item);
  }
  const takenNames = new Set(existing.map((item) => item.name));
  const additions = [];
  const plan = [];

  for (const item of incoming) {
    const identity = serializePortableTheme(themeToPortable(item));
    const local = byIdentity.get(identity);
    if (local) {
      plan.push({ sourceId: item.id, finalId: local.id, name: local.name, disposition: "skipped" });
      continue;
    }
    const finalId = makeId();
    const name = freeName(item.name, takenNames);
    const added = { ...item, id: finalId, name };
    takenNames.add(name);
    byIdentity.set(identity, added);
    additions.push(added);
    plan.push({ sourceId: item.id, finalId, name, disposition: "added" });
  }

  return { additions, plan };
}

/// Rewrites a preset's profile reference through the id map the profile stage produced. A
/// reference the pack did not carry cannot be honoured on this machine, so it degrades to Off --
/// the same thing `normalizePresets` already does for a dangling reference, made explicit here so
/// the review dialog can show it before anything is written.
function remapPresetProfile(preset, idMap) {
  const { kind, id } = parseSelection(preset.loudnessProfileActive);
  if (kind !== "profile") return { ...preset, loudnessProfileActive: LOUDNESS_PROFILE_OFF };
  const finalId = idMap.get(id);
  return {
    ...preset,
    loudnessProfileActive: finalId ? profileSelectionId(finalId) : LOUDNESS_PROFILE_OFF,
  };
}

function canonicalizeStoredPresetProfile(preset) {
  // Presets saved before this field existed represent Off by omitting it. Import remapping writes
  // the canonical `off`, so compare local legacy records in that same form without mutating them.
  const { kind } = parseSelection(preset.loudnessProfileActive);
  return kind === "profile" ? preset : { ...preset, loudnessProfileActive: LOUDNESS_PROFILE_OFF };
}

/**
 * @param {string} code
 * @param {string} path
 * @param {string} message
 */
function importWarning(code, path, message, details) {
  return { severity: "warning", code, path, message, ...(details ? { details } : {}) };
}

/**
 * @param {string} basePath
 */
function collisionWarnings(plan, incoming, basePath) {
  return plan.flatMap((entry, index) => {
    const source = incoming[index];
    if (entry.disposition === "duplicated") {
      return [
        importWarning(
          "idCollisionCopied",
          `${basePath}[${index}].id`,
          `${source.name} uses an existing ID with different content and will be imported as ${entry.name}.`,
          {
            sourceId: entry.sourceId,
            finalId: entry.finalId,
            requestedName: source.name,
            effectiveName: entry.name,
          }
        ),
      ];
    }
    if (entry.disposition === "added" && entry.name !== source.name) {
      return [
        importWarning(
          "nameCollisionRenamed",
          `${basePath}[${index}].name`,
          `${source.name} will be imported as ${entry.name} because that name is already in use.`,
          { requested: source.name, effective: entry.name }
        ),
      ];
    }
    return [];
  });
}

/**
 * The whole import decision for one pack, without writing anything.
 *
 * @param {"loudness" | "presets" | "themes"} type
 * @param {Pick<ReturnType<typeof import("./packShape.js").parsePack>, "kind" | "version" | "items"> & {app: string, exportedAt?: string, identity?: string, loudnessProfiles?: {id: string, name: string}[]}} pack
 * @param {{existingItems: {id: string, name: string}[], existingProfiles?: ({id: string, name: string} & Record<string, unknown>)[], makeId?: () => string}} context
 */
export function planPackImport(
  type,
  pack,
  // The default only keeps the destructuring from throwing; `existingItems` is still required.
  {
    existingItems,
    existingProfiles = [],
    makeId = defaultMakeId,
  } = /** @type {Parameters<typeof planPackImport>[2]} */ ({})
) {
  if (type === "themes" && pack.identity === "content") {
    const { additions, plan } = planContentMerge(existingItems, pack.items, makeId);
    return {
      profileAdditions: [],
      profilePlan: [],
      itemAdditions: additions,
      itemPlan: plan,
      warnings: collisionWarnings(plan, pack.items, "$.items"),
    };
  }
  if (type !== "presets") {
    const { additions, plan } = planMerge(existingItems, pack.items, {
      makeId,
      ...(type === "themes" ? { equal: portableThemesEqual } : {}),
    });
    return {
      profileAdditions: [],
      profilePlan: [],
      itemAdditions: additions,
      itemPlan: plan,
      warnings: collisionWarnings(plan, pack.items, "$.items"),
    };
  }

  /// Both stages below share one `makeId`, but a minted profile id can never collide with a
  /// preset id: profiles and presets live in separate stores and are never looked up by bare id
  /// across that boundary -- the only link is the `profile:<id>` selection string, which is
  /// domain-scoped by construction -- and the profile stage's id map is complete before the
  /// preset stage mints any id.
  const profiles = planMerge(existingProfiles, pack.loudnessProfiles ?? [], { makeId });
  const idMap = new Map(profiles.plan.map((entry) => [entry.sourceId, entry.finalId]));
  const warnings = [];
  const remapped = pack.items.map((preset, index) => {
    const selection = parseSelection(preset.loudnessProfileActive);
    if (selection.kind === "profile" && !idMap.has(selection.id)) {
      warnings.push(
        importWarning(
          "missingDependencyAdapted",
          `$.items[${index}].loudnessProfileActive`,
          `${preset.name} refers to a Loudness Profile that is not in this legacy Pack and will use Off.`,
          { dependencyId: selection.id, requested: selection.id, effective: null }
        )
      );
    }
    return remapPresetProfile(preset, idMap);
  });
  function comparablePreset(raw) {
    const item = migrateStoredMaxHold(raw);
    const dock = item.dock;
    if (dock?.panelsById) {
      // Older compilers omitted rows for Dock panels using all defaults.
      const rows = { ...dock.controlsByPanelId };
      for (const [id, defaults] of Object.entries(
        normalizeDockControlsByPanelId(dock.panelsById)
      )) {
        rows[id] ??= defaults;
      }
      item.dock = { ...dock, controlsByPanelId: rows };
    }
    return item;
  }
  // Upgrade only colliding records for comparison. Never rewrite the existing Library here.
  const items = planMerge(existingItems, remapped, {
    makeId,
    equal: (a, b) =>
      deepEqual(comparablePreset(canonicalizeStoredPresetProfile(a)), comparablePreset(b)),
  });

  return {
    profileAdditions: profiles.additions,
    profilePlan: profiles.plan,
    itemAdditions: items.additions,
    itemPlan: items.plan,
    warnings: [
      ...warnings,
      ...collisionWarnings(
        profiles.plan,
        pack.loudnessProfiles ?? [],
        pack.version === 2 ? "$.dependencies[0].items" : "$.loudnessProfiles"
      ),
      ...collisionWarnings(items.plan, remapped, "$.items"),
    ],
  };
}
