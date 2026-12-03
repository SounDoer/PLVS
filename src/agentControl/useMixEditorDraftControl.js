import { useState } from "react";
import { canSaveSourceMix, isMixInputId } from "../lib/sourceMixes.js";
import {
  compileMixRouting,
  mixApplicationRoles,
  mixInputs,
  resolveMixFormat,
} from "../lib/mixRouting.js";
import { EditorDraftRegistryError, useEditorDraftSurface } from "./EditorDraftContext.jsx";
import { mixDraftDocument } from "./mixDraftControl.js";

export function useMixDraftGeneration(draft) {
  const [version, setVersion] = useState(() => ({ draft, generation: 0 }));
  if (version.draft !== draft) setVersion({ draft, generation: version.generation + 1 });
  return version.generation;
}

export function mixEditorState(owner, applications, outputs, defaultOutputReference) {
  const { draft } = owner;
  const routingDraft = owner.routingDraft ?? draft;
  const routingApplications = owner.routingApplications ?? applications;
  const format = resolveMixFormat(routingDraft, outputs, defaultOutputReference);
  const followFormat =
    format.id === "follow"
      ? format
      : resolveMixFormat({ ...routingDraft, format: "follow" }, outputs, defaultOutputReference);
  const compiled = compileMixRouting(
    routingDraft,
    outputs,
    defaultOutputReference,
    routingApplications
  );
  const document = mixDraftDocument(draft);
  const original = mixDraftDocument(
    draft.original
      ? { ...draft.original, inputs: mixInputs(draft.original) }
      : { id: null, name: "", members: [], inputs: [] }
  );
  return {
    routingDraft,
    routingApplications,
    format,
    followFormat,
    compiled,
    canSave: canSaveSourceMix(draft) && Boolean(compiled),
    document,
    dirty: JSON.stringify(document) !== JSON.stringify(original),
    stale:
      owner.stale ??
      Boolean(
        draft.id && owner.list && owner.list.find(({ id }) => id === draft.id) !== draft.original
      ),
    saveDraft: (throwOnError = false) =>
      owner.save({
        throwOnError,
        referenceRoles: followFormat.fallback ? undefined : followFormat.roles,
        output: routingDraft.output,
      }),
  };
}

export function useMixEditorDraftControl({
  owner,
  applications,
  inputs,
  outputs,
  defaultOutputReference,
  mixPreviewActive,
  surfaceId,
  draftGeneration,
  state,
}) {
  const { draft, saving } = owner;
  const { document, dirty, stale, format, canSave, routingApplications, saveDraft } = state ?? {};
  const inputDevices = inputs.filter(({ id, channels }) => isMixInputId(id) && channels > 0);
  useEditorDraftSurface({
    active: Boolean(draft && owner.replaceDraft),
    kind: "mix",
    surfaceId,
    controller: draft && {
      inspectDraft: () => ({
        document,
        draftGeneration,
        dirty,
        stale,
        mix: {
          resolvedFormat: format.name,
          roles: format.roles,
          canSave,
          previewActive: mixPreviewActive,
        },
        inventory: {
          applications,
          originalApplicationIds: draft.original?.members.map(({ id }) => id) ?? [],
          routingApplications: [
            ...routingApplications.map((app) => ({
              ...app,
              captureRoles: mixApplicationRoles(draft, app.id, routingApplications),
            })),
            ...Object.entries(draft.applicationRoles ?? {})
              .filter(([id]) => !routingApplications.some((app) => app.id === id))
              .map(([id, captureRoles]) => ({ id, captureRoles })),
          ],
          inputs: inputDevices,
          outputs,
          defaultOutputReference,
        },
      }),
      commitDraftDocument: (next) => {
        if (saving) throw new EditorDraftRegistryError("transitionInProgress");
        owner.replaceDraft(next);
      },
      saveForControl: async () => {
        if (saving || !canSave) throw new EditorDraftRegistryError("draftActionUnavailable");
        const saved = await saveDraft(true);
        if (!saved) throw new EditorDraftRegistryError("draftActionUnavailable");
        return {
          changed:
            (owner.selectedId !== undefined && owner.selectedId !== saved.id) ||
            !draft.original ||
            JSON.stringify(saved) !== JSON.stringify(draft.original),
          savedId: saved.id,
          document: mixDraftDocument({ ...saved, inputs: mixInputs(saved) }),
        };
      },
    },
  });
}
