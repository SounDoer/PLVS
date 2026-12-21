import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Search, TriangleAlert } from "lucide-react";
import { ColorControl } from "../ColorControl.jsx";
import { HoverTip } from "../HoverTip.jsx";
import { compileTheme } from "../../theme/compileTheme.js";
import { THEME_ROLE_REGISTRY } from "../../theme/themeRoleRegistry.js";
import { MODULE_CATALOG } from "../../workspace/moduleCatalog.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select.jsx";

import { TEXT_MIX } from "../../theme/themeRecipes.js";
import { roleLabel, roleById, sourceId } from "./roleLabels.js";
import { Button } from "../ui/button.jsx";
import { ThemeEditorSwatch } from "./ThemeEditorSwatch.jsx";
import { ResetAction } from "../ResetAction.jsx";
import { RowAction } from "../ui/row.jsx";

const SECTION_ORDER = [
  "Interface",
  "Live & Snapshot",
  ...Object.values(MODULE_CATALOG).map((module) => module.title),
];

const INTERFACE_GROUPS = ["Surfaces", "Text & Icons", "Feedback", "Contrast", "Effects"];

/**
 * @param {string} roleId
 */
function interfaceGroup(roleId) {
  if (roleId.startsWith("interface.surface.")) return "Surfaces";
  if (roleId.startsWith("interface.text.")) return "Text & Icons";
  if (roleId.startsWith("interface.feedback.")) return "Feedback";
  if (roleId.startsWith("interface.content.")) return "Contrast";
  return "Effects";
}

const ADVANCED_SECTIONS = Object.entries(
  THEME_ROLE_REGISTRY.filter(
    (role) => role.advanced && role.advanced.editorVisible !== false
  ).reduce((sections, role) => {
    (sections[role.advanced.section] ??= []).push(role);
    return sections;
  }, {})
).sort(([first], [second]) => SECTION_ORDER.indexOf(first) - SECTION_ORDER.indexOf(second));

function resolvedColor(value) {
  return typeof value === "string" ? value : value.color;
}

function selectedMode(override) {
  if (!override) return "auto";
  if (override.kind === "reference") return `reference:${override.source}`;
  return "custom";
}

function ModeTip({ role, override, values }) {
  const result = values[role.id];
  const inputs = override
    ? override.kind === "reference"
      ? [override.source]
      : []
    : role.dependencies;
  const ids = inputs.map(sourceId);
  const formula = ids.length === 1 && ids[0] === "data.grid" ? roleById.get(ids[0]) : role;
  const mix = TEXT_MIX[formula.recipe];
  const sources = mix ? formula.dependencies : role.recipe === "centroid" ? ids.slice(0, 1) : ids;
  return (
    <span className="flex flex-col gap-1">
      {!override &&
        sources.map((id, i) => (
          <span key={id} className="flex items-center gap-1">
            <ThemeEditorSwatch color={values[id]} />
            {roleLabel(id)} {mix ? Math.round(100 * (i ? mix : 1 - mix)) + "%" : ""}{" "}
            {values[id].toUpperCase()}
          </span>
        ))}
      {override?.kind === "reference" && <span>Follow {roleLabel(override.source)}</span>}
      {!override && role.recipe === "history" && (
        <span>20% toward Panel · 85% chroma · +30° except near gray</span>
      )}
      {!override && role.recipe === "frequency-neutral" && (
        <span>50% desaturated frequency average</span>
      )}
      <span className="flex items-center gap-1">
        <ThemeEditorSwatch color={resolvedColor(result)} />
        Result {resolvedColor(result).toUpperCase()}{" "}
        {result.opacity ? Math.round(100 * result.opacity) + "%" : ""}
      </span>
    </span>
  );
}

