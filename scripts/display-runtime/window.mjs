import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

function summarize(rows, low, high, hidden, unordered) {
  const seen = new Set();
  let reversed = 0,
    firstLongAt;
  let prior;
  let max = 0,
    long = 0,
    n = 0,
    wrong = 0,
    repeats = 0;
  for (const [seq, time, concealed] of rows) {
    if (seq < low || seq > high) continue;
    if (concealed !== undefined && hidden !== concealed) wrong++;
    if (prior) {
      assert.ok(time >= prior[1]);
      if (seq < prior[0]) {
        assert.ok(unordered, "Reader order reversed");
        reversed++;
      }
      if (seen.has(seq)) {
        repeats++;
        continue;
      }
      const gap = time - prior[1];
      max = Math.max(max, gap);
      if (gap >= 100) {
        firstLongAt ??= seq;
        long++;
      }
    }
    seen.add(seq);
    n++;
    prior = [seq, time];
  }
  return { n, max: +max.toFixed(2), long, firstLongAt, wrong, repeats, reversed };
}

export function windowProbe(host, script, page, seconds, state, delivery) {
  assert.ok(["direct", "fetch"].includes(delivery));
  assert.ok(["hidden", "minimized"].includes(state));
  assert.ok([5, 15, 100].includes(seconds));
  const text = execFileSync(host, [script, page, String(seconds), state, delivery], {
    encoding: "utf8",
    timeout: (2 * seconds + 35) * 1000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const { web, native, peers } = JSON.parse(text);
  const hold = seconds * 50;
  const total = 500 + hold * 2;
  const show = ["visible", state, "restored", "quiet"];
  const bounds = [0, 250, 250 + hold, 500 + hold, total];
  const origin = new Map(native.source);
  const phases = show.map((phase, index) => {
    // Ignore half a second at both edges, including the deliberate pause
    // for WebKit shutdown before the independent no-traffic hold.
    const low = bounds[index] + 26,
      high = bounds[index + 1] - 25;
    const traces =
      index === 3 ? { source: native.source, sent: native.sent } : { ...native, ...web.traces };
    const stats = Object.entries(traces).map(([key, rows]) => [
      key,
      summarize(rows, low, high, index % 2 === 1, key === "response" || key === "completed"),
    ]);
    const delays = native.sent
      .filter(([seq]) => seq >= low && seq <= high)
      .map(([seq, time]) => time - origin.get(seq))
      .sort((a, b) => a - b);
    const p95Ms = delays.length ? +delays[Math.ceil(delays.length * 0.95) - 1].toFixed(2) : null;
    return { phase, expected: high - low + 1, p95Ms, ...Object.fromEntries(stats) };
  });
  const readers = [...web.peers, ...peers].map(({ ack, last, output }) => [ack, last, output.n]);
  console.log(JSON.stringify({ seconds, delivery, phases, readers }));
  assert.equal(web.peers.length, 2);
  for (const p of web.peers) {
    assert.deepEqual([p.ack, p.last], [total - hold, total - hold]);
  }
  assert.deepEqual([peers[0].ack, peers[0].last], [total, total]);
  for (const phase of phases) {
    assert.equal(phase.source.n, phase.expected);
    if (phase.input) {
      if (delivery === "fetch") {
        for (const key of ["request", "completed", "response"])
          assert.equal(phase[key].n, phase.expected, key);
      }
      assert.equal(phase.input.n, phase.expected);
      assert.equal(phase.input.wrong, 0, phase.phase + " visibility");
    }
    assert.equal(phase.sent.n, phase.expected, phase.phase + " external updates");
    assert.equal(phase.sent.long, 0, phase.phase + " external stalls");
  }
}
