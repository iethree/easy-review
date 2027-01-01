import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isActive,
  isBusy,
  reviewKey,
  type AiReviewConfig,
  type AiReviewJob,
  type AiReviewSummary,
  type CheckoutsResponse,
  type LocalStatus,
  type RemoveCheckoutsResult,
} from "../../shared/aiReview.ts";
import { splitReview, type Finding } from "../../shared/findings.ts";
import type { ReviewFindings } from "../findingsOnDiff.ts";

export type AiReviewDetail = AiReviewJob & { resumeCommand: string | null };

/** What New review asks the server for. */
export type NewReviewRequest = { owner: string; name: string; reviewers: string[] } & (
  | { kind: "pr"; number: number; adhoc: true }
  | { kind: "diff"; base: string; head: string }
  | { kind: "repo"; head: string }
);

export async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

type Integrations = Pick<AiReviewConfig, "t3Enabled" | "kbanEnabled">;

const FAST = 1_500;
const SLOW = 30_000;

/**
 * Local Claude and Codex reviews. `available` is false until the server has
 * reported its status, and whenever neither the claude nor the codex CLI can
 * be found; every robot in the UI hides accordingly.
 */
export function useLocalReviews(onFinished: (job: AiReviewSummary) => void) {
  const [status, setStatus] = useState<LocalStatus | null>(null);
  const [t3Enabled, setT3Enabled] = useState(false);
  const [kbanEnabled, setKbanEnabled] = useState(false);
  const configVersion = useRef(0);
  useEffect(() => {
    const changed = (config: Partial<Integrations>) => {
      configVersion.current++;
      if (config.t3Enabled !== undefined) setT3Enabled(config.t3Enabled);
      if (config.kbanEnabled !== undefined) setKbanEnabled(config.kbanEnabled);
    };
    configListeners.add(changed);
    return () => { configListeners.delete(changed); };
  }, []);
  const [supported, setSupported] = useState(false);
  const [jobs, setJobs] = useState<AiReviewSummary[]>([]);
  const previous = useRef(new Map<string, AiReviewSummary>());
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  useEffect(() => {
    let alive = true;
    fetch("/api/local/status")
      .then(async (res) => {
        if (!alive) return;
        if (!res.ok) return; // Leave local features hidden.
        setStatus((await res.json()) as LocalStatus);
        setSupported(true);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    // Reuse the ordinary review refresh to pick up changes from other windows.
    const version = ++configVersion.current;
    const result = await call<{ jobs: AiReviewSummary[] } & Integrations>("/api/local/reviews").catch((error) => {
      if (version === configVersion.current) {
        setT3Enabled(false);
        setKbanEnabled(false);
      }
      throw error;
    });
    if (version === configVersion.current) {
      setT3Enabled(result.t3Enabled === true);
      setKbanEnabled(result.kbanEnabled === true);
    }
    const next = result.jobs;
    const before = previous.current;
    const after = new Map<string, AiReviewSummary>();
    // Keep the same object for anything that hasn't changed, so the list rows
    // that show it (memoised) don't re-render on every poll.
    const merged = next.map((job) => {
      const old = before.get(job.id);
      const kept = old && old.updatedAt === job.updatedAt ? old : job;
      after.set(job.id, kept);
      if (old && isActive(old.status) && !isActive(job.status)) finishedRef.current(job);
      return kept;
    });
    previous.current = after;
    setJobs((current) =>
      current.length === merged.length && current.every((j, i) => j === merged[i]) ? current : merged,
    );
  }, []);

  // Answering a question counts: its answer is polled for like a review.
  const anyActive = jobs.some(isBusy);

  useEffect(() => {
    if (!supported) return;
    void refresh().catch(() => {});
    const id = setInterval(() => void refresh().catch(() => {}), anyActive ? FAST : SLOW);
    return () => clearInterval(id);
  }, [supported, anyActive, refresh]);

  const { byPr, reviewsByPr } = useMemo(() => groupByPr(jobs), [jobs]);

  const start = useCallback(
    /** No reviewers: the server uses the first. */
    async (pr: { owner: string; name: string; number: number }, reviewers?: string[], followUp?: { t3Head: string; adhoc: boolean }) => {
      await call("/api/local/reviews", {
        method: "POST",
        body: JSON.stringify({ owner: pr.owner, name: pr.name, number: pr.number, reviewers, ...followUp }),
      });
      await refresh();
    },
    [refresh],
  );

  /** Any pull request, diff or repository (see NewReview); the reviews it started. */
  const startTarget = useCallback(
    async (target: NewReviewRequest) => {
      const { jobs: started } = await call<{ jobs: AiReviewSummary[] }>("/api/local/reviews", {
        method: "POST",
        body: JSON.stringify(target),
      });
      await refresh();
      return started;
    },
    [refresh],
  );

  const cancel = useCallback(
    async (id: string) => {
      await call(`/api/local/reviews/${id}/cancel`, { method: "POST" });
      await refresh();
    },
    [refresh],
  );

  const remove = useCallback(
    async (id: string) => {
      await call(`/api/local/reviews/${id}`, { method: "DELETE" });
      await refresh();
    },
    [refresh],
  );

  /** A follow-up question, in the session that wrote the review. */
  const ask = useCallback(
    async (id: string, question: string, quote?: string) => {
      await call(`/api/local/reviews/${id}/chat`, { method: "POST", body: JSON.stringify({ question, quote }) });
      await refresh();
    },
    [refresh],
  );

  /** A question for a review under way, to address before it finishes. */
  const question = useCallback(
    async (id: string, text: string) => {
      await call(`/api/local/reviews/${id}/questions`, { method: "POST", body: JSON.stringify({ question: text }) });
      await refresh();
    },
    [refresh],
  );

  const stopChat = useCallback(
    async (id: string) => {
      await call(`/api/local/reviews/${id}/chat/stop`, { method: "POST" });
      await refresh();
    },
    [refresh],
  );

  return {
    /** The server can run reviews, and the claude or codex CLI was found. */
    available: supported && (status?.claude.available === true || status?.codex?.available === true),
    /** The server has reported its status (the CLIs may still be missing). */
    supported,
    t3Enabled,
    kbanEnabled,
    status,
    jobs,
    byPr,
    reviewsByPr,
    start,
    startTarget,
    cancel,
    remove,
    ask,
    question,
    stopChat,
  };
}

/**
 * For each pull request: the latest review by each reviewer (by name), and
 * one review to stand for them all on its robot — one still running if any
 * is, then one that failed, then the latest.
 */
export function groupByPr(jobs: readonly AiReviewSummary[]) {
  // A pull request's under its prKey; a diff's or a repository's under what it's of (see rowKey).
  return groupReviews(jobs, reviewKey);
}

/** As groupByPr, for whatever the key groups by — what reviews are of, for one. */
export function groupReviews(jobs: readonly AiReviewSummary[], keyOf: (job: AiReviewSummary) => string) {
  const latest = new Map<string, Map<string, AiReviewSummary>>();
  for (const job of jobs) {
    const key = keyOf(job);
    const reviewers = latest.get(key) ?? new Map<string, AiReviewSummary>();
    latest.set(key, reviewers);
    const existing = reviewers.get(job.reviewerId);
    if (!existing || job.createdAt > existing.createdAt) reviewers.set(job.reviewerId, job);
  }

  const reviewsByPr = new Map<string, AiReviewSummary[]>();
  const byPr = new Map<string, AiReviewSummary>();
  for (const [key, reviewers] of latest) {
    const list = [...reviewers.values()].sort(
      (a, b) => a.reviewerName.localeCompare(b.reviewerName) || a.createdAt.localeCompare(b.createdAt),
    );
    reviewsByPr.set(key, list);
    const newest = list.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
    const shown =
      list.find((j) => isActive(j.status)) ??
      list.find((j) => j.status === "failed") ??
      // A cancelled review is idle only if nothing else has been done.
      list.filter((j) => j.status !== "cancelled").reduce<AiReviewSummary | undefined>(
        (a, b) => (!a || b.createdAt > a.createdAt ? b : a),
        undefined,
      ) ??
      newest;
    byPr.set(key, shown);
  }
  return { byPr, reviewsByPr };
}

/** The full job — review text, activity, paths — for the one being looked at. */
export function useReviewDetail(summary: AiReviewSummary | undefined) {
  const [detail, setDetail] = useState<AiReviewDetail | null>(null);
  const id = summary?.id;
  const version = summary?.updatedAt;

  // biome-ignore lint/correctness/useExhaustiveDependencies: version (updatedAt) is the trigger to refetch
  useEffect(() => {
    if (!id) {
      setDetail(null);
      return;
    }
    let alive = true;
    call<AiReviewDetail>(`/api/local/reviews/${id}`)
      .then((d) => alive && setDetail(d))
      .catch(() => alive && setDetail(null));
    return () => {
      alive = false;
    };
    // Re-fetched whenever the polled summary says the job changed.
  }, [id, version]);

  return detail?.id === id ? detail : null;
}

/**
 * The last save sent. Settings has more than one section that edits the
 * config, each loading it when it opens: one opened just after another closed
 * waits for that one's save, rather than loading what it replaces.
 */
let lastSave: Promise<unknown> = Promise.resolve();
const configListeners = new Set<(config: Partial<Integrations>) => void>();
function notifyConfig(config: Partial<Integrations>) {
  for (const listener of configListeners) listener(config);
}

export function useLocalConfig(enabled: boolean) {
  const [config, setConfig] = useState<AiReviewConfig | null>(null);
  const [saving, setSaving] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (!enabled) return;
    lastSave
      .catch(() => {})
      .then(() => call<AiReviewConfig>("/api/local/config"))
      .then(setConfig)
      .catch(() => setConfig(null));
  }, [enabled]);

  const pending = useRef<AiReviewConfig | null>(null);

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    // Hide disabled actions immediately. Only enable them after a successful save.
    notifyConfig({ t3Enabled: next.t3Enabled ? undefined : false, kbanEnabled: next.kbanEnabled ? undefined : false });
    // Serialize saves so an earlier edit cannot race a switch-off.
    const save = lastSave.catch(() => {}).then(() =>
      call<AiReviewConfig>("/api/local/config", { method: "PUT", body: JSON.stringify(next) }),
    );
    lastSave = save;
    save.then((saved) => {
      if (lastSave === save) notifyConfig(saved);
      if (!pending.current) setSaving("saved");
    }).catch(() => {
      if (lastSave === save) notifyConfig({ t3Enabled: false, kbanEnabled: false });
      setSaving("error");
    });
  }, []);

  /** Applies at once, saves shortly after typing stops. */
  const update = useCallback(
    (next: AiReviewConfig, immediate = false) => {
      setConfig(next);
      setSaving("saving");
      pending.current = next;
      clearTimeout(timer.current);
      if (immediate) flush();
      else timer.current = setTimeout(flush, 700);
    },
    [flush],
  );

  // The settings modal unmounts this when it closes. Save what's pending
  // rather than dropping it — closing right after typing must not lose edits.
  useEffect(() => flush, [flush]);

  return { config, update, saving };
}