function AdvancedRole({ role, override, values, onOverride, warnings }) {
  const resolved = values[role.id];
  const mode = selectedMode(override);
  const autoSource = role.recipe === "identity" ? sourceId(role.dependencies[0]) : null;
  const references = new Set(
    (role.advanced.editorReferences ?? role.advanced.references).filter(
      (id) => sourceId(id) !== autoSource
    )
  );
  if (override?.kind === "reference") references.add(override.source);
  return (
    <div data-theme-target={role.id} className="flex items-center justify-between gap-1 py-1">
      <ColorControl
        label={role.advanced.label}
        description={role.advanced.description}
        value={resolvedColor(resolved)}
        onChange={(color) => onOverride(role.id, { kind: "color", value: color })}
        onRestore={() => onOverride(role.id, override ?? null)}
        allowAlpha={false}
      />
      {warnings.length > 0 && (
        <TriangleAlert
          aria-label={warnings.length + " visual warnings"}
          className="size-[length:var(--ui-icon)] text-[color:var(--ui-feedback-warning)]"
        />
      )}
      <HoverTip
        tip={<ModeTip role={role} override={override} values={values} />}
        side="left"
        tipClassName="w-max max-w-72 whitespace-normal"
      >
        <Select
          value={mode}
          onValueChange={(value) => {
            if (value === "auto") onOverride(role.id, null);
            else if (value === "custom") {
              onOverride(role.id, { kind: "color", value: resolvedColor(resolved) });
            } else onOverride(role.id, { kind: "reference", source: value.slice(10) });
          }}
        >
          <SelectTrigger
            aria-label={`${role.advanced.label} mode`}
            variant="field"
            className="max-w-36"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" variant="field">
            <SelectItem value="auto">Auto</SelectItem>
            {[...references].map((reference) => (
              <SelectItem key={reference} value={`reference:${reference}`}>
                Follow {roleLabel(reference)}
              </SelectItem>
            ))}
            <SelectItem value="custom">Custom</SelectItem>
          </SelectContent>
        </Select>
      </HoverTip>
    </div>
  );
}

function SectionRoles({ section, roles, roleProps }) {
  if (section !== "Interface") {
    const displayedRoles =
      section === "Live & Snapshot"
        ? [...roles].sort(
            (first, second) =>
              [
                "data.history.primary",
                "data.history.secondary",
                "activity.live",
                "activity.snapshot",
              ].indexOf(first.id) -
              [
                "data.history.primary",
                "data.history.secondary",
                "activity.live",
                "activity.snapshot",
              ].indexOf(second.id)
          )
        : roles;
    return displayedRoles.map((role) => (
      <AdvancedRole key={role.id} role={role} {...roleProps(role)} />
    ));
  }

  return INTERFACE_GROUPS.map((group) => {
    const grouped = roles.filter((role) => interfaceGroup(role.id) === group);
    if (!grouped.length) return null;
    return (
      <div key={group}>
        <div className="px-1 pt-2 pb-1 text-[length:var(--ui-font-s)] font-semibold tracking-wide text-muted-foreground uppercase">
          {group}
        </div>
        {grouped.map((role) => (
          <AdvancedRole key={role.id} role={role} {...roleProps(role)} />
        ))}
      </div>
    );
  });
}

