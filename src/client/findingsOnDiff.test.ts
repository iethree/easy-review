import { expect, test } from "bun:test";
import { parseDiff } from "../shared/diff.ts";
import type { Finding } from "../shared/findings.ts";
import { threadKey } from "./comments.ts";
import { findingsOnLines, type ReviewFindings } from "./findingsOnDiff.ts";

const DIFF = parseDiff(`diff --git a/src/client/a.ts b/src/client/a.ts
--- a/src/client/a.ts
+++ b/src/client/a.ts
@@ -1,4 +1,4 @@
 keep
-old line
+new line
 keep
 keep
`);

const finding = (over: Partial<Finding> = {}): Finding => ({
  severity: "suggestion",
  title: "t",
  body: "b",
  path: "src/client/a.ts",
  line: 2,
  side: "RIGHT",
  ...over,
});

const by = (id: string, findings: Finding[], headSha = "head"): ReviewFindings => ({
  review: { id, headSha },
  reviewerId: `reviewer-${id}`,
  reviewerName: `Reviewer ${id}`,
  findings,
});

/** What landed on each line: review id and finding index. */
const placed = (map: ReturnType<typeof findingsOnLines>) =>
  Object.fromEntries([...map].map(([key, items]) => [key, items.map((i) => i.key)]));

test("a finding goes under its line, on its side", () => {
  const map = findingsOnLines([by("r1", [finding(), finding({ side: "LEFT" })])], DIFF, "head");
  expect(placed(map)).toEqual({
    [threadKey("src/client/a.ts", "RIGHT", 2)]: ["r1:0"],
    [threadKey("src/client/a.ts", "LEFT", 2)]: ["r1:1"],
  });
  const [item] = map.get(threadKey("src/client/a.ts", "RIGHT", 2)) ?? [];
  expect(item).toMatchObject({ index: 0, reviewerId: "reviewer-r1", reviewerName: "Reviewer r1", review: { id: "r1" } });
});

test("a finding about several lines goes under the last of them", () => {
  const map = findingsOnLines([by("r1", [finding({ startLine: 1, line: 3 })])], DIFF, "head");
  expect(placed(map)).toEqual({ [threadKey("src/client/a.ts", "RIGHT", 3)]: ["r1:0"] });
});

test("a shortened path finds the file the diff names in full", () => {
  const map = findingsOnLines([by("r1", [finding({ path: "a.ts" })])], DIFF, "head");
  expect(placed(map)).toEqual({ [threadKey("src/client/a.ts", "RIGHT", 2)]: ["r1:0"] });
});

test("findings with nowhere in the diff to go stay off it", () => {
  const map = findingsOnLines(
    [
      by("r1", [
        { severity: "question", title: "Why now?", body: "b" },
        finding({ line: 40 }),
        // Old line 1 is unchanged context, not a deleted line.
        finding({ line: 1, side: "LEFT" }),
        finding({ path: "elsewhere.ts" }),
      ]),
    ],
    DIFF,
    "head",
  );
  expect(map.size).toBe(0);
});

test("a review of an older commit stays off the diff: its line numbers may point at other code now", () => {
  const map = findingsOnLines([by("old", [finding()], "earlier"), by("new", [finding()])], DIFF, "head");
  expect(placed(map)).toEqual({ [threadKey("src/client/a.ts", "RIGHT", 2)]: ["new:0"] });
});

test("several reviewers on one line: each one's findings, in the reviewers' order", () => {
  const map = findingsOnLines(
    [by("r1", [finding(), finding({ title: "again" })]), by("r2", [finding({ line: 3 }), finding()])],
    DIFF,
    "head",
  );
  expect(placed(map)).toEqual({
    [threadKey("src/client/a.ts", "RIGHT", 2)]: ["r1:0", "r1:1", "r2:1"],
    [threadKey("src/client/a.ts", "RIGHT", 3)]: ["r2:0"],
  });
});
