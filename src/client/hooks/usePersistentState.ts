import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { type Parse, readPersisted } from "../persisted.ts";

function read<T>(key: string, parse: Parse<T>, fallback: T): T {
  try {
    return readPersisted(localStorage.getItem(key), parse, fallback);
  } catch {
    return fallback;
  }
}

/**
 * useState, kept in localStorage under `key` so it survives a restart.
 * `parse` checks what's stored; anything it rejects reads as `fallback`.
 * The setter is useState's own, so it keeps its identity across renders and
 * is safe to list in effect and callback dependencies.
 */
export function usePersistentState<T>(key: string, fallback: T, parse: Parse<T>): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => read(key, parse, fallback));

  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage disabled — the value just won't survive a restart */
    }
  }, [key, value]);

  return [value, setValue];
}
