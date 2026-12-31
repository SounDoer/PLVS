import { decode, openLinkedReader } from "./linkedReader.js";
import { workspace } from "./linkedWorkspace.js";
import { createPublisher } from "../../src/webDisplay/publisher.js";
import { projectConfig } from "../../src/webDisplay/projectView.js";
import { displayLayout } from "../../src/workspace/displayLayout.js";

const host = globalThis;
// Bare JavaScriptCore has no Encoding API. These synthetic headers are ASCII.
host.TextDecoder ??= class {
  decode(bytes) {
    if (bytes.some((v) => v > 127)) throw Error("Non-ASCII fixture");
    return String.fromCharCode(...bytes);
  }
};

const failed = (error) =>
  host.reply("error " + error + " " + String(error.stack).replaceAll("\n", " "));

host.begin = (body) => open(decode(body)).catch(failed);
async function open(cut) {
  let baseline;
  const stress = cut.state.boundary.streamId !== 3;
  const publisher = createPublisher(
    (ids, text) =>
      new Promise((resolve) => {
        host.accepted = (body) => resolve(JSON.parse(body));
        // Add inert whitespace during the stall to fill OS socket buffers too.
        const seq = Number(/"frameSequence":(\d+)/.exec(text)?.[1]);
        const padding = stress && seq >= 55 && seq < 135 ? " ".repeat(128 * 1024) : "";
        host.reply("P " + JSON.stringify(ids) + " " + (text ?? "") + padding);
      }),
    ({ data }) =>
      (baseline ??= projectConfig(displayLayout(workspace, null), data, { id: "plvs-dark" })),
    failed
  );
  const reader = await openLinkedReader(cut, {
    failed,
    ack: (seq) => host.reply("F " + seq),
    publish: (data) => publisher.update({ data }),
  });
  host.frame = (body) => reader.receive(decode(body));
  host.stop = (body) => reader.stop(decode(body));
  host.closeLinked = () => {
    publisher.close();
    void reader.detach().catch(failed);
  };
  host.reply("ready");
}
