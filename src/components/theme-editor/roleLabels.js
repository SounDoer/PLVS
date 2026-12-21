import { THEME_ROLE_REGISTRY } from "../../theme/themeRoleRegistry.js";

export const roleById = new Map(THEME_ROLE_REGISTRY.map((role) => [role.id, role]));

export function roleLabel(id) {
  if (id.startsWith("palette.intensity.stops."))
    return "Intensity Stop " + (Number(id.split(".").at(-1)) + 1);
  return (
    roleById.get(id)?.advanced?.label ??
    id
      .replace(/^(core|palette|data|interface)\./, "")
      .replace(/\./g, " ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

// Flatten internal aliases, but keep independently editable roles distinct.
export function sourceId(id) {
  const role = roleById.get(id);
  if (
    !role ||
    role.advanced ||
    !role.dependencies.length ||
    !["identity", "selection", "semantic"].includes(role.recipe)
  )
    return id;
  return sourceId(role.dependencies[0]);
}
