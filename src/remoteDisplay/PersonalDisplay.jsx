import { useCallback, useEffect, useMemo, useState } from "react";
import { useLoudnessProfile } from "../hooks/LoudnessProfileContext.jsx";
import {
  observePersonalDisplay,
  publishPersonalDisplay,
  remoteAction,
  useRemoteStatus,
} from "../ipc/remoteDisplay.js";
import { createDisplayHoldMemory } from "../runtime/displayHoldMemory.js";
import { reconcileDisplayPreset, selectDisplayPreset } from "../runtime/displayPreset.js";
import { hasKnownModulesOnly } from "../workspace/panelInstances.js";
import { usePersonalControls } from "./usePersonalControls.js";
import { Reader } from "./Reader.jsx";
import { CableApproval } from "../components/RemoteDisplaySharing.jsx";
import { WindowsUsbGuide } from "../components/UsbConnection.jsx";

export default function PersonalDisplay(props) {
  useEffect(observePersonalDisplay, []);
  const status = useRemoteStatus();
  if (!status || !status.running) return null;
  return (
    <>
      {status.windows && <WindowsUsbGuide key={status.session} status={status} />}
      {status.approval ? <CableApproval key={status.approval} token={status.approval} /> : null}
      {status.devices.map(({ assigned, display }) =>
        assigned && display?.path ? (
          <Session key={display.connection} status={{ ...display, paired: assigned }} {...props} />
        ) : null
      )}
    </>
  );
}

function Session({ status, presets, workspace, panelPresentation, sourceLabel, showSummary }) {
  const controls = usePersonalControls(status);
  const { profiles, document: profileDocument } = useLoudnessProfile();
  const { list, blocked } = presets;
  const { request, revision, selected: id } = status;
  const memory = useMemo(createDisplayHoldMemory, []);
  const choices = useMemo(
    () => list.filter(hasKnownModulesOnly).map(({ id, name }) => ({ id, name })),
    [list]
  );
  useEffect(() => {
    if (!request) return;
    const allowed =
      !blocked && (request.preset === null || choices.some((item) => item.id === request.preset));
    remoteAction(allowed ? "accept" : "reject", request.token).catch(console.error);
  }, [request, choices, blocked]);

  // A saved update refreshes the selected view. Deletion detaches the
  // association and keeps its layout until the user makes a new choice.
  const [remembered, setRemembered] = useState(null);
  const selected = useMemo(() => {
    if (!id) return null;
    if (remembered?.id === id) {
      if (blocked) return remembered;
      const view = reconcileDisplayPreset(remembered.view, { list, profiles });
      return view === remembered.view ? remembered : { id, view };
    }
    if (blocked || !choices.some((item) => item.id === id)) return null;
    return { id, view: selectDisplayPreset(id, { list, profiles }) };
  }, [remembered, id, list, profiles, blocked, choices]);
  if (remembered !== selected) setRemembered(selected);
  useEffect(() => {
    if (id && !blocked && !selected && !request) {
      remoteAction("fallback", revision).catch(console.error);
    }
  }, [id, blocked, selected, request, revision]);
  const desktop = useMemo(
    () => ({ workspace, panelPresentation, profileDocument }),
    [workspace, panelPresentation, profileDocument]
  );
  const send = useCallback(
    (clients, packet) => publishPersonalDisplay(revision, clients, packet),
    [revision]
  );
  const personal = useMemo(
    () => ({
      revision,
      choices,
      blocked: !!blocked,
      // A fresh reader temporarily follows Desktop until the Library is
      // available. Keep the native selection untouched while editing.
      selected: selected?.id ?? null,
      detached: !!selected && !selected.view.presetId,
    }),
    [revision, choices, blocked, selected]
  );
  if (!status.path || (id && !selected && !blocked)) return null;
  return (
    <Reader
      connection={status.connection}
      profiles={profiles}
      desktop={selected ? null : desktop}
      selected={selected?.view ?? null}
      memory={memory}
      send={send}
      personal={personal}
      dashboard={{ controls, presets, sourceLabel, showSummary }}
    />
  );
}
