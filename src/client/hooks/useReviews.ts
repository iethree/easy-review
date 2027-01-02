import { useCallback, useEffect, useRef, useState } from "react";
import type { PullRequest, ReviewsResponse, Settings } from "../../shared/types.ts";
import { type UpdateCi, withCi } from "../ciUpdates.ts";
import { dueOnReturn, lingering } from "../queuePoll.ts";
import { reset as resetDiffs } from "./diffStore.ts";

interface State {
  data: ReviewsResponse | null;
  /** Rows a background fetch no longer had, kept until you refresh: see `lingering`. */
  kept: PullRequest[];
  loading: boolean;
  error: string | null;
}

/** How often the queue is fetched again in the background, while the app is in view. */
const POLL_MS = 2 * 60 * 1000;

const NO_ROWS: PullRequest[] = [];

export function useReviews(settings: Settings) {
  const [state, setState] = useState<State>({ data: null, kept: NO_ROWS, loading: true, error: null });
  // Guards against an in-flight response from a superseded query landing last.
  const requestId = useRef(0);
  /** A fetch you asked for (or the first one) is on its way: a poll waits for it. */
  const loadingRef = useRef(false);
  /** When the latest fetch started: coming back to the app waits a minute from it. */
  const startedAt = useRef(0);

  const { includeTeamRequests } = settings;

  const fetchQueue = useCallback(
    async (fresh: boolean) => {
      const params = new URLSearchParams({ teams: includeTeamRequests ? "1" : "0" });
      if (fresh) params.set("fresh", "1");
      const res = await fetch(`/api/reviews?${params}`);
      const json = (await res.json()) as ReviewsResponse | { error: string };
      if (!res.ok || "error" in json) throw new Error("error" in json ? json.error : `HTTP ${res.status}`);
      return json;
    },
    [includeTeamRequests],
  );

  const load = useCallback(
    async (fresh: boolean) => {
      const id = ++requestId.current;
      startedAt.current = Date.now();
      loadingRef.current = true;
      setState((s) => ({ ...s, loading: true, error: null }));
      try {
        const json = await fetchQueue(fresh);
        if (id !== requestId.current) return;
        setState({ data: json, kept: NO_ROWS, loading: false, error: null });
        if (fresh) resetDiffs();
      } catch (err) {
        if (id !== requestId.current) return;
        setState({
          data: null,
          kept: NO_ROWS,
          loading: false,
          error: err instanceof Error ? err.message : "Network error",
        });
      } finally {
        if (id === requestId.current) loadingRef.current = false;
      }
    },
    [fetchQueue],
  );

  /**
   * The queue again from GitHub, quietly: new pull requests, and ones whose
   * review was asked for again, come in; rows that left stay until you
   * refresh. A failure leaves the list as it is.
   */
  const poll = useCallback(async () => {
    if (loadingRef.current) return;
    const id = ++requestId.current;
    startedAt.current = Date.now();
    try {
      const json = await fetchQueue(true);
      if (id !== requestId.current) return;
      setState((s) => {
        if (!s.data) return { data: json, kept: NO_ROWS, loading: false, error: null };
        const kept = lingering([...s.data.pullRequests, ...s.kept], json.pullRequests);
        return { ...s, data: json, kept: kept.length > 0 ? kept : NO_ROWS };
      });
    } catch {
      /* Next time round. */
    }
  }, [fetchQueue]);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, POLL_MS);
    // Back to the app: its tab shown again, or its window focused — switching
    // from another app to a window that stayed visible only fires the second.
    const onReturn = () => {
      if (document.visibilityState === "visible" && dueOnReturn(Date.now(), startedAt.current)) void poll();
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [poll]);

  const refresh = useCallback(() => load(true), [load]);

  const updateCi = useCallback<UpdateCi>((pr, ci) => {
    setState((s) => ({
      ...s,
      data: s.data && { ...s.data, pullRequests: withCi(s.data.pullRequests, pr, ci) },
      kept: withCi(s.kept, pr, ci),
    }));
  }, []);

  return { ...state, refresh, updateCi };
}
