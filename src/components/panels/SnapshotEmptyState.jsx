import { SNAPSHOT_NO_DATA_MESSAGE } from "../../lib/panelEmptyMessages.js";
import { cn } from "@/lib/utils";

/**
 * Empty state shown when a panel's request key has no history at the selected snapshot time
 * because the request did not exist yet.
 */
/** @param {{ message: string, className?: string }} props */
export function SnapshotEmptyState({ message, className }) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 items-center justify-center px-4 text-center text-[length:var(--ui-fs-axis)] text-muted-foreground",
        className
      )}
    >
      {message}
    </div>
  );
}

export { SNAPSHOT_NO_DATA_MESSAGE };

export function SnapshotReadState({ state }) {
  const message =
    state === "pending"
      ? "Loading history…"
      : state === "failed"
        ? "Could not read history"
        : SNAPSHOT_NO_DATA_MESSAGE;
  return <SnapshotEmptyState message={message} />;
}
