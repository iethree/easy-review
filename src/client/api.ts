import type { MergeRequest } from "../shared/merge.ts";
import type { RerunChecksRequest, RerunChecksResponse } from "../shared/checks.ts";
import type { CheckContext, PullRequest, ReviewEvent, SubmitReviewRequest } from "../shared/types.ts";

export async function submitReview(input: SubmitReviewRequest): Promise<{ state: string; url: string }> {
  const res = await fetch("/api/review", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const json = (await res.json()) as { ok?: boolean; state?: string; url?: string; error?: string };
  if (!res.ok || json.error) throw new Error(json.error ?? `Review failed (${res.status})`);
  return { state: json.state ?? "", url: json.url ?? "" };
}

export async function mergePullRequest(input: MergeRequest): Promise<void> {
  const res = await fetch("/api/merge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const json = (await res.json()) as { ok?: boolean; error?: string };
  if (!res.ok || json.error) throw new Error(json.error ?? `Merge failed (${res.status})`);
}

export async function rerunChecks(input: RerunChecksRequest): Promise<RerunChecksResponse> {
  const res = await fetch("/api/checks/rerun", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const json = (await res.json()) as RerunChecksResponse | { error: string };
  if (!res.ok || "error" in json) throw new Error("error" in json ? json.error : `Rerun failed (${res.status})`);
  return json;
}

type PullId = Pick<PullRequest, "owner" | "name" | "number">;

/** The names of a pull request's failing and running checks. `fresh` asks GitHub again. */
export async function fetchChecks(
  pr: PullId & Pick<PullRequest, "headSha">,
  fresh = false,
): Promise<{ contexts: CheckContext[]; complete: boolean }> {
  const params = new URLSearchParams({ owner: pr.owner, name: pr.name, number: String(pr.number), sha: pr.headSha });
  if (fresh) params.set("fresh", "1");
  const res = await fetch(`/api/checks?${params}`);
  const json = (await res.json()) as { contexts?: CheckContext[]; complete?: boolean; error?: string };
  if (!res.ok || json.error) throw new Error(json.error ?? `HTTP ${res.status}`);
  return { contexts: json.contexts ?? [], complete: json.complete ?? true };
}

/** One pull request as GitHub has it now. */
export async function fetchPullRequest(pr: PullId): Promise<PullRequest> {
  const params = new URLSearchParams({ owner: pr.owner, name: pr.name, number: String(pr.number) });
  const res = await fetch(`/api/pull?${params}`);
  const json = (await res.json()) as PullRequest | { error: string };
  if (!res.ok || "error" in json) throw new Error("error" in json ? json.error : `HTTP ${res.status}`);
  return json;
}

export const EVENT_LABEL: Record<ReviewEvent, string> = {
  APPROVE: "Approved",
  REQUEST_CHANGES: "Changes requested",
  COMMENT: "Comment posted",
};
