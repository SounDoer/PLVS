/**
 * An exclusive lease on the capture rig, shared by every clone, worktree and local user of the
 * machine (ADR 0039).
 *
 * VB-Cable, BlackHole and the test tone exist once per machine. Two runs at once sum their tones
 * and both read +6.02 dB, which is how the rig's 2026-10-15 soak was spoiled. The lease is a file
 * in one shared directory per machine, so a self-hosted runner's own clone sees it too: creating
 * it exclusively takes the rig, deleting it gives it back.
 *
 * It is advisory. It holds only while the rig is driven through the scripts that take it.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

export const LEASE_FILE_NAME = "plvs-capture-rig.lock";

/** A process start time read back from the OS differs from Node's own estimate by this much. */
const START_TIME_TOLERANCE_MS = 5000;

/** An unreadable lease younger than this may be one another process is still writing. */
const UNREADABLE_GRACE_MS = 10_000;

const UNKNOWN_HOLDER = {
  command: "an unidentified run",
  worktree: "unknown",
  pid: "?",
  startedAt: "?",
};

export class LeaseBusyError extends Error {
  constructor(holder) {
    super(`The capture rig is in use by ${describeHolder(holder)}.`);
    this.holder = holder;
  }
}

/** The one directory every clone and every local user on this machine takes the rig through. */
export function machineLeaseDirectory(platform = process.platform, env = process.env) {
  if (platform === "win32") return join(env.ProgramData ?? "C:\\ProgramData", "PLVS");
  if (platform === "darwin") return "/Users/Shared/PLVS";
  return "/var/tmp/plvs";
}

/** Creates the lease directory. On POSIX any local user may then create and remove the lease. */
export function ensureLeaseDirectory(
  directory,
  { platform = process.platform, chmod = chmodSync } = {}
) {
  // Only the run that creates the directory owns it; chmod on another user's would fail.
  const created = mkdirSync(directory, { recursive: true }) !== undefined;
  if (created && platform !== "win32") chmod(directory, 0o777);
  return directory;
}

export function leasePath(directory) {
  return join(directory, LEASE_FILE_NAME);
}

export function describeHolder(holder) {
  return `"${holder.command}" in ${holder.worktree} (pid ${holder.pid}, since ${holder.startedAt})`;
}

export function currentOwner({ worktree, command }) {
  return {
    pid: process.pid,
    processStartedAtMs: Math.round(Date.now() - process.uptime() * 1000),
    worktree,
    command,
    startedAt: new Date().toISOString(),
  };
}

/** Seconds in a `ps -o etime=` value, `[[dd-]hh:]mm:ss`, or null. */
export function parseElapsedSeconds(text) {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!match) return null;
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
  return ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
}

function processStartTimeMs(pid) {
  if (process.platform === "win32") {
    const result = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`,
      ],
      { encoding: "utf8", windowsHide: true }
    );
    if (result.status !== 0) return null;
    const parsed = Date.parse(result.stdout.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  // `lstart` is local wall time, which a DST fall-back repeats, so it can read an hour off and
  // mark a live holder dead. Elapsed time does not depend on the time zone.
  const result = spawnSync("ps", ["-o", "etime=", "-p", String(pid)], { encoding: "utf8" });
  if (result.status !== 0) return null;
  const elapsed = parseElapsedSeconds(result.stdout);
  return elapsed === null ? null : Date.now() - elapsed * 1000;
}

/**
 * Alive means the PID exists and started when the holder said it did: PIDs are reused, so a live
 * PID alone can belong to an unrelated process. A start time that cannot be read, as for another
 * user's process on Windows, counts as alive: taking a live rig is worse than clearing a dead
 * lease by hand.
 */
export function holderIsAlive(holder, { startTimeMs = processStartTimeMs } = {}) {
  // The lease directory is writable by every local user, so its contents are untrusted: a PID
  // that is not a positive integer never reaches a process query, and is held, not cleared.
  if (!Number.isInteger(holder.pid) || holder.pid <= 0) return true;
  try {
    process.kill(holder.pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return false;
  }
  if (!Number.isFinite(holder.processStartedAtMs)) return true;
  const started = startTimeMs(holder.pid);
  if (started === null) return true;
  return Math.abs(started - holder.processStartedAtMs) <= START_TIME_TOLERANCE_MS;
}

function readHolder(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function leaseAgeMs(path) {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch {
    return Infinity;
  }
}

function sameHolder(a, b) {
  return a?.pid === b?.pid && a?.startedAt === b?.startedAt;
}

/**
 * Takes the lease or throws `LeaseBusyError`. A lease whose holder is gone is removed and the
 * create retried once. An unreadable lease is busy while it is young, because its holder may be
 * between creating and writing it, and stale once it is old.
 */
export function acquireLease(path, owner, { isAlive = holderIsAlive, ageMs = leaseAgeMs } = {}) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(path, "wx");
      try {
        writeSync(fd, JSON.stringify(owner));
      } finally {
        closeSync(fd);
      }
      return { path, owner };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const holder = readHolder(path);
    if (holder ? isAlive(holder) : ageMs(path) < UNREADABLE_GRACE_MS) {
      throw new LeaseBusyError(holder ?? UNKNOWN_HOLDER);
    }
    // Remove only the stale lease just read, not one another process took in the meantime. Two
    // unreadable leases compare equal, so an unreadable one must also still be old: a contender
    // that replaced it may not have written its own yet.
    const current = readHolder(path);
    const stillStale = holder
      ? sameHolder(current, holder)
      : current === null && ageMs(path) >= UNREADABLE_GRACE_MS;
    if (stillStale) {
      try {
        unlinkSync(path);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  throw new LeaseBusyError(readHolder(path) ?? UNKNOWN_HOLDER);
}

/** Retries `acquireLease` until it succeeds, reporting the holder once. */
export async function waitForLease(path, owner, { isAlive, pollMs = 5000, onBusy, signal } = {}) {
  let reported = false;
  for (;;) {
    signal?.throwIfAborted();
    try {
      return acquireLease(path, owner, { isAlive });
    } catch (error) {
      if (!(error instanceof LeaseBusyError)) throw error;
      if (!reported) onBusy?.(error.holder);
      reported = true;
    }
    await wait(pollMs, undefined, { signal });
  }
}

/** Gives the lease back, unless it has meanwhile passed to someone else. */
export function releaseLease(lease) {
  if (!lease || !sameHolder(readHolder(lease.path), lease.owner)) return;
  try {
    unlinkSync(lease.path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
