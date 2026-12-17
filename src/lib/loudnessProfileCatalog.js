/// Loudness Profile catalog: the Off, starter/draft definitions and selection-id helpers.
///
/// A rule document is the unit the rest of the feature consumes:
///   { id, name, referenceLufs, rules }
/// `referenceLufs` only draws the Loudness `ref` guide line and the footer reading; it judges
/// nothing. `null` means "no line". `rules` is a flat list; one metric may carry several.
///
/// A rule is one atomic breach condition:
///   metricId   a `statsCatalog` id -- any row Stats can already show
///   op         ">" | "<"          -- the side that breaches ("above" / "below")
///   value      the threshold (a number somebody typed; blank = not judged)
///   severity   "warn" | "fail"    -- how bad the breach is
///
/// One automatic, metric-level gate is not expressed as a rule (nobody configures it): `integrated`
/// reads `pending` until the engine says it is ready. "Only warn, never fail" (realtime Integrated)
/// is just a rule authored with `severity: "warn"`. Dialogue-anchored metrics carry no gate of
/// their own -- `dialogueIntegrated` is judged the moment the engine has a number for it, same as
/// any other metric; the user reads `Dialogue Coverage` alongside it and judges the coverage
/// themselves.

import { STATS_CANONICAL_ORDER, STATS_META } from "./statsCatalog.js";
import { randomUuid } from "./randomUuid.js";

/**
 * @typedef {{
 *   metricId: string,
 *   op: ">" | "<",
 *   value: number,
 *   severity: "warn" | "fail",
 * }} LoudnessProfileRule
 */

/**
 * @typedef {{
 *   id: string,
 *   name: string,
 *   referenceLufs: number | null,
 *   rules: LoudnessProfileRule[],
 * }} LoudnessProfileDocument
 */

export const LOUDNESS_PROFILE_OFF = "off";

const PROFILE_PREFIX = "profile:";

/// Metrics that only mean anything once the engine reports them settled.
export const READINESS_GATED_METRIC_IDS = new Set(["integrated"]);

/// Metrics a rule may never address. Empty today -- every Stats row is ruleable -- but the seam is
/// where a future metric that has no sensible threshold gets excluded.
const NON_RULEABLE_METRIC_IDS = new Set();

/// The Stats metrics a rule may address, in the Stats panel's own default order so the dropdown
/// reads the way the panel does; a new metric inherits its place from `STATS_CANONICAL_ORDER`
/// rather than being slotted here by hand. Deliberately no default numbers: inventing a threshold
/// for Side/Mid or PSR would be the fabricated-standard behaviour this feature exists to avoid.
export const RULEABLE_METRIC_IDS = STATS_CANONICAL_ORDER.filter(
  (id) => !NON_RULEABLE_METRIC_IDS.has(id)
);

const RULEABLE_METRIC_SET = new Set(RULEABLE_METRIC_IDS);

/**
 * @param {string} metricId
 * @param {string} op
 * @param {number} value
 */
function rule(metricId, op, value, severity = "fail") {
  return /** @type {LoudnessProfileRule} */ ({ metricId, op, value, severity });
}

/// A target band `t ± (minus, plus)` expressed as the two breach rules it really is.
/**
 * @param {string} metricId
 * @param {number} t
 * @param {number} minus
 * @param {number} plus
 */
function band(metricId, t, minus, plus, severity = "fail") {
  return [rule(metricId, ">", t + plus, severity), rule(metricId, "<", t - minus, severity)];
}

/// A rule the user has just added but not filled in. Severity defaults to `fail`; a user who wants
/// a softer breach changes it. `op` defaults to `>` (a ceiling), the commonest case.
/**
 * @param {string} metricId
 */
export function createEmptyRule(metricId) {
  if (!RULEABLE_METRIC_SET.has(metricId)) return null;
  return { metricId, op: ">", value: undefined, severity: "fail" };
}

/** @type {() => string} */
const defaultMakeId = () => randomUuid();

