import { decodePacket } from "../webDisplay/wire.js";
import { createViewReceiver } from "../webDisplay/receiveView.js";

export function webDisplaySocketUrl(location) {
  return (location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host + "/ws";
}

export function openWebDisplayConnection(
  url,
  { WebSocketImpl = WebSocket, show, invitation = "" }
) {
  // Private WebSocket close codes identify page exits without sending error text.
  const pageTimeout = 4001,
    updateFailed = 4002,
    pageHidden = 4003;
  let socket,
    session,
    timer,
    stopped = false,
    suspended = false,
    timeout,
    delay = 500;
  const listeners = new Set();
  const decoder = new TextDecoder();
  function connect() {
    if (stopped || suspended) return;
    const current = invitation
      ? new WebSocketImpl(url, ["plvs-view", invitation])
      : new WebSocketImpl(url);
    socket = current;
    current.binaryType = "arraybuffer";
    function watch() {
      clearTimeout(timeout);
      timeout = setTimeout(() => current.close(pageTimeout), 12000);
    }
    watch();
    let ready = false;
    const receive = createViewReceiver();
    current.onmessage = ({ data }) => {
      if (stopped || current !== socket) return;
      watch();
      try {
        if (!ready) {
          const hello = JSON.parse(data);
          if (hello.type !== "hello" || !hello.session) throw Error("Missing session");
          if (session && session !== hello.session) {
            stop();
            show(null, "This Workbench is no longer sharing.");
            return;
          }
          session = hello.session;
          ready = true;
          return;
        }
        const view = receive(decodePacket(decoder.decode(data)));
        if (!view) return;
        delay = 500;
        for (const listener of listeners) listener(data.byteLength);
        show(view);
      } catch (error) {
        console.error(error);
        current.close(updateFailed);
      }
    };
    current.onclose = () => {
      if (stopped || socket !== current) return;
      clearTimeout(timeout);
      socket = null;
      show(
        null,
        session
          ? "Reconnecting to PLVS…"
          : "Unable to join. Check that sharing is on, the link is current and a viewer slot is available."
      );
      timer = setTimeout(connect, delay);
      delay = Math.min(8000, delay * 2);
    };
  }
  function disconnect(code = 1000) {
    suspended = true;
    clearTimeout(timeout);
    clearTimeout(timer);
    const current = socket;
    socket = null;
    current?.close(code);
  }
  function stop() {
    stopped = true;
    disconnect();
  }
  // The browser can cache the page as it stands and show it again after sharing has ended.
  function suspend() {
    if (stopped) return;
    disconnect(pageHidden);
    show(null, "Reconnecting to PLVS…");
  }
  connect();
  return {
    close: stop,
    suspend,
    resume() {
      if (!suspended || stopped) return;
      suspended = false;
      connect();
    },
    subscribeArrivals(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send(report) {
      if (socket?.readyState === 1 && report.type === "stats") socket.send(JSON.stringify(report));
    },
  };
}
