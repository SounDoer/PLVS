import { applicationSourceName } from "./audioDeviceLabels.js";
import { applicationCaptureAvailable, mixInputs } from "./mixRouting.js";
import { isMixInputId, isMixOutputDevice, mixInputAvailable } from "./sourceMixes.js";

// null means the source is healthy or no longer selected. Only offer explicit,
// same-kind replacements that cannot overwrite another selected source's routing.
export function mixReplacementChoices(draft, sourceId, { inputs, outputs, applications }) {
  if (typeof sourceId !== "string") return null;
  const selected = mixInputs(draft);
  const input = selected.find((item) => item.id === sourceId);
  if (input) {
    if (mixInputAvailable(input, inputs)) return null;
    const required = Math.max(...input.channels) + 1;
    return inputs
      .filter(
        (device) =>
          isMixInputId(device.id) &&
          device.channels > 0 &&
          !selected.some((item) => item.id === device.id)
      )
      .map(({ id, label, channels }) => ({
        id,
        label,
        reason: channels < required ? `Needs Channel ${required}` : null,
      }));
  }
  if (draft.output?.id === sourceId) {
    const available = outputs.filter(isMixOutputDevice);
    if (available.some((device) => device.id === sourceId)) return null;
    const lanes = Object.keys(draft.routes?.[sourceId] ?? {});
    return available.map((device) => {
      const roles = device.mixOutputRoles ?? ["L", "R"];
      const missing = lanes.filter((role) => !roles.includes(role));
      return {
        id: device.id,
        label: device.label,
        roles,
        referenceRoles: device.referenceRoles,
        reason: missing.length ? `Missing ${missing.join(", ")}` : null,
      };
    });
  }
  const members = new Set(draft.members.map((member) => member.id));
  const available = applications.filter(applicationCaptureAvailable);
  if (!members.has(sourceId) || available.some((app) => app.id === sourceId)) return null;
  return available
    .filter((app) => !members.has(app.id))
    .map((app) => ({ id: app.id, label: applicationSourceName(app), reason: null }));
}

export function replaceMixSource(draft, sourceId, replacementId, inventory) {
  const choice = mixReplacementChoices(draft, sourceId, inventory)?.find(
    (item) => item.id === replacementId
  );
  if (!choice || choice.reason) return null;
  const { id, label } = choice;
  const routes = { ...draft.routes };
  if (routes[sourceId]) {
    routes[id] = routes[sourceId];
    delete routes[sourceId];
  }
  if (draft.output?.id === sourceId) {
    return {
      ...draft,
      routes,
      output: { id, label, roles: choice.roles, referenceRoles: choice.referenceRoles },
    };
  }
  if (isMixInputId(sourceId)) {
    return {
      ...draft,
      routes,
      inputs: mixInputs(draft).map((item) =>
        item.id === sourceId ? { ...item, id, label } : item
      ),
    };
  }
  return {
    ...draft,
    routes,
    members: draft.members.map((item) => (item.id === sourceId ? { id, label } : item)),
  };
}
