import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

// Reuse publishes the existing local data. Colocated adds the same extra
// intake as split, while keeping its input and timers on the local queue.
const placements = ["reuse", "colocated", "split"];

export function compare(host, script) {
  function run(placement, readers, workload) {
    const lines = execFileSync(host, [script, placement, String(readers), workload], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 12000,
    })
      .trim()
      .split("\n");
    const row = JSON.parse(lines.pop());
    if (placement === "colocated") row.local.push(row.peers.pop());
    assert.equal(row.local.length, placement === "reuse" ? 0 : 1);
    assert.equal(row.peers.length, readers);
    const count = { trace: 75, pause: 150, cost: 200 }[workload];
    for (const peer of [...row.peers, ...row.local]) {
      assert.deepEqual([peer.input.n, peer.ack, peer.last], [count, count, count]);
    }
    if (workload === "trace") {
      const packets = Array.from({ length: readers }, () => []);
      for (const line of lines) {
        const tab = line.indexOf("\t");
        const group = packets[Number(line.slice(0, tab))];
        const packet = JSON.parse(line.slice(tab + 1));
        assert.equal(packet.frame.audio.frameSequence, group.length + 1);
        assert.equal(typeof packet.frame.now, "number");
        delete packet.frame.now;
        group.push(packet);
      }
      for (const group of packets) assert.equal(group.length, count);
      return packets;
    }
    assert.equal(lines.length, 0);
    console.log(JSON.stringify({ placement, readers, workload, ...row }));
    for (const peer of row.peers) {
      const gaps = workload === "pause" && placement !== "split" ? 3 : 0;
      assert.equal(peer.output.long, gaps);
      if (!gaps) assert.equal(peer.output.n, count);
    }
    if (workload === "pause") {
      const local = row.local[0] ?? row.peers[0];
      assert.equal(local.input.long, 3);
    }
  }

  for (const readers of [1, 3]) {
    const reference = run("reuse", readers, "trace");
    for (const placement of placements.slice(1)) {
      const packets = run(placement, readers, "trace");
      for (const [index, group] of packets.entries()) {
        for (const [i, packet] of group.entries()) {
          assert.deepEqual(
            packet,
            reference[index][i],
            `${placement} audience ${index} packet ${i + 1}`
          );
        }
      }
    }
    console.log(JSON.stringify({ workload: "trace", readers, matched: readers * 75 * 2 }));
  }
  for (const placement of placements) run(placement, 3, "pause");
  // Rotate order so every option runs first, second and third.
  for (let i = 0; i < placements.length; i++) {
    for (const readers of i % 2 ? [3, 1] : [1, 3]) {
      for (const name of [...placements.slice(i), ...placements.slice(0, i)]) {
        run(name, readers, "cost");
      }
    }
  }
}
