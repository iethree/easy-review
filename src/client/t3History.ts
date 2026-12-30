import { isActive, prKey, type AiReviewSummary } from "../shared/aiReview.ts";
import type { PullRequest } from "../shared/types.ts";
import type { SelectedFinding } from "../shared/t3Prompt.ts";
import { readPersisted } from "./persisted.ts";

export interface SentBatch {
  threadId: string;
  headSha: string;
  sentAt: string;
  keys: string[];
  reviewers: string[];
}

export function parseHistory(raw: unknown): SentBatch[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((b): b is SentBatch => b && typeof b.threadId === "string" && b.threadId &&
    typeof b.headSha === "string" && b.headSha && typeof b.sentAt === "string" && Number.isFinite(Date.parse(b.sentAt)) &&
    Array.isArray(b.keys) && b.keys.length && b.keys.every((k: unknown) => typeof k === "string" && /^[\w-]+:\d+$/.test(k)) &&
    Array.isArray(b.reviewers) && b.reviewers.every((id: unknown) => typeof id === "string"));
}

function storageKey(pr: PullRequest) {
  return `easy-review.t3.sent.v1:${prKey(pr)}`;
}

export function historyFor(pr: PullRequest): SentBatch[] {
  try {
    return readPersisted(localStorage.getItem(storageKey(pr)), parseHistory, []);
  } catch {
    return [];
  }
}

/** Persist identifiers only. The original review text stays in the local job store. */
export function recordSend(pr: PullRequest, threadId: string, selected: SelectedFinding[], reviews: readonly AiReviewSummary[], previous: SentBatch[]) {
  const reviewers = reviews.filter((r) => selected.some((s) => s.reviewId === r.id)).map((r) => r.reviewerId);
  const batch = { threadId, headSha: pr.headSha, sentAt: new Date().toISOString(), keys: selected.map((s) => s.key), reviewers };
  const latest = historyFor(pr);
  const next = [batch, ...(latest.length >= previous.length ? latest : previous)];
  try {
    localStorage.setItem(storageKey(pr), JSON.stringify(next));
  } catch {
    // Keep the marker for the current view even without writable storage.
  }
  return next;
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
