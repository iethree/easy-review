import type { CheckContext, CiStatus, PullRequest } from "../shared/types.ts";
import { fetchChecks, fetchPullRequest, rerunChecks } from "./api.ts";

/** GitHub takes a moment to show the new runs, so the checks are read again only after this. */
export const RERUN_WAIT_MS = 3000;

export interface RerunResult {
  /** Null when the checks couldn't be read again, or new commits were pushed meanwhile. */
  refreshed: { ci: CiStatus; contexts: CheckContext[]; complete: boolean } | null;
  /** Why some of the runs weren't started again. */
  problem?: string;
}

/** Runs the failed jobs again, waits, and reads the checks afresh. Rejects at once if nothing could be rerun. */
export async function rerunAndRefresh(
  pr: Pick<PullRequest, "owner" | "name" | "number" | "headSha">,
  runIds: number[],
  waitMs = RERUN_WAIT_MS,
): Promise<RerunResult> {
  const [{ problem }] = await Promise.all([
    rerunChecks({ owner: pr.owner, name: pr.name, runIds }),
    new Promise((resolve) => setTimeout(resolve, waitMs)),
  ]);
  try {
    const [now, names] = await Promise.all([fetchPullRequest(pr), fetchChecks(pr, true)]);
    return { refreshed: now.headSha === pr.headSha ? { ci: now.ci, ...names } : null, problem };
  } catch {
    // The jobs were started all the same: the list's next refresh has their state.
    return { refreshed: null, problem };
  }
}