export function AdvancedPage({
  draft,
  onOverride,
  onResetOverrides,
  memory = /** @type {Record<string,any>} */ ({}),
  warnings = [],
  focusRoleId,
  onFocusHandled,
}) {
  const resolved = useMemo(() => compileTheme(draft), [draft]);
  const [query, setQuery] = useState(memory.query ?? "");
  const [expanded, setExpanded] = useState(() => memory.expanded ?? new Set());
  const [modified, setModified] = useState(memory.modified ?? false);
  const [collapsed, setCollapsed] = useState(memory.collapsed ?? new Set());
  useEffect(() => {
    Object.assign(memory, { query, expanded, modified, collapsed });
  }, [memory, query, expanded, modified, collapsed]);
  const normalizedQuery = query.trim().toLowerCase();

  useEffect(() => {
    if (!focusRoleId) return;
    const role = THEME_ROLE_REGISTRY.find((entry) => entry.id === focusRoleId);
    if (!role?.advanced) return;
    setQuery("");
    setModified(false);
    setCollapsed(new Set());
    setExpanded((current) => new Set([...current, role.advanced.section]));
    requestAnimationFrame(() => {
      document.querySelector(`[data-theme-target="${focusRoleId}"]`)?.scrollIntoView?.({
        block: "center",
      });
      onFocusHandled?.();
    });
  }, [focusRoleId, onFocusHandled]);

  const warningsByRole = useMemo(() => {
    const map = new Map();
    for (const item of warnings) {
      for (const roleId of item.roleIds) {
        const list = map.get(roleId) ?? [];
        list.push(item);
        map.set(roleId, list);
      }
    }
    return map;
  }, [warnings]);

  const filtering = modified || !!normalizedQuery;
  const matches = (section, role) =>
    (!modified || !!draft.overrides[role.id]) &&
    [section, role.id, role.advanced.label, role.advanced.description]
      .join(" ")
      .toLowerCase()
      .includes(normalizedQuery);
  const total = ADVANCED_SECTIONS.flatMap(([, roles]) => roles).length;
  const count = ADVANCED_SECTIONS.flatMap(([section, roles]) =>
    roles.filter((role) => matches(section, role))
  ).length;

  return (
    <div className="flex flex-col gap-2">
      <p className="text-[length:var(--ui-font-m)] text-muted-foreground">
        Keep roles on Auto unless one specific part of the app should differ from the theme.
      </p>
      <div className="flex items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-xs border border-input px-2 py-1 text-muted-foreground">
          <Search className="size-[length:var(--ui-icon)]" aria-hidden="true" />
          <input
            type="search"
            aria-label="Search Advanced roles"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setCollapsed(new Set());
            }}
            placeholder="Search roles"
            className="min-w-0 flex-1 bg-transparent text-[length:var(--ui-font-m)] text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        <Button
          variant={modified ? "secondary" : "ghost"}
          aria-pressed={modified}
          onClick={() => {
            setModified(!modified);
            setCollapsed(new Set());
          }}
        >
          Modified
        </Button>
        <span className="text-[length:var(--ui-font-s)] text-muted-foreground">
          {count} / {total}
        </span>
      </div>
      {ADVANCED_SECTIONS.map(([section, sectionRoles]) => {
        const roles = sectionRoles.filter((role) => matches(section, role));
        if (!roles.length) return null;
        const isExpanded = filtering ? !collapsed.has(section) : expanded.has(section);
        const ids = roles.filter((role) => draft.overrides[role.id]).map((role) => role.id);
        const customized = ids.length;
        const resetLabel = filtering
          ? section + " Matches (" + customized + ")"
          : section + " section";
        const sectionWarnings = warnings.filter((item) =>
          item.roleIds.some((roleId) => sectionRoles.some((role) => role.id === roleId))
        ).length;
        const roleProps = (role) => ({
          override: draft.overrides[role.id],
          values: resolved.roles,
          onOverride,
          warnings: warningsByRole.get(role.id) ?? [],
        });
        return (
          <section key={section} className="rounded-xs border border-border">
            <div className="flex items-center gap-1 px-2 py-1">
              <RowAction
                aria-label={section}
                aria-expanded={isExpanded}
                onClick={() =>
                  (filtering ? setCollapsed : setExpanded)((current) => {
                    const next = new Set(current);
                    if (next.has(section)) next.delete(section);
                    else next.add(section);
                    return next;
                  })
                }
                className="gap-1 text-[length:var(--ui-font-m)] font-semibold"
              >
                <ChevronDown
                  className={`size-[length:var(--ui-icon)] transition-transform ${isExpanded ? "" : "-rotate-90"}`}
                />
                <span className="truncate">{section}</span>
                {customized ? (
                  <span className="rounded-full bg-muted px-2 text-[length:var(--ui-font-s)] text-muted-foreground">
                    {customized} Modified
                  </span>
                ) : null}
                {sectionWarnings ? (
                  <span className="inline-flex items-center gap-0 text-[length:var(--ui-font-s)] text-[color:var(--ui-feedback-warning)]">
                    <TriangleAlert className="size-[1em]" /> {sectionWarnings}
                  </span>
                ) : null}
              </RowAction>
              <ResetAction
                key={JSON.stringify([query, modified, ids])}
                label={`Reset ${resetLabel} to Auto`}
                tip={
                  filtering ? "Reset " + customized + " Matches to Auto" : "Reset Section to Auto"
                }
                defaultTip="Using Auto"
                isDefault={!customized}
                onReset={() => onResetOverrides(ids)}
                confirmLabel={`Confirm reset ${resetLabel} to Auto`}
                cancelLabel={`Cancel reset ${resetLabel} to Auto`}
              />
            </div>
            {isExpanded ? (
              <div className="px-2">
                <SectionRoles section={section} roles={roles} roleProps={roleProps} />
              </div>
            ) : null}
          </section>
        );
      })}
      {!count ? (
        <p className="py-4 text-center text-[length:var(--ui-font-m)] text-muted-foreground">
          {query ? "No Advanced roles match “" + query + "”." : "No Modified Roles"}
        </p>
      ) : null}
    </div>
  );
}
