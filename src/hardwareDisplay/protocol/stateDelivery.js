import { deviceInterfaceSize } from "../layout/interfaceSize.js";
import { deviceSelectionPositions } from "../panels/historyWindow.js";
import { renderDeviceFileName } from "./fileNameImage.js";
import { buildDeviceState } from "./content.js";

// One instance per Welcome. A revision covers the complete State, including
// Snapshot and Stop changes that do not start a new history generation.
export function createStateDelivery(maxWidth = 0) {
  const imageState = { maxWidth, name: null, fontPx: 0, id: 0, image: null };
  let revision = 0;
  let context = null;
  let reports = 0;
  let interval = 2;
  let scoped = false;
  let stale;
  return {
    get fontPx() {
      return imageState.fontPx;
    },

    accepts(request, current) {
      if (request.stateRevision != null) scoped = true;
      return context === current && (!scoped || request.stateRevision === revision);
    },

    // Native delivery handles missing generations (including lost history).
    // Repair a missed Header in place, leaving the panel streams untouched.
    needsRefresh(status) {
      if (status.stateRevision != null) scoped = true;
      const rejected = status.staleMeasures > (stale ?? 0);
      stale = status.staleMeasures;
      if (!context || (status.generation != null && status.generation !== context.generation)) {
        reports = 0;
        return false;
      }
      if (
        imageState.image &&
        status.fileNameImageId != null &&
        status.fileNameImageId !== imageState.id
      )
        return true;
      if (status.stateRevision == null) {
        // Legacy receivers cannot acknowledge a Stop or a return to Live.
        reports = rejected ? 0 : reports + 1;
        return reports >= 5;
      }
      if (status.stateRevision === revision) {
        reports = 0;
        interval = 2;
        return false;
      }
      if (++reports < interval) return false;
      interval = Math.min(interval * 2, 16);
      return true;
    },

    build(now, display, panels, times, configRevision, retry) {
      if (!retry || now.actionContext !== context) {
        revision = (revision % 0xffffffff) + 1;
        interval = 2;
        context = now.actionContext;
      }
      reports = 0;
      const transport = now.transport();
      let header = now.header;
      if (display.dashboard) {
        header = {
          ...header,
          name: "",
          status: transport.state.statusLabel,
          value: "",
          busy: transport.busy,
          canClear: transport.canClear,
        };
      } else if (imageState.maxWidth && now.fileName) {
        const fontPx = display.followsInterfaceSize
          ? deviceInterfaceSize(now.interfaceSize, display)[2]
          : 16;
        if (imageState.name !== now.fileName || imageState.fontPx !== fontPx) {
          imageState.name = now.fileName;
          imageState.fontPx = fontPx;
          const image = renderDeviceFileName(now.fileName, imageState.maxWidth, fontPx);
          imageState.image = image;
          if (image) {
            imageState.id = (imageState.id % 0xffffffff) + 1;
            header = { ...header, nameImageId: imageState.id, nameImage: image };
          }
        } else if (imageState.image) {
          header = {
            ...header,
            nameImageId: imageState.id,
            ...(retry && { nameImage: imageState.image }),
          };
        }
      } else {
        imageState.name = null;
        imageState.image = null;
      }
      return {
        ...buildDeviceState({
          generation: now.generation,
          running: now.running,
          elapsedMs: transport.elapsedMs,
          snapshotMs: transport.snapshotMs,
          pendingSnapshot:
            !!display.dashboard && now.snapshotActive && transport.snapshotMs == null,
          selectionPositions: deviceSelectionPositions(now, panels, times, configRevision),
          header,
        }),
        stateRevision: revision,
      };
    },
  };
}
