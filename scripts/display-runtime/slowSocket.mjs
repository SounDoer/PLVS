// Suspend only this socket's event loop. The server must bound its queue.
import { parentPort, workerData } from "node:worker_threads";
const socket = new globalThis.WebSocket(workerData.address, workerData.options);
socket.binaryType = "arraybuffer";
let delayed = false;
socket.onmessage = ({ data }) => {
  if (typeof data !== "string") {
    if (!delayed && data.byteLength >= 128 * 1024) {
      delayed = true;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
    }
    parentPort.postMessage({ data }, [data]);
  } else parentPort.postMessage({ data });
};
parentPort.on("message", (code) => socket.close(code));
socket.onclose = ({ code }) => {
  parentPort.postMessage({ code });
  parentPort.close();
};
