export function newerSnapshot(a, b) {
  if (!a) return false;
  if (!b) return true;
  return a.stamp.generation !== b.stamp.generation
    ? a.stamp.generation > b.stamp.generation
    : a.stamp.revision > b.stamp.revision;
}

// Serialize one origin's gestures. A return to Live is an ordering boundary:
// a new click after it must get a new cut even if a seek is still in flight.
export function createSnapshotController({ request, publish, failed }) {
  let state = null;
  let latest = null;
  let release = false;
  let active = null;
  let disposed = false;
  let event = null;
  let unreadable = null;
  let accepted = null;

  function isUnreadable(selection) {
    return (
      unreadable != null &&
      selection?.stamp.generation === unreadable.generation &&
      selection.stamp.revision === unreadable.revision
    );
  }

  function observe(update) {
    if (disposed || !newerSnapshot(update, state)) return;
    if (active) {
      if (newerSnapshot(update, event)) event = update;
      return;
    }
    state = update;
    if (update.position) publish(update, null);
    else publish(null, null);
  }

  async function run() {
    while (!disposed && (release || latest)) {
      const intent = release ? null : latest;
      if (release) release = false;
      else latest = null;
      let attempted = null;
      try {
        if (!intent && !state) continue;
        if (!state || (intent && state.stamp.generation !== intent.generation)) {
          state = await request();
          // Cancelling an unsubmitted entry cannot release a peer's cut.
          if (release && intent) {
            release = false;
            if (!latest && state.position && !disposed) publish(state, null);
            continue;
          }
        }
        if (disposed) return;
        if (intent && (release || latest)) continue;
        if (intent && state.stamp.generation !== intent.generation) continue;
        // A lost release and a failed inspection leave state unknown. Compare
        // the newly inspected stamp before seeking into that same frozen cut.
        if (intent && isUnreadable(state)) {
          latest = intent;
          release = true;
          continue;
        }
        if (!intent && !state.position) continue;
        attempted = state;
        state = await request(
          state.stamp,
          intent?.targetMs ?? null,
          intent?.relative ? intent.offset * 1000 : null
        );
        // A matching time after reconciliation does not prove ownership.
        accepted = intent ? state : null;
      } catch (error) {
        // A reply can be lost after commit. Reconcile once, never retry a
        // stale action against a different reader's selection.
        try {
          state = await request();
        } catch {
          state = null;
        }
        // A confirmed return to Live still orders a later click after the
        // release, even if its reply was lost. Never seek over a peer's cut.
        // A rejected seek must not swallow a subsequent Return to Live.
        // Only release the exact revision we tried to move.
        release = Boolean(
          release &&
          intent &&
          attempted?.position &&
          state?.position &&
          attempted.stamp.generation === state.stamp.generation &&
          attempted.stamp.revision === state.stamp.revision
        );
        if (
          !state ||
          latest?.generation !== state.stamp.generation ||
          (!release && (intent || state.position))
        )
          latest = null;
        if (!disposed && (!state || (intent && !state.position))) failed(error);
      }
      if (disposed) return;
      if (newerSnapshot(event, state)) {
        state = event;
        latest = null;
        release = false;
      }
      event = null;
      if (!latest && !release) {
        publish(
          state?.position ? state : null,
          intent?.relative
            ? state?.position &&
              Math.abs(state.position.endMs - state.position.targetMs - intent.offset * 1000) < 1e-6
              ? intent
              : null
            : state?.position?.targetMs === intent?.targetMs
              ? intent
              : null
        );
      }
    }
  }

  function schedule() {
    if (!active) {
      active = Promise.resolve()
        .then(run)
        .finally(() => {
          active = null;
          if (event) {
            const pending = event;
            event = null;
            observe(pending);
          }
          if (!disposed && (release || latest)) return schedule();
        });
    }
    return active;
  }

  return {
    observe,
    redisplay() {
      // Source navigation does not own the Live cursor. An in-flight
      // operation publishes its own result when it settles.
      if (!disposed && !active && state?.position) publish(state, null);
    },
    restored(selection) {
      if (isUnreadable(selection)) unreadable = null;
    },
    async restoreFailed(selection) {
      // A failed follower must not dismiss another display's Snapshot.
      // Only release our own unchanged selection, using its original stamp.
      if (active) await active;
      if (disposed || state !== selection || active || latest || release || event) return;
      unreadable = selection.stamp;
      if (selection === accepted) {
        release = true;
        return schedule();
      }
    },
    select(intent) {
      latest = intent;
      return schedule();
    },
    clear() {
      if (!active && !state?.position) {
        latest = null;
        return;
      }
      latest = null;
      release = Boolean(state?.position || active);
      return schedule();
    },
    dispose() {
      disposed = true;
    },
  };
}