/** What every review is told whatever the settings say; it changes only with the mode. */
export function useFixedInstructions(yolo: boolean | undefined) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (yolo === undefined) return;
    lastSave
      .catch(() => {})
      .then(() => call<{ text: string }>("/api/local/config/fixed"))
      .then((r) => setText(r.text))
      .catch(() => setText(null));
  }, [yolo]);
  return text;
}

/** What's checked out, for Settings → Checkouts. Sizes arrive a moment after the list. */
export function useCheckouts(enabled: boolean) {
  const [data, setData] = useState<CheckoutsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());
  // Only the latest load may write, so a slow size check can't bring back
  // checkouts that were removed while it ran.
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const list = await call<CheckoutsResponse>("/api/local/checkouts");
      if (mine !== seq.current) return;
      // Keep sizes already known while they're measured again.
      setData((prev) => {
        const known = new Map(prev?.checkouts.map((c) => [c.path, c.sizeBytes]) ?? []);
        return {
          ...list,
          checkouts: list.checkouts.map((c) => ({ ...c, sizeBytes: known.get(c.path) ?? null })),
        };
      });
      setError(null);
      const sized = await call<CheckoutsResponse>("/api/local/checkouts?sizes=1");
      if (mine === seq.current) setData(sized);
    } catch (err) {
      if (mine === seq.current) setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load]);

  const remove = useCallback(
    async (paths: string[]): Promise<RemoveCheckoutsResult> => {
      setRemoving((prev) => new Set([...prev, ...paths]));
      try {
        return await call<RemoveCheckoutsResult>("/api/local/checkouts/remove", {
          method: "POST",
          body: JSON.stringify({ paths }),
        });
      } finally {
        setRemoving((prev) => {
          const next = new Set(prev);
          for (const path of paths) next.delete(path);
          return next;
        });
        void load();
      }
    },
    [load],
  );

  return { data, error, removing, remove };
}