export const DEFAULT_LOUDNESS_PROFILE_ID = "default";

/// The canonical built-in content behind first launch, Reset PLVS to Default, deterministic
/// previews, and the Sharesets Included listing. Runtime libraries receive editable copies with a
/// caller-owned local ID; this frozen source must never become user state itself.
/**
 * @type {Readonly<Omit<LoudnessProfileDocument, "rules"> & {
 *   rules: readonly Readonly<LoudnessProfileRule>[],
 * }>}
 */
export const DEFAULT_LOUDNESS_PROFILE = Object.freeze({
  id: DEFAULT_LOUDNESS_PROFILE_ID,
  name: "PLVS Default",
  referenceLufs: -23,
  rules: Object.freeze(
    [
      rule("momentary", ">", -6, "warn"),
      rule("shortTerm", ">", -12, "warn"),
      ...band("integrated", -23, 7, 7, "warn"),
      rule("lra", ">", 18, "warn"),
      rule("truePeak", ">", -1),
    ].map((profileRule) => Object.freeze(profileRule))
  ),
});

export function createStarterProfile(makeId = defaultMakeId) {
  return /** @type {LoudnessProfileDocument} */ ({
    ...structuredClone(DEFAULT_LOUDNESS_PROFILE),
    id: makeId(),
  });
}

export function createProfileDraft() {
  return {
    id: "draft",
    name: "Untitled",
    referenceLufs: null,
    rules: [],
  };
}

/// Sets a document's reference. Reference is decoupled from judgement now -- it only draws the
/// guide line -- so this writes nothing but the field.
/**
 * @param {number} referenceLufs
 */
export function withReferenceLufs(document, referenceLufs) {
  if (!document) return document;
  return { ...document, referenceLufs };
}

/// The metrics a profile watches: every metric that carries a rule, in first-seen order. A metric
/// is watched the moment a rule is added, filled in or not -- adding the rule is the intent. This
/// is the set the label highlight, missing-stats and footer read off.
export function watchedMetricIds(document) {
  const seen = [];
  const set = new Set();
  for (const r of document?.rules ?? []) {
    if (!r || set.has(r.metricId)) continue;
    set.add(r.metricId);
    seen.push(r.metricId);
  }
  return seen;
}

/**
 * @param {string} id
 */
export function profileSelectionId(id) {
  return `${PROFILE_PREFIX}${id}`;
}

/// Parses a selection id into { kind, id }. Unknown shapes read as Off so a corrupt persisted
/// value degrades to the default rather than throwing.
/**
 * @param {string} selection
 */
export function parseSelection(selection) {
  if (typeof selection === "string" && selection.startsWith(PROFILE_PREFIX)) {
    const id = selection.slice(PROFILE_PREFIX.length);
    if (id) return { kind: "profile", id };
  }
  return { kind: "off", id: null };
}

/// Resolves the active selection to a rule document, or null when there is nothing to evaluate.
/// Null covers Off and a profile that is no longer in the library.
export function resolveActiveDocument(state) {
  const { kind, id } = parseSelection(state?.active);
  if (kind === "off") return null;
  return (state?.profiles ?? []).find((p) => p.id === id) ?? null;
}

/// Every metric a rule can address must be a real Stats row, otherwise the rule is unreachable
/// and "missing stats" could never be satisfied.
export function isKnownMetricId(metricId) {
  return Object.hasOwn(STATS_META, metricId) && RULEABLE_METRIC_SET.has(metricId);
}

/// A number somebody actually typed: the one test every threshold has to pass.
///
/// Strict about the type, not just the value. An untouched form field is `""` and a cleared one
/// arrives as `null`; `Number` reads both as a perfectly good 0, so a coercing check turns a blank
/// box into a threshold nobody chose.
export function isUsableThreshold(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/// A rule the user has added but not filled in. It judges nothing and has to survive a round-trip:
/// the alternative is a row that vanishes when the panel closes.
export function isRuleEmpty(rule) {
  return !rule || !isUsableThreshold(rule.value);
}
