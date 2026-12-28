import {
  applicationCaptureRolesForCount,
  CHANNEL_LAYOUTS,
  roleWeight,
} from "../math/channelLayoutTable.js";
import { isLinux, isWindows } from "./platform.js";

const G = Math.SQRT1_2;
export const MIX_FORMATS = [{ id: "follow", name: "Follow Output" }, ...CHANNEL_LAYOUTS];
export const MIX_AUTO_VERSION = 1;

export function validMixRoles(roles) {
  return (
    Array.isArray(roles) &&
    roles.length > 0 &&
    roles.length <= 16 &&
    new Set(roles).size === roles.length &&
    roles.every((role) => role !== "generic" && roleWeight(role) !== null)
  );
}

export function mixInputs(mix) {
  return Array.isArray(mix.inputs) ? mix.inputs : mix.input ? [mix.input] : [];
}

export function resolveMixFormat(mix, outputs, defaultReference) {
  const fixed = CHANNEL_LAYOUTS.find(({ id }) => id === mix.format);
  if (fixed) return { ...fixed, fallback: false };
  const output = mix.output && outputs.find(({ id }) => id === mix.output.id);
  const reference = mix.output ? (output ?? mix.output) : defaultReference;
  const roles = validMixRoles(reference?.referenceRoles)
    ? reference.referenceRoles
    : validMixRoles(mix.referenceRoles)
      ? mix.referenceRoles
      : null;
  const entry =
    roles &&
    CHANNEL_LAYOUTS.find(
      ({ roles: candidate }) =>
        candidate.length === roles.length && candidate.every((role) => roles.includes(role))
    );
  return {
    id: "follow",
    name: entry?.name ?? (roles ? "Custom" : "Stereo"),
    roles: entry?.roles ?? roles ?? ["L", "R"],
    referenceLabel: reference?.label,
    fallback: !roles,
  };
}

export function autoMixRoute(role, roles, named = true) {
  const has = (id) => roles.includes(id);
  if (has(role)) return [[role, 1]];
  if (role === "LFE") return [];
  if (!named || !role || role === "generic") return null;
  if (has("M")) {
    const stereo = autoMixRoute(role, ["L", "R"]);
    return stereo && [["M", stereo.reduce((sum, [, gain]) => sum + gain * G, 0)]];
  }
  if (role === "M" || role === "C")
    return has("C")
      ? [["C", 1]]
      : [
          ["L", G],
          ["R", G],
        ];
  if (role === "Cs") {
    const suffix = has("Lb") && has("Rb") ? "b" : has("Ls") && has("Rs") ? "s" : "";
    const gain = suffix ? G : 0.5;
    return [
      [`L${suffix}`, gain],
      [`R${suffix}`, gain],
    ];
  }
  if (["Ctf", "Ctm", "Ctr"].includes(role)) {
    return ["L", "R"].flatMap((side) =>
      autoMixRoute(side + role.slice(1), roles).map(([target, gain]) => [target, gain * G])
    );
  }
  const side = role[0];
  const surround = `${side}s`;
  const rear = `${side}b`;
  const topFront = `${side}tf`;
  const topRear = `${side}tr`;
  switch (role.slice(1)) {
    case "s":
    case "tf":
      return [[side, G]];
    case "b":
      return has(surround) ? [[surround, 1]] : [[side, G]];
    case "c":
      return has("C")
        ? [
            [side, G],
            ["C", G],
          ]
        : [[side, 1]];
    case "w":
      return has(surround)
        ? [
            [side, G],
            [surround, G],
          ]
        : [[side, 1]];
    case "tm":
      if (has(topFront) && has(topRear))
        return [
          [topFront, G],
          [topRear, G],
        ];
      if (has(topFront)) return [[topFront, G]];
      if (has(surround)) return [[surround, G]];
      if (has(rear)) return [[rear, G]];
      return [[side, 0.5]];
    case "tr":
      if (has(topFront)) return [[topFront, G]];
      if (has(rear)) return [[rear, G]];
      if (has(surround)) return [[surround, G]];
      return [[side, 0.5]];
    default:
      return null;
  }
}

export function applicationCaptureAvailable(application) {
  return (
    !isLinux() ||
    isWindows() ||
    application?.captureRoles === undefined ||
    validMixRoles(application.captureRoles)
  );
}

export function mixApplicationCaptureRoles(defaultReference, application = undefined) {
  if (!applicationCaptureAvailable(application)) return [];
  if (validMixRoles(application?.captureRoles)) return application.captureRoles;
  return applicationCaptureRolesForCount(isWindows() ? defaultReference?.channelCount : 2);
}

