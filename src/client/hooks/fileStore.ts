/**
 * Files at a commit, fetched to show the unchanged lines a diff leaves out.
 * A file is fetched the first time you ask to see more of it, and kept while
 * the page is open: a file at a commit never changes.
 */

import { useSyncExternalStore } from "react";
import type { FileResponse } from "../../shared/types.ts";

/** Where a diff's files are read from: its repository, at its head commit. */
export interface FileSource {
  owner: string;
  name: string;
  sha: string;
}

export type FileEntry =
  | { status: "loading" }
  | { status: "ready"; lines: string[] }
  | { status: "error"; message: string };

const entries = new Map<string, FileEntry>();
const listeners = new Map<string, Set<() => void>>();

function fileKey(source: FileSource, path: string): string {
  return `${source.owner}/${source.name}@${source.sha}:${path}`;
}

function set(key: string, entry: FileEntry): void {
  entries.set(key, entry);
  for (const fn of listeners.get(key) ?? []) fn();
}

/** Fetches the file, unless it's here or on its way; after a failure, asks again. */
export function requestFile(source: FileSource, path: string): void {
  const key = fileKey(source, path);
  const existing = entries.get(key);
  if (existing && existing.status !== "error") return;
  set(key, { status: "loading" });
  const params = new URLSearchParams({ owner: source.owner, name: source.name, sha: source.sha, path });
  void (async () => {
    try {
      const res = await fetch(`/api/file?${params}`);
      const json = (await res.json()) as FileResponse | { error: string };
      if (!res.ok || "error" in json) {
        set(key, { status: "error", message: "error" in json ? json.error : `HTTP ${res.status}` });
        return;
      }
      set(key, { status: "ready", lines: json.lines });
    } catch (err) {
      set(key, { status: "error", message: err instanceof Error ? err.message : "Network error" });
    }
  })();
}

/** One file, once something has asked for it; undefined until then. */
export function useFile(source: FileSource | null, path: string): FileEntry | undefined {
  const key = source ? fileKey(source, path) : "";
  return useSyncExternalStore(
    (onChange) => {
      if (!key) return () => {};
      let subs = listeners.get(key);
      if (!subs) {
        subs = new Set();
        listeners.set(key, subs);
      }
      subs.add(onChange);
      return () => {
        subs.delete(onChange);
        if (subs.size === 0) listeners.delete(key);
      };
    },
    () => (key ? entries.get(key) : undefined),
    () => undefined,
  );
}
