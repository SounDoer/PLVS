// Browser half of the isolated macOS window probe. Use real WebKit timers.
import { createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import "./probe.js";

const host = globalThis;
const traces = { input: [], effect: [], direct: [], react: [] };
function sample(name, seq) {
  traces[name].push([seq, performance.now(), document.hidden]);
}

const root = createRoot(document.body.appendChild(document.createElement("div")));
function Reading({ data, publisher }) {
  const seq = data.frameData.displayAudio.frameSequence;
  useEffect(() => {
    sample("effect", seq);
    publisher.update({ data });
  }, [seq, data, publisher]);
  return String(seq);
}

host.renderReading = (data, publisher) => root.render(createElement(Reading, { data, publisher }));
host.observeSend = (index, seq) => sample(index ? "react" : "direct", seq);
let next = 1;
const pending = new Set();
function deliver(seq) {
  sample("input", seq);
  host.input(seq, performance.now());
}
async function read(seq) {
  traces.request ??= [];
  traces.response ??= [];
  sample("request", seq);
  const response = await fetch("probeinput://fixture/" + seq);
  sample("response", seq);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== 30040 || new DataView(bytes).getUint32(0, true) !== seq)
    throw Error("Mismatched response");
  pending.add(seq);
  while (pending.delete(next)) deliver(next++);
}
host.tick = (seq, useFetch) => {
  if (useFetch) {
    if (seq - next >= 120) throw Error("Window input credit exhausted");
    read(seq).catch((error) => host.webkit.messageHandlers.probe.postMessage(String(error)));
  } else deliver(seq);
};
host.collect = () => {
  root.unmount();
  host.retire();
  return JSON.stringify({ traces, peers: JSON.parse(host.finish()) });
};

host.start(2, "encode").then(() => {
  host.webkit.messageHandlers.probe.postMessage(host.ready ? "ready" : host.error);
});