// Observed roles may be shared across Mixes; saved fallback roles belong to this Mix only.
export function mixApplicationRoles(mix, id, applications = []) {
  const live = applications.find((app) => app.id === id)?.captureRoles;
  const saved = mix.applicationRoles?.[id];
  if (!validMixRoles(live) && !isWindows() && isLinux()) {
    if (validMixRoles(saved)) return saved;
    // Saved Linux Mixes predating role persistence had an implicit L/R member plan.
    // Keep that unavailable member's plan so healthy members can still run.
    const savedRecord = Object.hasOwn(mix, "original") ? mix.original : mix;
    if (mix.id && savedRecord?.members?.some((member) => member.id === id)) return ["L", "R"];
    return [];
  }
  return live ?? saved;
}

export function mixRoutingSources(mix, outputs, defaultReference = undefined, applications = []) {
  const sources = [
    ...mixInputs(mix).map(({ id, label, channels }) => ({
      id,
      label,
      lanes: channels.map((channel) => ({
        key: String(channel),
        label: `Channel ${channel + 1}`,
        role: "M",
      })),
    })),
    ...mix.members.map(({ id, label }) => {
      const captureRoles = mixApplicationRoles(mix, id, applications);
      const applicationRoles = mixApplicationCaptureRoles(defaultReference, { captureRoles });
      return {
        id,
        label,
        applicationChannels: applicationRoles.length,
        captureRoles,
        lanes: applicationRoles.map((role) => ({
          key: role,
          label: role,
          role,
          application: true,
        })),
      };
    }),
  ];
  if (mix.output) {
    const live = outputs.find(({ id }) => id === mix.output.id);
    const roles = live?.mixOutputRoles ?? mix.output.roles ?? ["L", "R"];
    sources.push({
      ...mix.output,
      outputRoles: roles,
      lanes: roles.map((role) => ({ key: role, label: role, role })),
    });
  }
  return sources;
}

export function resolveMixLane(mix, sourceId, lane, format) {
  const destination = mix.routes?.[sourceId]?.[lane.key];
  const automatic = destination === undefined;
  const routing = automatic
    ? autoMixRoute(lane.role, format.roles, format.name !== "Custom" || lane.application === true)
    : destination === "off"
      ? []
      : [[destination, 1]];
  return {
    routing,
    valid: routing !== null && routing.every(([role]) => format.roles.includes(role)),
    automatic,
  };
}

export function isMixDestination(value) {
  return value === "off" || (typeof value === "string" && validMixRoles([value]));
}

export function withMixLaneDestination(routes, sourceId, lane, destination) {
  const next = { ...routes };
  const source = { ...next[sourceId] };
  if (destination === undefined) delete source[lane];
  else source[lane] = destination;
  if (Object.keys(source).length) next[sourceId] = source;
  else delete next[sourceId];
  return next;
}

export function compileMixRouting(mix, outputs, defaultReference, applications = []) {
  const format = resolveMixFormat(mix, outputs, defaultReference);
  const sources = mixRoutingSources(mix, outputs, defaultReference, applications);
  const routes = {};
  let outputRoles;
  let applicationChannels;
  const applicationRoles = {};
  for (const source of sources) {
    if (source.outputRoles) outputRoles = source.outputRoles;
    if (source.applicationChannels === 0) return null;
    if (validMixRoles(source.captureRoles)) {
      if (source.captureRoles.join(",") !== "L,R")
        applicationRoles[source.id] = source.captureRoles;
    } else if (source.applicationChannels && source.applicationChannels !== 2)
      applicationChannels = source.applicationChannels;
    const lanes = source.lanes.map((lane) => resolveMixLane(mix, source.id, lane, format));
    // Output overrides require repair if their native source role disappears.
    // Application overrides for inactive source lanes stay saved for a wider device.
    if (
      source.outputRoles &&
      Object.keys(mix.routes?.[source.id] ?? {}).some(
        (key) => !source.lanes.some((lane) => lane.key === key)
      )
    )
      return null;
    if (lanes.some(({ valid }) => !valid)) return null;
    routes[source.id] = lanes.map(({ routing }) =>
      routing.map(([role, gain]) => [format.roles.indexOf(role), gain])
    );
  }
  return {
    roles: format.roles,
    routes,
    outputRoles,
    applicationChannels,
    ...(Object.keys(applicationRoles).length && { applicationRoles }),
  };
}
