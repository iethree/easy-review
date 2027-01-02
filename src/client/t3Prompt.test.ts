import { expect, test } from "bun:test";
import { copyPrompt, t3Prompt, type T3Draft } from "../shared/t3Prompt.ts";

const pr = { owner: "org", name: "project", number: 42 };
const draft: T3Draft = {
  headSha: "abc", summary: "My summary\n\n- Another point",
  comments: [
    { path: "src/a.ts", side: "LEFT", startLine: 2, line: 4, body: "First\nsecond", commitId: "abc" },
    { path: "src/b.ts", side: "RIGHT", line: 9, body: "Edited\n```suggestion\n  return;\n```", commitId: "abc" },
  ],
};

test("the prompt uses the edited summary, old and new line locations and suggestion text", () => {
  const text = t3Prompt(pr, draft, "Fix", "add tests");
  for (const part of ["https://github.com/org/project/pull/42", "abc", "User instructions:\nadd tests",
    "> My summary\n> \n> - Another point", "src/a.ts:2-4 (old)", "src/b.ts:9 (new)",
    "> First\n> second", "> Edited\n> ```suggestion\n>   return;", "Do not push"]) {
    expect(text).toContain(part);
  }
  expect(text.match(/Edited/g)).toHaveLength(1);
});

test("standalone summary and standalone line comments support every action", () => {
  const summary = t3Prompt(pr, { ...draft, comments: [] }, "Investigate", "");
  expect(summary).toContain("without editing");
  expect(summary).toContain("My summary");
  const comments = t3Prompt(pr, { ...draft, summary: "" }, "Fix and push", "");
  expect(comments).toContain("Commit and push");
  expect(comments).not.toContain("Summary:");
  expect(comments).toContain("Edited");
});

test("a diff or a repository is named by its commits, and has no PR branch", () => {
  const of = { owner: "org", name: "project", number: 0 };
  const diff = t3Prompt({ ...of, target: { kind: "diff", baseSha: "base" } }, draft, "Fix and push", "");
  expect(diff).toContain("https://github.com/org/project/compare/base...abc");
  const repo = t3Prompt({ ...of, target: { kind: "repo", baseSha: null } }, draft, "Fix and push", "");
  expect(repo).toContain("org/project at abc · https://github.com/org/project/tree/abc");
  for (const text of [diff, repo]) {
    expect(text).toContain("other than the default one");
    expect(text).not.toMatch(/PR branch|#0|pull\//);
  }
});

test("copy reports clipboard failure and preserves the draft", async () => {
  const text = t3Prompt(pr, draft, "Fix", "");
  expect(await copyPrompt(text, async () => { throw new Error("denied"); })).toBe("Copy failed");
  expect(await copyPrompt(text, async (value) => { expect(value).toBe(text); })).toBe("Copied");
  expect(t3Prompt(pr, draft, "Fix", "")).toBe(text);
});
