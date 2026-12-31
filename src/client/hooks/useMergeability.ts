import { useCallback, useEffect, useRef, useState } from "react";
import type { Mergeability } from "../../shared/merge.ts";
import type { PullRequest, ReviewEvent } from "../../shared/types.ts";

/** Long enough that moving through the list with `j` held down asks GitHub nothing. */
const SETTLE_MS = 300;
/** How often it's asked again while the pull request is on screen: checks finish, others approve. */
const POLL_MS = 60 * 1000;

/**
 * Whether the pull request on screen can be merged; null until GitHub has
 * said. Asked again when its row is refreshed, when you review it, when you
 * come back to the app, and every minute. For a component keyed by pull request.
 */
export function useMergeability(pr: PullRequest, reviewed: ReviewEvent | undefined) {
  const [data, setData] = useState<Mergeability | null>(null);
  // Only the latest answer counts: an older one can land after it.
  const requestId = useRef(0);
  const { owner, name, number } = pr;

  const load = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const params = new URLSearchParams({ owner, name, number: String(number) });
      const res = await fetch(`/api/mergeability?${params}`);
      if (!res.ok) return;
      const next = (await res.json()) as Mergeability;
      // While GitHub works it out again, the last answer stands; merging checks once more anyway.
      if (id === requestId.current) setData((last) => (next.settled ? next : (last ?? next)));
    } catch {
      /* Next time round. */
    }
  }, [owner, name, number]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a refreshed row or a review you post can change the answer
  useEffect(() => {
    const id = setTimeout(() => void load(), SETTLE_MS);
    return () => clearTimeout(id);
  }, [load, pr, reviewed]);

  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible") void load();
    };
    const id = setInterval(check, POLL_MS);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", check);
      requestId.current++;
    };
  }, [load]);

  return { mergeability: data, recheck: load };
}