/**
 * The findings of each finished review, for the diff to show on their lines:
 * every reviewer's, in the order given. Each review is fetched once, and again
 * when its summary says it changed; one that can't be read has none.
 */
export function useReviewFindings(reviews: readonly AiReviewSummary[]): ReviewFindings[] {
  const done = useMemo(() => reviews.filter((r) => r.status === "done"), [reviews]);
  const [loaded, setLoaded] = useState<Map<string, { version: string; findings: Finding[] }>>(() => new Map());
  const versions = done.map((r) => `${r.id}@${r.updatedAt}`).join(",");

  // biome-ignore lint/correctness/useExhaustiveDependencies: `versions` stands for `done`, and is the trigger to refetch
  useEffect(() => {
    let alive = true;
    for (const r of done) {
      if (loaded.get(r.id)?.version === r.updatedAt) continue;
      call<AiReviewDetail>(`/api/local/reviews/${r.id}`)
        .then((d) => (d.review ? splitReview(d.review).findings : []))
        .catch((): Finding[] => [])
        .then((findings) => {
          if (alive) setLoaded((prev) => new Map(prev).set(r.id, { version: r.updatedAt, findings }));
        });
    }
    return () => {
      alive = false;
    };
  }, [versions]);

  // Kept the same while nothing in it changes — the list is polled — so the
  // diff's memoised files don't all render again on every poll.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `versions` stands for `done`
  return useMemo(
    () =>
      done.flatMap((r) => {
        const findings = loaded.get(r.id)?.findings;
        return findings && findings.length > 0
          ? [{ review: { id: r.id, headSha: r.headSha }, reviewerId: r.reviewerId, reviewerName: r.reviewerName, findings }]
          : [];
      }),
    [versions, loaded],
  );
}
