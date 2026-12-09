import { expect, test } from "bun:test";
import type { AiReviewSummary, Reviewer } from "../../shared/aiReview.ts";
import type { PullRequest } from "../../shared/types.ts";
import { hasRowMenu, rowMenuItems, runRowMenuItem } from "./QuickReviewMenu.tsx";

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

test("as a native menu: approve, archive, then each reviewer under Review", () => {
  const reviewers = [
    { id: "sec", name: "Security" },
    { id: "perf", name: "Speed" },
    { id: "docs", name: "Docs" },
  ] as Reviewer[];
  const reviews = [
    { reviewerId: "sec", status: "done", verdict: "approve", headSha: "old" },
    { reviewerId: "perf", status: "reviewing", verdict: null, headSha: "head" },
  ] as unknown as AiReviewSummary[];
  const items = rowMenuItems({ ...pr, headSha: "head" }, { approve, archive, review: { ...review, reviewers, reviews } });
  expect(items).toEqual([
    { id: "approve", label: "Approve…", accelerator: "Enter", enabled: true },
    { id: "archive", label: "Archive", accelerator: "Shift+H" },
    { type: "separator" },
    {
      label: "Review",
      submenu: [
        { id: "review:sec", label: "Security — Approve, of an older commit", checked: true },
        { id: "review:perf", label: "Speed — reviewing…", enabled: false },
        { id: "review:docs", label: "Docs" },
      ],
    },
  ]);
  expect(rowMenuItems(diff, { approve })).toEqual([]);
  expect(rowMenuItems(pr, { review })).toEqual([
    { label: "Review", submenu: [{ label: "No reviewers yet — add them in Settings", enabled: false }] },
  ]);
});

test("a native menu's pick runs the action it names", () => {
  const done: string[] = [];
  const actions = {
    approve: { can: () => true, ask: (p: PullRequest) => done.push(`approve ${p.id}`) },
    archive: { archived: false, toggle: (p: PullRequest) => done.push(`archive ${p.id}`) },
    review: { reviewers: [], reviews: [], onStart: (p: PullRequest, id: string) => done.push(`review ${p.id} ${id}`) },
  };
  runRowMenuItem("approve", pr, actions);
  runRowMenuItem("archive", pr, actions);
  runRowMenuItem("review:sec", pr, actions);
  runRowMenuItem("nonsense", pr, actions);
  expect(done).toEqual(["approve 1", "archive 1", "review 1 sec"]);
});
