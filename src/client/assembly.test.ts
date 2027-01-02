import { expect, test } from "bun:test";
import { parseDiff } from "../shared/diff.ts";
import {
  appendBlock,
  appendLine,
  findingKey,
  parseAssemblies,
  placeInReview,
  placeProse,
  proseKey,
  stillAdded,
  withAssembly,
} from "./assembly.ts";

test("stored reviews-in-progress are read back, and junk is dropped", () => {
  const stored = { a: { summary: "Hi", added: { "r:0": { draft: "d1" }, "r:1": { text: "Hi" }, "r:2": 3 } }, b: "x" };
  expect(parseAssemblies(JSON.stringify(stored))).toEqual({
    a: { summary: "Hi", added: { "r:0": { draft: "d1" }, "r:1": { text: "Hi" } } },
  });
  expect(parseAssemblies("not json")).toEqual({});
  expect(parseAssemblies(null)).toEqual({});
});

test("pieces stored before they said where they went count as not added", () => {
  expect(parseAssemblies(JSON.stringify({ a: { summary: "Hi", added: ["r:0"] } }))).toEqual({
    a: { summary: "Hi", added: {} },
  });
});

test("a piece is added while its draft or its summary text is still in the review", () => {
  const assembly = {
    summary: "Intro\n- **Race** in the loader",
    added: {
      "r:0": { draft: "d1" },
      "r:1": { draft: "gone" },
      "r:p2": { text: "- **Race** in the loader" },
      "r:p3": { text: "Deleted from the summary." },
    },
  };
  expect(stillAdded(assembly, [{ id: "d1" }, { id: "other" }])).toEqual(new Set(["r:0", "r:p2"]));
  expect(stillAdded({ ...assembly, summary: "" }, [])).toEqual(new Set());
});

test("summary lines go under what's there", () => {
  expect(appendLine("", "- one")).toBe("- one");
  expect(appendLine("Intro\n\n", "- one")).toBe("Intro\n- one");
});

test("an empty review drops out of storage", () => {
  const map = withAssembly({}, "pr", { summary: "x", added: {} });
  expect(map).toEqual({ pr: { summary: "x", added: {} } });
  expect(withAssembly(map, "pr", { summary: "  ", added: {} })).toEqual({});
});

test("a finding is known by its review and position", () => {
  expect(findingKey("job-1", 2)).toBe("job-1:2");
});

test("paragraphs join the summary with a blank line between", () => {
  expect(appendBlock("", "  First.\n")).toBe("First.");
  expect(appendBlock("First.\n", "- Second")).toBe("First.\n\n- Second");
});

test("prose pieces are known apart from findings", () => {
  expect(proseKey("job-1", 2)).toBe("job-1:p2");
});

const DIFF = parseDiff(`diff --git a/e2e/test/scenarios/a.cy.spec.ts b/e2e/test/scenarios/a.cy.spec.ts
--- a/e2e/test/scenarios/a.cy.spec.ts
+++ b/e2e/test/scenarios/a.cy.spec.ts
@@ -10,3 +10,4 @@
 keep
+added one
+added two
 keep
`);
const pr = { headSha: "abc" };
const review = { headSha: "abc" };

test("prose that points at one place in the diff goes on those lines, even with a shortened path", () => {
  expect(placeProse(pr, review, "- `a.cy.spec.ts:11–12`: wait on the request", DIFF)).toEqual({
    kind: "line",
    path: "e2e/test/scenarios/a.cy.spec.ts",
    startLine: 11,
    line: 12,
    side: "RIGHT",
  });
});

test("prose that points nowhere, at two places, or outside the diff goes in the summary", () => {
  expect(placeProse(pr, review, "Approve.", DIFF)).toEqual({ kind: "summary" });
  expect(placeProse(pr, review, "a.cy.spec.ts:11 and a.cy.spec.ts:12", DIFF)).toEqual({ kind: "summary" });
  expect(placeProse(pr, review, "a.cy.spec.ts:300", DIFF)).toEqual({ kind: "summary" });
  expect(placeProse(pr, { headSha: "old" }, "a.cy.spec.ts:11", DIFF)).toEqual({ kind: "summary" });
});

test("a finding outside the diff goes in a pull request's summary, but on its line in a review that isn't posted", () => {
  const finding = { severity: "nit" as const, title: "T", body: "B", path: "src/elsewhere.ts", startLine: 7, line: 9, side: "RIGHT" as const };
  const review = { headSha: "abc" };
  const target = { kind: "repo" as const, key: "k", baseSha: null };
  expect(placeInReview({ headSha: "abc" }, review, finding, null)).toEqual({ kind: "summary" });
  expect(placeInReview({ headSha: "abc", target }, review, finding, null)).toEqual({
    kind: "line", path: "src/elsewhere.ts", startLine: 7, line: 9, side: "RIGHT",
  });
  const { severity, title, body } = finding;
  expect(placeInReview({ headSha: "abc", target }, review, { severity, title, body }, null)).toEqual({ kind: "summary" });
});
