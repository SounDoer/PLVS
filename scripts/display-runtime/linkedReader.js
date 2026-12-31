import "./probe.js";
import { displayReaderInputs } from "../../src/runtime/displayReaderInputs.js";
import { createDisplayData } from "../../src/workspace/displayData.js";
import { workspace } from "./linkedWorkspace.js";
import { frameFromChannelMessage } from "../../src/ipc/frameWire.js";
import { openLiveReader } from "../../src/runtime/liveReader.js";

export const decode = (body) => frameFromChannelMessage(Uint8Array.fromBase64(body).buffer);

// Two distinct native registrations follow the single existing Workbench plan.
export async function openLinkedReader(cut, { ack, publish, failed }) {
  let state = cut.state,
    receive;
  const settings = {
    workspace,
    resolvedThemeId: "plvs-dark",
    followDesktop: true,
    historyRetentionSec: 0,
  };
  const project = createDisplayData();
  const reader = await openLiveReader({
    settings,
    failed,
    attach: async (requests, deliver) => {
      if (requests !== null) throw Error("Unexpected analysis");
      receive = deliver;
      return {
        state,
        async inspect() {
          return state;
        },
        async detach() {},
        async ack(stream, seq) {
          if (stream !== cut.state.boundary.streamId) throw Error("Wrong stream");
          ack(seq);
        },
      };
    },
    publish(view) {
      if (!view.displayAudio?.frameSequence) return;
      const inputs = displayReaderInputs(view, {
        ...settings,
        running: view.boundary.streamId != null,
      });
      const { data } = project(inputs);
      publish(data);
    },
  });
  function restore(cut) {
    const grid = cut.state.bandGridCentersHz;
    const saved = new Map(
      Object.entries(cut.panels).map(([id, [primary, secondary]]) => [
        id,
        { primary, secondary, key: cut.key, grid },
      ])
    );
    holds.reset();
    holds.restoreHolds(saved, grid);
  }
  const holds = reader.read().intake.liveSpectrumHolds;
  restore(cut);
  return {
    holds,
    restore,
    receive,
    detach: reader.detach,
    stop(packet) {
      state = packet.state;
      receive({ readerStateChanged: true });
    },
  };
}
