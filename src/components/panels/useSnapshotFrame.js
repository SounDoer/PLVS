import { useLayoutEffect, useRef } from "react";

// Keep only the last committed drawing for this panel. Never feed a held
// frame back into the cursor, history resolver or measurement readouts.
export function useSnapshotFrame(key, result) {
  const last = useRef(null);
  const pending = result?.readState === "pending";
  useLayoutEffect(() => {
    if (!pending) {
      last.current = result && !result.missing && !result.readState ? { key, result } : null;
    } else if (last.current?.key !== key) {
      last.current = null;
    }
  }, [key, pending, result]);

  // Only a new resolver result drives rendering. Read the previous commit
  // as a fallback without scheduling a second render on every cursor move.
  // eslint-disable-next-line react-hooks/refs
  const previous = pending ? last.current : null;
  const holding = previous?.key === key;
  return { frame: holding ? previous.result : result, holding };
}
