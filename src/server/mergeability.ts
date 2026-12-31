/** Whether GitHub would let you merge a pull request: the query, and how its answer is read. */

import { MERGE_METHODS, type Mergeability, type MergeMethod } from "../shared/merge.ts";

export const MERGEABILITY_QUERY = /* GraphQL */ `
  query Mergeability($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      viewerPermission
      squashMergeAllowed
      mergeCommitAllowed
      rebaseMergeAllowed
      pullRequest(number: $number) {
        state
        isDraft
        headRefOid
        mergeStateStatus
        isMergeQueueEnabled
      }
    }
  }
`;

export interface RawMergeability {
  viewerPermission?: string | null;
  squashMergeAllowed?: boolean;
  mergeCommitAllowed?: boolean;
  rebaseMergeAllowed?: boolean;
  pullRequest?: {
    state?: string;
    isDraft?: boolean;
    headRefOid?: string;
    mergeStateStatus?: string;
    isMergeQueueEnabled?: boolean;
  } | null;
}

const CAN_PUSH = new Set(["WRITE", "MAINTAIN", "ADMIN"]);

/** GitHub's merge states with every requirement met. UNSTABLE is only short of checks that aren't required. */
const MERGEABLE = new Set(["CLEAN", "HAS_HOOKS", "UNSTABLE"]);

const NOT_MERGEABLE: Record<string, string> = {
  BEHIND: "The branch is out of date with its base",
  BLOCKED: "A required review or check is missing",
  DIRTY: "The branch has conflicts with its base",
  DRAFT: "It's still a draft",
};

export function buildMergeability(raw: RawMergeability): Mergeability {
  const pr = raw.pullRequest ?? {};
  const status = pr.mergeStateStatus ?? "UNKNOWN";
  const allowed: Record<MergeMethod, boolean | undefined> = {
    squash: raw.squashMergeAllowed,
    merge: raw.mergeCommitAllowed,
    rebase: raw.rebaseMergeAllowed,
  };
  const methods = MERGE_METHODS.filter((method) => allowed[method]);

  // GitHub never works out the state of one that's merged or closed, so only an open one is waited for.
  const settled = pr.state !== "OPEN" || status !== "UNKNOWN";

  let blocker: string | null = null;
  if (pr.state === "MERGED") blocker = "It's already merged";
  else if (pr.state !== "OPEN") blocker = "It isn't open";
  else if (!CAN_PUSH.has(raw.viewerPermission ?? "")) blocker = "You don't have permission to merge in this repository";
  else if (pr.isDraft) blocker = "It's still a draft";
  // The merge API refuses these: they go through the queue, on GitHub.
  else if (pr.isMergeQueueEnabled) blocker = "Its base branch uses a merge queue; add it to the queue on GitHub";
  else if (methods.length === 0) blocker = "The repository allows no way of merging";
  else if (!settled) blocker = "GitHub is still working out whether it can be merged. Try again in a moment";
  else if (!MERGEABLE.has(status)) blocker = NOT_MERGEABLE[status] ?? "GitHub says it can't be merged yet";

  return { headSha: pr.headRefOid ?? "", blocker, settled, checksUnfinished: status === "UNSTABLE", methods };
}
