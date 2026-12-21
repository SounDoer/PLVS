// One ordered inbox per native registration. Hold credit while installing a
// boundary or a configuration. The native window bounds early messages too.
export function createLiveDelivery({
  stream,
  install,
  deliver,
  ready = () => {},
  failed = console.error,
}) {
  let connection;
  let closed = false;
  let observing = true;
  let dirty = false;
  let waiting = [];
  let current;
  let frames = 0;
  let losses = 0;

  function consume(message) {
    const id = message.liveBoundary?.streamId;
    if (closed || id == null || id !== stream()) return;
    if (id !== current) {
      current = id;
      frames = losses = 0;
    }
    const { seq, lossSeq } = message;
    if (lossSeq ? lossSeq <= losses : !(seq > frames)) return;
    if (lossSeq) losses = lossSeq;
    else frames = seq;
    const stale = deliver(message, frames + losses) === false;
    if (stale || lossSeq || message.ackRequested || seq % 6 === 0) {
      void connection.ack(id, seq ?? 0, lossSeq).catch((error) => {
        if (!closed) failed(error);
      });
    }
  }

  async function settle() {
    try {
      while (!closed && dirty) {
        dirty = false;
        const state = await connection.inspect();
        if (!closed) await install(state);
      }
    } finally {
      observing = false;
      if (!closed) {
        const batch = waiting;
        waiting = [];
        ready();
        for (const message of batch) consume(message);
      }
    }
  }

  return {
    get observing() {
      return observing;
    },
    receive(message) {
      if (closed || !message) return;
      if (message.readerStateChanged) {
        dirty = true;
        if (!observing) {
          observing = true;
          void settle().catch((error) => {
            if (!closed) failed(error);
          });
        }
      } else if (observing) waiting.push(message);
      else consume(message);
    },
    async start(registration) {
      connection = registration;
      await install(connection.state);
      await settle();
    },
    async configure(change) {
      if (closed || observing) throw new Error("Live reader unavailable");
      observing = true;
      try {
        await change();
      } finally {
        await settle();
      }
    },
    close() {
      closed = true;
      waiting = [];
    },
  };
}
