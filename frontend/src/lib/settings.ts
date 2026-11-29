"use client";

// Per-browser preferences in localStorage. Every access is wrapped: private windows and blocked
// storage make it throw, and the UI must still work with the defaults.
import { useCallback, useSyncExternalStore } from "react";

import type { VoiceName } from "./types";

const EVENT = "rag:settings";

function write<T>(key: string, value: T): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage unavailable: the value only lives for this tab
    memory.set(key, value);
  }
  window.dispatchEvent(new Event(EVENT));
}

const memory = new Map<string, unknown>();

/** A persisted value shared by every component in the tab (and other tabs, via `storage`). */
export function useSetting<T>(key: string, fallback: T): [T, (v: T) => void] {
  const subscribe = useCallback((cb: () => void) => {
    window.addEventListener(EVENT, cb);
    window.addEventListener("storage", cb);
    return () => {
      window.removeEventListener(EVENT, cb);
      window.removeEventListener("storage", cb);
    };
  }, []);
  // Snapshot as a string so referential equality is stable between renders.
  const snapshot = useSyncExternalStore(
    subscribe,
    () => {
      try {
        const raw = window.localStorage.getItem(key);
        if (raw !== null) return raw;
      } catch {
        // fall through
      }
      return memory.has(key) ? JSON.stringify(memory.get(key)) : "";
    },
    () => "",
  );
  let value = fallback;
  if (snapshot !== "") {
    try {
      value = JSON.parse(snapshot) as T;
    } catch {
      // keep the default
    }
  }
  const set = useCallback((v: T) => write(key, v), [key]);
  return [value, set];
}

export const useMemorySetting = () => useSetting<boolean>("rag.useMemory", true);
export const useVoiceSetting = () => useSetting<VoiceName>("rag.voice", "nova");
export const useSidebarCollapsed = () => useSetting<boolean>("rag.sidebarCollapsed", false);
