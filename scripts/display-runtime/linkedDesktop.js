// The window uses the same fixture adapter in a different heap.
import { createRoot } from "react-dom/client";
import { decode, openLinkedReader } from "./linkedReader.js";
import { ids } from "./linkedWorkspace.js";

const host = globalThis;
const reply = (line) => host.webkit.messageHandlers.probe.postMessage(line);
const root = createRoot(document.body.appendChild(document.createElement("div")));
let desktop, final;
function differences(holds, cut) {
  let count = 0;
  for (const id of ids) {
    const hold = holds.read(id, cut.key);
    for (const [i, row] of [hold.primary, hold.secondary].entries()) {
      const source = cut.panels[id][i];
      if (row.length !== source.length) throw Error("Desktop grid mismatch");
      for (let j = 0; j < row.length; j++) if (!Object.is(row[j], source[j])) count++;
    }
  }
  return count;
}
host.desktopFrame = async (kind, body) => {
  const input = decode(body);
  if (kind === "W") {
    await desktop?.detach();
    desktop = await openLinkedReader(input, {
      failed: (error) => reply("error " + error),
      ack: (seq) => reply("D " + seq + " " + Number(document.hidden)),
      publish(data) {
        const { displayAudio, liveSpectrumHolds } = data.frameData;
        root.render(String(displayAudio.frameSequence));
        if (!data.historyData.running) {
          if (differences(liveSpectrumHolds, final)) throw Error("Unrepaired Desktop Hold");
          reply("settled");
        }
      },
    });
    reply("attached");
  } else if (kind === "T") {
    final = input;
    reply("missing " + differences(desktop.holds, final));
    desktop.restore(final);
    desktop.stop(final);
  } else desktop.receive(input);
};
reply("ready");
