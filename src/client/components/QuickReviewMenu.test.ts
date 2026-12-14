import { expect, test } from "bun:test";
import type { PullRequest } from "../../shared/types.ts";
import { hasRowMenu } from "./QuickReviewMenu.tsx";

const pr = { id: "1", repo: "o/r", number: 1 } as PullRequest;
const diff = { ...pr, target: { kind: "diff", key: "k", baseSha: "abc" } } as PullRequest;
const approve = { can: () => true, ask: () => {} };
const archive = { archived: false, toggle: () => {} };
const review = { reviewers: [], reviews: [], onStart: () => {} };

test("a row has a menu when the list offers anything to do with it", () => {
  expect(hasRowMenu(pr, {})).toBe(false);
  expect(hasRowMenu(pr, { approve })).toBe(true);
  expect(hasRowMenu(pr, { archive })).toBe(true);
  expect(hasRowMenu(pr, { review })).toBe(true);
});

test("a diff or a repository can't be approved, so approving alone gives it no menu", () => {
  expect(hasRowMenu(diff, { approve })).toBe(false);
  expect(hasRowMenu(diff, { approve, archive })).toBe(true);
});
