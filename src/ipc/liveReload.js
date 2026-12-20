import { liveAttachment } from "./commands.js";

// One inspection per document. Device selection and transport must see the
// same source, even when persisted preferences predate the running capture.
let pending = null;

export async function prepareLiveReload(seedSettings = null) {
  for (const delay of [0, 80, 160, 320, 640, 1280]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      pending = await liveAttachment();
      await seedSettings?.(pending?.history?.retentionSec, pending?.measurementSettings);
      return;
    } catch (error) {
      pending = { error: String(error) };
      if (!String(error).includes("Another source change is in progress")) return;
    }
  }
}

export function reloadDevice() {
  return pending?.boundary?.streamId ? pending.continuationKey?.[0] : pending?.selectedDeviceId;
}

export function takeLiveReload() {
  const attachment = pending;
  pending = null;
  return attachment;
}
