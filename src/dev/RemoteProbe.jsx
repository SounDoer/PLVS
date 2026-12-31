import { useEffect, useMemo, useState } from "react";
import { useLoudnessProfile } from "../hooks/LoudnessProfileContext.jsx";
import { observeRemoteProbe, publishRemoteProbe } from "../ipc/remoteProbe.js";
import { selectDisplayPreset } from "../runtime/displayPreset.js";
import { Reader } from "../remoteDisplay/Reader.jsx";

// The isolated Mac chooses one saved Preset. Both paths share this reader.
// A missing or ambiguous name must never silently mirror the desktop.
export default function RemoteProbe({ presets }) {
  const [name, setName] = useState(null);
  useEffect(() => observeRemoteProbe(setName), []);
  const { profiles } = useLoudnessProfile();
  const { list, blocked } = presets;
  const selected = useMemo(() => {
    if (!name || blocked) return null;
    const matches = list.filter((item) => item.name === name);
    if (matches.length !== 1) return null;
    try {
      return selectDisplayPreset(matches[0].id, { list, profiles });
    } catch (error) {
      console.error(error);
      return null;
    }
  }, [name, list, profiles, blocked]);
  return selected ? (
    <Reader selected={selected} profiles={profiles} send={publishRemoteProbe} />
  ) : null;
}
