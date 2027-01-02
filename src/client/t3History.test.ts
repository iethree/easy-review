import { expect, test } from "bun:test";
import type { AiReviewSummary } from "../shared/aiReview.ts";
import type { PullRequest } from "../shared/types.ts";
import { describeBatch, followUp, parseHistory, recordSend, sentTo } from "./t3History.ts";

const pr = { owner: "org", name: "repo", number: 1, headSha: "first" } as PullRequest;
const job = { owner: pr.owner, name: pr.name, number: pr.number, reviewerId: "security", id: "a", headSha: "first", status: "done" } as AiReviewSummary;
const draft = { headSha: pr.headSha, summary: "Private review", comments: [] };
const keys = new Set(["a:1"]);

test("a handwritten summary is tracked without inventing reviewer findings", () => {
  const [sent] = parseHistory(recordSend(pr, "manual", new Set(), [], draft));
  expect(sent?.keys).toEqual([]);
  expect(describeBatch(sent!)).toBe("Summary");
  expect(followUp([sent!], "second", [job])).toEqual([]);
});

test("a diff's sends name its own reviewers", () => {
  const baseSha = "base";
  const diff = { ...pr, number: 0, target: { kind: "diff", key: "org/repo@base..first", baseSha } } as PullRequest;
  const review = { ...job, kind: "diff", number: 0, baseSha } as AiReviewSummary;
  expect(recordSend(diff, "x", keys, [review], draft)[0]).toMatchObject({ keys: ["a:1"], reviewers: ["security"] });
  expect(recordSend(diff, "x", keys, [{ ...review, baseSha: "other" }], draft)[0]).toMatchObject({ keys: [], reviewers: [] });
});

test("legacy batches still show the number of findings sent", () => {
  const history = parseHistory([{ threadId: "x", headSha: "sha", sentAt: new Date().toISOString(), keys: ["a:1"], reviewers: [] }]);
  expect(describeBatch(history[0]!)).toBe("1 sent");
});

test("only sent cards in the original review are marked on reload, and a resend updates the destination", () => {
  const sent = recordSend(pr, "original", keys, [job], draft);
  const stored = JSON.stringify(sent);
  expect(stored).not.toContain("Private review");
  const history = parseHistory(JSON.parse(stored));
  expect(sentTo(history, "first", "a:1")?.threadId).toBe("original");
  expect(sentTo(history, "first", "a:0")).toBeUndefined();
  expect(sentTo(history, "second", "a:1")).toBeUndefined();
  expect(sentTo(history, "first", "rerun:1")).toBeUndefined();
  const updated = recordSend(pr, "new", keys, [job], draft);
  expect(sentTo(updated, "first", "a:1")?.threadId).toBe("new");
  expect(parseHistory([{}, null, { ...history[0], keys: [2] }])).toEqual([]);
});

test("a new head offers the same reviewers once, skipping work in progress or already done on that commit", () => {
  const [batch] = recordSend(pr, "original", keys, [job], draft);
  const history = [batch!, { ...batch!, reviewers: ["security", "performance"] }];
  expect(followUp(history, "first", [job])).toEqual([]);
  expect(followUp(history, "second", [job])).toEqual(["security", "performance"]);
  expect(followUp(history, "second", [{ ...job, status: "queued" }])).toEqual(["performance"]);
  expect(followUp(history, "second", [{ ...job, headSha: "second" }])).toEqual(["performance"]);
  expect(followUp(history, "second", [{ ...job, headSha: "second", status: "failed" }])).toEqual(["security", "performance"]);
  expect(followUp([], "second", [job])).toEqual([]);
});
