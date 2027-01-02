/** Rerunning failed checks: which GitHub Actions runs they belong to. */

import type { CheckContext } from "./types.ts";

export interface RerunChecksRequest {
  owner: string;
  name: string;
  /** The workflow runs whose failed jobs to run again. */
  runIds: number[];
}

export interface RerunChecksResponse {
  ok: true;
  /** Why some of the runs weren't started again, when others were. */
  problem?: string;
}

/** More runs than the checks card can list failures from. */
export const MAX_RERUNS = 30;

export function isFailed(check: CheckContext): boolean {
  return check.state === "FAILURE" || check.state === "ERROR";
}

/**
 * The workflow run a check is a job of, from its link; null for a check that
 * isn't one of this repository's GitHub Actions jobs. Only those can be rerun
 * with your token: another app's checks are its own to start.
 */
export function workflowRunId(check: CheckContext, owner: string, name: string): number | null {
  const match = check.url?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)(?:[/?#]|$)/);
  if (match?.[1]?.toLowerCase() !== `${owner}/${name}`.toLowerCase()) return null;
  const id = Number(match[2]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** The runs to start again for the failures among `checks`, each once, and how many failures aren't in any. */
export function failedRuns(
  checks: readonly CheckContext[],
  owner: string,
  name: string,
): { runIds: number[]; elsewhere: number } {
  const runIds = new Set<number>();
  let elsewhere = 0;
  for (const check of checks) {
    if (!isFailed(check)) continue;
    const id = workflowRunId(check, owner, name);
    if (id === null) elsewhere++;
    else runIds.add(id);
  }
  return { runIds: [...runIds], elsewhere };
}
