import { useEffect, useEffectEvent, useState } from "react";
import { attachLiveReader } from "../ipc/liveReader.js";
import { useStoppedDisplay } from "./DisplaySnapshotContext.jsx";
import { useMeterRuntime } from "./MeterRuntimeContext.jsx";
import { openLiveReader } from "./liveReader.js";
// One subscription per connection, including while the Workbench reviews a File.
// A replacement connection must never consume the previous reader's last publication.
export function useDisplayReader(connection, settings, holdMemory = null, onPublication = null) {
  const [publication, setPublication] = useState(null);
  // A transport may consume an established Live view without waiting for
  // React. Keep its observer current without replacing the registration.
  const publish = useEffectEvent((owner, memory, view) => {
    if (owner !== connection || memory !== holdMemory) return;
    setPublication({ connection: owner, holdMemory: memory, view });
    onPublication?.(view);
  });
  const [subscription, setSubscription] = useState(null);
  const { liveIntakeRef } = useMeterRuntime();
  const stopped = useStoppedDisplay();
  const readStopped = useEffectEvent(() => stopped);
  const currentSettings = useEffectEvent(() => settings);
  useEffect(() => {
    if (!connection) return;
    const controller = new AbortController();
    const { signal } = controller;
    let retry;
    const open = async () => {
      const initial = currentSettings();
      try {
        const reader = await openLiveReader({
          attach: attachLiveReader,
          settings: initial,
          holdMemory,
          desktopInstruments: liveIntakeRef.current,
          readStopped: () => readStopped(),
          signal,
          publish: (view) => publish(connection, holdMemory, view),
        });
        if (!signal.aborted) setSubscription({ connection, holdMemory, reader, applied: initial });
      } catch (error) {
        if (signal.aborted) return;
        console.error("Cannot attach display reader", error);
        retry = setTimeout(open, 2000);
      }
    };
    void open();
    return () => {
      clearTimeout(retry);
      controller.abort();
      setPublication(null);
      setSubscription(null);
    };
  }, [connection, liveIntakeRef, holdMemory]);

  useEffect(() => {
    if (
      !subscription ||
      subscription.connection !== connection ||
      subscription.holdMemory !== holdMemory ||
      subscription.applied === settings
    )
      return;
    let cancelled = false;
    let retry;
    // A stream boundary can be installing when controls change. Retry only
    // the newest configuration, without reopening the reader or its history.
    const apply = async () => {
      try {
        await subscription.reader.configure(settings);
        // A control can change back to the original value during an install.
        // Record the actual result even if its effect has already been superseded.
        setSubscription((active) =>
          active?.reader === subscription.reader ? { ...active, applied: settings } : active
        );
      } catch (error) {
        if (cancelled) return;
        if (error.message !== "Live reader unavailable") {
          console.error("Cannot configure display reader", error);
          return;
        }
        retry = setTimeout(apply, 50);
      }
    };
    void apply();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [subscription, connection, holdMemory, settings]);

  return {
    view:
      publication?.connection === connection && publication?.holdMemory === holdMemory
        ? publication.view
        : null,
    reader:
      subscription?.connection === connection && subscription?.holdMemory === holdMemory
        ? subscription.reader
        : null,
  };
}
