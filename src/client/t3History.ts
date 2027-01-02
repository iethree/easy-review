import { isActive, reviewKey, type AiReviewSummary } from "../shared/aiReview.ts";
import type { PullRequest } from "../shared/types.ts";
import type { T3Draft } from "../shared/t3Prompt.ts";
import { readPersisted } from "./persisted.ts";
import { rowKey } from "./reviewRows.ts";

export interface SentBatch {
  threadId: string;
  headSha: string;
  sentAt: string;
  /** Older batches only stored finding keys. A handwritten review can have none. */
  commentCount?: number;
  hasSummary?: boolean;
  keys: string[];
  reviewers: string[];
}

export function parseHistory(raw: unknown): SentBatch[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((b): b is SentBatch => b && typeof b.threadId === "string" && b.threadId &&
    typeof b.headSha === "string" && b.headSha && typeof b.sentAt === "string" && Number.isFinite(Date.parse(b.sentAt)) &&
    (b.commentCount === undefined || (Number.isSafeInteger(b.commentCount) && b.commentCount >= 0)) &&
    (b.hasSummary === undefined || typeof b.hasSummary === "boolean") &&
    Array.isArray(b.keys) && (b.keys.length || b.commentCount || b.hasSummary) && b.keys.every((k: unknown) => typeof k === "string" && /^[\w-]+:\d+$/.test(k)) &&
    Array.isArray(b.reviewers) && b.reviewers.every((id: unknown) => typeof id === "string"));
}

function storageKey(pr: PullRequest) {
  return `easy-review.t3.sent.v1:${rowKey(pr)}`;
}

export function historyFor(pr: PullRequest): SentBatch[] {
  try {
    return readPersisted(localStorage.getItem(storageKey(pr)), parseHistory, []);
  } catch {
    return [];
  }
}

// The sidebar sends the draft, while the preview owns the history and finding badges.
type Listener = (key: string, history: SentBatch[]) => void;
const listeners = new Set<Listener>();

export function subscribeToSends(pr: PullRequest, update: (history: SentBatch[]) => void) {
  const key = storageKey(pr);
  const listener: Listener = (changed, history) => {
    if (changed === key) update(history);
  };
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Track only pieces still in the draft. Never store the text of the review or prompt. */
export function recordSend(
  pr: PullRequest,
  threadId: string,
  added: ReadonlySet<string>,
  jobs: readonly AiReviewSummary[],
  draft: T3Draft,
) {
  const sources = new Set([...added].map((key) => key.split(":")[0]));
  const reviews = jobs.filter((r) => sources.has(r.id) && r.headSha === pr.headSha && reviewKey(r) === rowKey(pr));
  const keys = [...added].filter((key) => /^[\w-]+:\d+$/.test(key) && reviews.some((r) => key.startsWith(`${r.id}:`)));
  const batch: SentBatch = {
    threadId, headSha: pr.headSha, sentAt: new Date().toISOString(), keys,
    reviewers: [...new Set(reviews.map((r) => r.reviewerId))],
    hasSummary: !!draft.summary.trim(), commentCount: draft.comments.length,
  };
  const next = [batch, ...historyFor(pr)];
  const key = storageKey(pr);
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // Keep the marker for the current view even without writable storage.
  }
  for (const listener of listeners) listener(key, next);
  return next;
}

export function describeBatch(batch: SentBatch): string {
  const count = batch.commentCount;
  if (count === undefined) return `${batch.keys.length} sent`;
  return [batch.hasSummary && "Summary", count && `${count} comment${count === 1 ? "" : "s"}`].filter(Boolean).join(" + ");
}

export function sentTo(history: SentBatch[], headSha: string, key: string) {
  return history.find((b) => b.headSha === headSha && b.keys.includes(key));
}

/** Use the reviewers from all sends on the last reviewed revision, once each. */
export function followUp(history: SentBatch[], head: string, reviews: readonly AiReviewSummary[]) {
  const last = history[0]?.headSha;
  if (!last || !head || last === head) return [];
  const reviewers = new Set(history.filter((b) => b.headSha === last).flatMap((b) => b.reviewers));
  return [...reviewers].filter((id) => !reviews.some((r) =>
    r.reviewerId === id && (isActive(r.status) || (r.headSha === head && r.status === "done")),
  ));
}
