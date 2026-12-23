"use client";

import { useSyncExternalStore } from "react";

/**
 * One shared 10s interval for every `RelativeTime` instance on the page,
 * instead of each instance running its own 5s `setInterval`
 * (`_components/relative-time.tsx`, before this module existed).
 */
const TICK_MS = 10_000;

let tick = 0;
let intervalId: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function ensureInterval() {
  if (intervalId != null || typeof window === "undefined") return;
  intervalId = setInterval(() => {
    tick++;
    for (const listener of listeners) listener();
  }, TICK_MS);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  ensureInterval();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && intervalId != null) {
      clearInterval(intervalId);
      intervalId = null;
    }
  };
}

function getSnapshot() {
  return tick;
}

function getServerSnapshot() {
  return 0;
}

/** Re-renders the calling component every 10s, sharing one interval across
 * every subscriber instead of one timer per component instance. */
export function useRelativeTimeTick() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
