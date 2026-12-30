export interface T3Thread {
  id: string;
  title: string;
  linked: boolean;
}

export interface T3Project {
  path: string;
  threads: T3Thread[];
}

export interface Destination {
  path: string;
  threadId: string;
}

/** A disappeared override must never silently redirect to another thread. */
export function matchThread(project: T3Project, saved: Destination | null): string | null {
  if (saved) {
    return saved.path === project.path && project.threads.some((t) => t.id === saved.threadId)
      ? saved.threadId : null;
  }
  const matches = project.threads.filter((t) => t.linked);
  return matches.length === 1 ? matches[0]?.id ?? null : null;
}

export interface T3Receipt {
  threadId: string;
  delivery: "started" | "queued";
}
