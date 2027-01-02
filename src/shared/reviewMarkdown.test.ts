import { expect, test } from "bun:test";
import { FINDINGS_FENCE } from "./findings.ts";
import { draftMarkdown, reviewMarkdown } from "./reviewMarkdown.ts";

const headSha = "b".repeat(40);

test("a draft copies as its link, summary and comments, each saying where it is and whose", () => {
  const at = { path: "src/a.ts", line: 5, side: "RIGHT" as const, commitId: headSha };
  const comments = [
    { ...at, startLine: 3, body: "First\n" },
    { ...at, side: "LEFT" as const, commitId: "d".repeat(40), body: "Second" },
  ];
  const repo = { owner: "org", name: "repo", number: 0, target: { kind: "repo" as const, baseSha: null } };
  expect(draftMarkdown(repo, { headSha, summary: " Mine ", comments }, (c) => (c.side === "RIGHT" ? "Security" : undefined))).toBe([
    `[org/repo at bbbbbbb](https://github.com/org/repo/tree/${headSha}) · reviewed commit \`${headSha}\``,
    "Mine",
    "### 1. `src/a.ts:3–5` · Security", "First",
    "### 2. `src/a.ts:5` (before) · on older commit `ddddddd`", "Second",
  ].join("\n\n"));
});

test("a reviewer's review copies as Markdown, not the JSON it ends with", () => {
  const findings = [
    { severity: "blocking", title: "Guard it", body: "Check.", path: "src/a.ts", line: 5, suggestion: "if (!a) return;" },
    { severity: "nit", title: "Explain", body: "" },
  ];
  const block = JSON.stringify({ verdict: "request-changes", summary: "It can crash.", findings });
  expect(reviewMarkdown(`Prose.\n\n\`\`\`${FINDINGS_FENCE}\n${block}\n\`\`\``)).toBe([
    "**Verdict: request changes** — It can crash.",
    "Prose.",
    "### 1. blocking · `src/a.ts:5`", "**Guard it**", "Check.", "```suggestion\nif (!a) return;\n```",
    "### 2. nit", "**Explain**",
  ].join("\n\n"));
  expect(reviewMarkdown("Only prose")).toBe("Only prose");
});
