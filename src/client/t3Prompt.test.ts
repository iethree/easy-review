import { expect, test } from "bun:test";
import { copyPrompt, currentSelection, selectItems, t3Prompt, type SelectedFinding } from "../shared/t3Prompt.ts";

const pr = { repo: "org/project", number: 42, url: "https://github.com/org/project/pull/42", headSha: "abc" };
const one: SelectedFinding = {
  key: "first:0", reviewId: "first", reviewer: "Performance", headSha: "abc",
  finding: { title: "Missing cleanup", body: "First\nsecond", path: "src/a.ts", side: "LEFT", startLine: 2, line: 4, severity: "blocking" },
};
const two: SelectedFinding = {
  ...one, key: "second:0", reviewId: "second", reviewer: "Security",
  finding: { title: "Scope", body: "Why?", severity: "question" },
};

test("selection is additive across reviewers and never follows a replacement run or commit", () => {
  const items = selectItems([one], [one, two]);
  expect(items).toEqual([one, two]);
  const reviews = [{ id: "first", headSha: "abc" }, { id: "rerun", headSha: "abc" }];
  expect(currentSelection(items, "abc", reviews)).toEqual([one]);
  expect(currentSelection(items, "new", reviews)).toEqual([]);
});

test("prompt separates instructions from review data, preserving locations, suggestions and general points", () => {
  const three = { ...one, key: "first:1", finding: { ...one.finding, side: "RIGHT" as const, suggestion: "  return;" } };
  const text = t3Prompt(pr, [one, two, three], "Fix", "add tests");
  for (const part of [pr.url, "abc", "User instructions:\nadd tests", "src/a.ts:2-4 (old)", "src/a.ts:2-4 (new)",
    "[blocking] Performance", "> First\n> second", "[question] Security — Scope\n> Why?", ">   return;", "Do not push"]) {
    expect(text).toContain(part);
  }
  expect(t3Prompt(pr, [two], "Investigate", "")).toContain("without editing");
  expect(t3Prompt(pr, [one], "Fix and push", "")).toContain("Commit and push");
});

test("copy reports clipboard failure and does not alter the selection", async () => {
  const selected = [one];
  const text = t3Prompt(pr, selected, "Fix", "");
  expect(await copyPrompt(text, async () => { throw new Error("denied"); })).toBe("Copy failed");
  expect(await copyPrompt(text, async (value) => { expect(value).toBe(text); })).toBe("Copied");
  expect(selected).toEqual([one]);
});
