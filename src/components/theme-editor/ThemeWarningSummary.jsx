import { CircleCheck, ClipboardCheck } from "lucide-react";
import { LinkButton } from "@/components/ui/link-button";

import { roleLabel, roleById } from "./roleLabels.js";
import { ThemeEditorSwatch } from "./ThemeEditorSwatch.jsx";

function findings(warnings, overrides) {
  function source(id) {
    const role = roleById.get(id);
    const override = overrides[id];
    if (override?.kind === "reference") return source(override.source);
    if (!override && role?.recipe === "identity" && role.dependencies.length)
      return source(role.dependencies[0]);
    return id;
  }
  const groups = new Map();
  for (const item of warnings) {
    const ids = item.roleIds.map(source);
    const key = JSON.stringify([
      item.code,
      ids,
      item.metric.target,
      item.code === "intensityCollision" ? item.target.id : null,
    ]);
    if (!groups.has(key)) groups.set(key, { ...item, ids, consumers: new Set(), count: 0 });
    const group = groups.get(key);
    group.count++;
    for (const name of item.consumers) group.consumers.add(name);
    if (group.count > 1) {
      const id = source(item.target.id);
      group.target = {
        page: id.startsWith("core.") ? "core" : id.startsWith("palette.") ? "palettes" : "advanced",
        id,
      };
      group.title = ids.map(roleLabel).join(" / ");
    }
  }
  return [...groups.values()];
}

export function ThemeVisualReview({ warnings, onJump, values, overrides }) {
  return (
    <section aria-labelledby="theme-visual-review-title" className="flex flex-col gap-3">
      <div>
        <div className="flex items-center gap-1">
          <ClipboardCheck className="size-[length:var(--ui-icon)]" />
          <h2 id="theme-visual-review-title" className="font-semibold">
            Visual Review
          </h2>
        </div>
        <p className="mt-1 text-[length:var(--ui-font-m)] text-muted-foreground">
          Recommendations don’t block saving.
        </p>
      </div>
      {warnings.length ? (
        <div className="flex flex-col gap-2">
          {findings(warnings, overrides).map((warning) => {
            const contrast = warning.code === "contrast";
            const index = Number(warning.target.id.split(".").at(-1));
            const samples =
              warning.code === "intensityCollision"
                ? [index - 1, index].map((i) => values["palette.intensity.stops"][i].color)
                : warning.roleIds.map((id) => values[id]);
            const format = (value) => (contrast ? value.toFixed(2) + ":1" : value.toFixed(3));
            return (
              <article
                key={warning.id + warning.target.id}
                className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card p-3"
              >
                {contrast ? (
                  <span
                    className="rounded-xs border border-border p-3 font-semibold"
                    style={{ color: samples[0], backgroundColor: samples[1] }}
                  >
                    Aa
                  </span>
                ) : (
                  <span className="flex">
                    {samples.map((value, i) => (
                      <ThemeEditorSwatch key={i} color={value} />
                    ))}
                  </span>
                )}
                <div className="min-w-0 flex-1 text-[length:var(--ui-font-m)]">
                  <h3 className="font-semibold">{warning.title}</h3>
                  <p>
                    {warning.metric.label} {format(warning.metric.value)} · Target{" "}
                    {format(warning.metric.target)}
                  </p>
                  <p className="text-muted-foreground">
                    {samples.join(" / ").toUpperCase()} · {[...warning.consumers].join(", ")}
                  </p>
                  {warning.standard && <p className="text-muted-foreground">{warning.standard}</p>}
                </div>
                {onJump && (
                  <LinkButton onClick={() => onJump(warning.target)}>
                    Review {roleLabel(warning.target.id)}
                  </LinkButton>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-md border border-border bg-card p-3 text-[length:var(--ui-font-m)]">
          <CircleCheck className="size-[length:var(--ui-icon)] text-[color:var(--ui-feedback-success)]" />
          All checked relationships meet their recommended targets.
        </div>
      )}
    </section>
  );
}
