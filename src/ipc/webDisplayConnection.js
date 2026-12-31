import { startWebDisplayStats } from "./webDisplayStats.js";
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
    pageHidden = 4003,
    sharingEnded = 4004,
    viewerLimit = 4005;
  let socket,
    session,
    timer,
    stopped = false,
    suspended = false,
    timeout,
    delay = 500,
    canRetry = false,
    hasView = false;
  let stats;
  function stopStats() {
    stats?.stop();
    stats = undefined;
  }
  function retry(full = false) {
    canRetry = true;
    show(null, full ? "full" : hasView ? "lost" : "unavailable");
    timer = setTimeout(connect, delay);
    delay = Math.min(8000, delay * 2);
  }
  function connect() {
    if (stopped || suspended) return;
    let current;
    try {
      current = invitation
        ? new WebSocketImpl(url, ["plvs-view", invitation])
        : new WebSocketImpl(url);
    } catch {
      retry();
      return;
    }
    socket = current;
    current.binaryType = "arraybuffer";
    // Retire the socket before requesting close. A stalled peer can keep
    // the browser's closing handshake pending for another minute.
    function fail(code) {
      if (socket !== current) return;
      socket = null;
      clearTimeout(timeout);
      stopStats();
      retry();
      current.close(code);
    }
    function watch() {
      clearTimeout(timeout);
      timeout = setTimeout(() => fail(pageTimeout), 12000);
    }
    watch();
    let ready = false;
    const receive = createViewReceiver();
    current.onmessage = ({ data }) => {
      if (stopped || current !== socket) return;
      try {
        if (!ready) {
          const hello = JSON.parse(data);
          if (hello.type !== "hello" || !hello.session) throw Error("Missing session");
          if (session && session !== hello.session) {
            stop();
            show(null, "ended");
            return;
          }
          session = hello.session;
          ready = true;
          if (hello.pageStats === true) {
            stats = startWebDisplayStats((report) => {
              if (current !== socket || current.readyState !== 1 || current.bufferedAmount) return;
              current.send(JSON.stringify(report));
            });
          }
          return;
        }
        const start = stats?.arrival(data.byteLength);
        // Each binary message is complete UTF-8. Some WebKit builds limit the
        // cumulative input of a decoder even across non-streaming calls.
        const view = receive(decodePacket(new TextDecoder().decode(data)));
        stats?.processed(start);
        if (!view) return;
        watch();
        hasView = true;
        canRetry = false;
        delay = 500;
        show(view, undefined, stats?.commit);
      } catch (error) {
        console.error(error);
        fail(updateFailed);
      }
    };
    current.onclose = (event) => {
      if (stopped || socket !== current) return;
      stopStats();
      clearTimeout(timeout);
      socket = null;
      if (event?.code === sharingEnded) {
        stop();
        show(null, "ended");
      } else retry(event?.code === viewerLimit);
    };
  }
  function disconnect(code = 1000) {
    stopStats();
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
    suspended = true;
    canRetry = hasView;
    disconnect(pageHidden);
    show(null, hasView ? "lost" : "connecting");
  }
  connect();
  return {
    close: stop,
    retry() {
      // Retry stays visible while the automatic attempt waits for its first view.
      if (stopped || suspended || !canRetry) return;
      canRetry = false;
      disconnect();
      delay = 500;
      show(null, "connecting");
      connect();
    },
    suspend,
    resume() {
      if (!suspended || stopped) return;
      suspended = false;
      connect();
    },
  };
}
