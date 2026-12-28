import { useEffect, useRef, useState } from "react";
import { sourceMixesStore } from "../persistence/index.js";
import { canSaveSourceMix, readSourceMixes, sourceMixName } from "../lib/sourceMixes.js";
import {
  MIX_AUTO_VERSION,
  mixInputs,
  mixApplicationRoles,
  validMixRoles,
  withMixLaneDestination,
} from "../lib/mixRouting.js";
import { replaceMixSource } from "../lib/mixReplacement.js";
import { isLinux } from "../lib/platform.js";
import { useBlockingEditor } from "./BlockingEditorsContext.jsx";
import { randomUuid } from "../lib/randomUuid.js";

export function useSourceMixes({
  supported,
  selectedId = undefined,
  onSelect,
  onError,
  applications = [],
  inputs = [],
  outputs = [],
}) {
  const read = () => readSourceMixes(sourceMixesStore.read());
  const [list, setList] = useState(read);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  // Keep missing members on their last known lanes so the remaining sources keep
  // their running measurement. Only applications referenced by a Mix need this history.
  const [previousRoles, setPreviousRoles] = useState(() => new Map());
  const routingApplications = [...applications];
  const retainedRoles = new Map();
  for (const mix of draft ? [...list, draft] : list) {
    for (const { id } of mix.members) {
      if (retainedRoles.has(id)) continue;
      const live = applications.find((app) => app.id === id);
      const liveRoles = live?.captureRoles;
      const captureRoles =
        liveRoles !== undefined && !validMixRoles(liveRoles) && isLinux()
          ? previousRoles.get(id)
          : (liveRoles ?? previousRoles.get(id));
      if (!captureRoles) continue;
      retainedRoles.set(id, captureRoles);
      if (!live) routingApplications.push({ id, captureRoles });
      else if (live.captureRoles !== captureRoles) {
        routingApplications[applications.indexOf(live)] = { ...live, captureRoles };
      }
    }
  }
  if (
    previousRoles.size !== retainedRoles.size ||
    [...retainedRoles].some(([id, roles]) => previousRoles.get(id) !== roles)
  ) {
    setPreviousRoles(retainedRoles);
  }
  useBlockingEditor("sourceMix", draft !== null, !saving);

  useEffect(() => {
    if (!supported) return;
    return sourceMixesStore.subscribe(() => setList(readSourceMixes(sourceMixesStore.read())));
  }, [supported]);

  function open(mix = null) {
    if (draft || writing.current) return;
    setDraft(
      mix
        ? { ...mix, inputs: mixInputs(mix), original: mix }
        : {
            id: null,
            previewId: `mix-${randomUuid()}`,
            name: "",
            members: [],
            inputs: [],
            original: null,
          }
    );
  }

  function toggle(member) {
    setDraft((current) => {
      if (!current || writing.current) return current;
      const members = current.members.some(({ id }) => id === member.id)
        ? current.members.filter(({ id }) => id !== member.id)
        : [...current.members, { id: member.id, label: member.label }];
      const routes = { ...current.routes };
      if (!members.some(({ id }) => id === member.id)) delete routes[member.id];
      return { ...current, members, routes };
    });
  }

  function toggleInputChannel(device, channel) {
    setDraft((current) => {
      if (!current || writing.current) return current;
      const inputs = mixInputs(current);
      const previous = inputs.find(({ id }) => id === device.id)?.channels ?? [];
      if (!previous.length && inputs.length >= 16) return current;
      const channels = previous.includes(channel)
        ? previous.filter((value) => value !== channel)
        : [...previous, channel].sort((a, b) => a - b);
      const routes = { ...current.routes, [device.id]: { ...current.routes?.[device.id] } };
      if (!channels.includes(channel)) delete routes[device.id][channel];
      if (!channels.length) delete routes[device.id];
      const nextInputs = previous.length
        ? inputs.flatMap((input) =>
            input.id !== device.id ? [input] : channels.length ? [{ ...input, channels }] : []
          )
        : [...inputs, { id: device.id, label: device.label, channels }];
      return { ...current, inputs: nextInputs, routes };
    });
  }

  function toggleOutput(device) {
    setDraft((current) => {
      if (!current || writing.current) return current;
      const routes = { ...current.routes };
      if (current.output) delete routes[current.output.id];
      return {
        ...current,
        output:
          current.output?.id === device.id
            ? null
            : {
                id: device.id,
                label: device.label,
                roles: device.mixOutputRoles ?? ["L", "R"],
                referenceRoles: device.referenceRoles,
              },
        routes,
      };
    });
  }

  function setRoutes(id, destinations) {
    setDraft((current) => {
      if (!current || writing.current) return current;
      const routes = destinations.reduce(
        (routes, [lane, destination]) =>
          withMixLaneDestination(routes, id, lane, destination ?? undefined),
        current.routes
      );
      return { ...current, routes };
    });
  }

  async function save({
    throwOnError = false,
    referenceRoles = undefined,
    output = draft?.output,
  } = {}) {
    if (writing.current || !draft || !canSaveSourceMix(draft)) return;
    writing.current = true;
    setSaving(true);
    try {
      const current = read();
      const existing = current.find(({ id }) => id === draft.id);
      if (draft.id && existing !== draft.original) {
        throw new Error(
          "This Mix was changed in another Workbench. Reopen it to edit the latest version."
        );
      }
      const applicationRoles = Object.fromEntries(
        draft.members.flatMap(({ id }) => {
          const roles = mixApplicationRoles(draft, id, routingApplications);
          return validMixRoles(roles) ? [[id, roles]] : [];
        })
      );
      const savedReferenceRoles = referenceRoles ?? draft.referenceRoles;
      const mix = {
        id: draft.id ?? draft.previewId,
        name: sourceMixName(draft),
        members: draft.members,
        ...(Object.keys(applicationRoles).length && { applicationRoles }),
        ...(output && { output }),
        ...(mixInputs(draft).length && { inputs: mixInputs(draft) }),
        format: draft.format ?? "follow",
        autoVersion: MIX_AUTO_VERSION,
        ...(draft.routes && { routes: draft.routes }),
        ...(validMixRoles(savedReferenceRoles) && { referenceRoles: savedReferenceRoles }),
      };
      await sourceMixesStore.persist({
        list: draft.id
          ? current.map((item) => (item.id === mix.id ? mix : item))
          : [...current, mix],
      });
      const saved = read();
      setList(saved);
      // Keep the preview in place until the Workbench has selected the saved Mix.
      try {
        await onSelect(mix.id);
      } catch (error) {
        // The Library write succeeded. A retry must update that record, even for a new Mix.
        setDraft({
          ...draft,
          ...mix,
          inputs: mixInputs(mix),
          original: saved.find(({ id }) => id === mix.id),
        });
        throw new Error(
          `The Mix was saved, but selecting it failed: ${error instanceof Error ? error.message : error}`,
          { cause: error }
        );
      }
      setDraft(null);
      return mix;
    } catch (error) {
      onError("Could Not Save Mix", error);
      if (throwOnError) throw error;
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  async function changeSavedMix(mix, replacement, errorTitle, throwOnError) {
    if (draft || writing.current) return;
    writing.current = true;
    try {
      const current = read();
      if (current.find(({ id }) => id === mix.id) !== mix)
        throw new Error("This Mix changed. Reopen Sources to review it.");
      const next = current.flatMap((item) =>
        item !== mix ? [item] : replacement ? [replacement] : []
      );
      await sourceMixesStore.persist({ list: next });
      setList(read());
      return next;
    } catch (error) {
      onError(errorTitle, error);
      if (throwOnError) throw error;
    } finally {
      writing.current = false;
    }
  }

  return {
    supported,
    selectedId,
    routingApplications,
    list,
    draft,
    saving,
    open,
    toggle,
    toggleInputChannel,
    toggleOutput,
    setRoutes,
    replaceSource: (sourceId, replacementId) =>
      setDraft((current) => {
        if (!current || writing.current) return current;
        return (
          replaceMixSource(current, sourceId, replacementId, { applications, inputs, outputs }) ??
          current
        );
      }),
    replaceDraft: (document) =>
      setDraft((current) => (current && !writing.current ? { ...current, ...document } : current)),
    setFormat: (format) =>
      setDraft((current) => (current && !writing.current ? { ...current, format } : current)),
    save,
    remove: (mix, throwOnError = false) =>
      changeSavedMix(mix, null, "Could Not Delete Mix", throwOnError),
    renameSaved: (mix, name) => changeSavedMix(mix, { ...mix, name }, "Could Not Rename Mix", true),
    rename: (name) => setDraft((current) => current && { ...current, name }),
    cancel: () => {
      if (!writing.current) setDraft(null);
    },
  };
}
