import { expect, test } from "bun:test";
import type { AiReviewSummary } from "../shared/aiReview.ts";
import type { PullRequest } from "../shared/types.ts";
import { followUp, parseHistory, recordSend, sentTo } from "./t3History.ts";

const pr = { owner: "org", name: "repo", number: 1, headSha: "first" } as PullRequest;
const job = { reviewerId: "security", id: "a", headSha: "first", status: "done" } as AiReviewSummary;
const item = {
  key: "a:1", reviewId: "a", reviewer: "Security", headSha: "first",
  finding: { severity: "nit" as const, title: "Issue", body: "Private review" },
};

test("only sent cards in the original review are marked on reload, and a resend updates the destination", () => {
  const sent = recordSend(pr, "original", [item], [job], []);
  const stored = JSON.stringify(sent);
  expect(stored).not.toContain("Private review");
  const history = parseHistory(JSON.parse(stored));
  expect(sentTo(history, "first", "a:1")?.threadId).toBe("original");
  expect(sentTo(history, "first", "a:0")).toBeUndefined();
  expect(sentTo(history, "second", "a:1")).toBeUndefined();
  expect(sentTo(history, "first", "rerun:1")).toBeUndefined();
  const updated = recordSend(pr, "new", [item], [job], history);
  expect(sentTo(updated, "first", "a:1")?.threadId).toBe("new");
  expect(parseHistory([{}, null, { ...history[0], keys: [2] }])).toEqual([]);
});

test("a new head offers the same reviewers once, skipping work in progress or already done on that commit", () => {
  const [batch] = recordSend(pr, "original", [item], [job], []);
  const history = [batch!, { ...batch!, reviewers: ["security", "performance"] }];
  expect(followUp(history, "first", [job])).toEqual([]);
  expect(followUp(history, "second", [job])).toEqual(["security", "performance"]);
  expect(followUp(history, "second", [{ ...job, status: "queued" }])).toEqual(["performance"]);
  expect(followUp(history, "second", [{ ...job, headSha: "second" }])).toEqual(["performance"]);
  expect(followUp(history, "second", [{ ...job, headSha: "second", status: "failed" }])).toEqual(["security", "performance"]);
  expect(followUp([], "second", [job])).toEqual([]);
});
