/** Reviews as Markdown to take elsewhere: your draft for a kban card or the clipboard, a reviewer's for the clipboard. */

import { subjectName, subjectUrl, type ReviewSubject } from "./aiReview.ts";
import { commentBody, splitReview } from "./findings.ts";
import type { T3Draft } from "./t3Prompt.ts";

/** `src/a.ts:3–5`, and whether that is in the old version. */
function location(at: { path: string; line?: number; startLine?: number; side?: string }): string {
  const lines = at.line ? `:${at.startLine ? `${at.startLine}–` : ""}${at.line}` : "";
  return `\`${at.path}${lines}\`${at.side === "LEFT" ? " (before)" : ""}`;
}

/** Your draft review, as you edited it. `reviewerOf` names whose finding a comment was, if known. */
export function draftMarkdown<C extends T3Draft["comments"][number]>(
  subject: ReviewSubject,
  draft: Omit<T3Draft, "comments"> & { comments: C[] },
  reviewerOf: (comment: C) => string | undefined,
): string {
  const link = `[${subjectName(subject, draft.headSha)}](${subjectUrl(subject, draft.headSha)})`;
  return [
    draft.headSha ? `${link} · reviewed commit \`${draft.headSha}\`` : link,
    ...(draft.summary.trim() ? [draft.summary.trim()] : []),
    ...draft.comments.map((comment, i) => {
      const reviewer = reviewerOf(comment);
      // Only a copy can hold one of these: they can't be sent.
      const older = comment.commitId === draft.headSha ? "" : ` · on older commit \`${comment.commitId.slice(0, 7)}\``;
      return `### ${i + 1}. ${location(comment)}${reviewer ? ` · ${reviewer}` : ""}${older}\n\n${comment.body.trim()}`;
    }),
  ].join("\n\n");
}

/** A reviewer's whole review, with the JSON it ends with written out as its verdict and findings. */
export function reviewMarkdown(text: string): string {
  const { prose, findings, verdict } = splitReview(text);
  return [
    ...(verdict ? [`**Verdict: ${verdict.verdict.replace("-", " ")}**${verdict.summary ? ` — ${verdict.summary}` : ""}`] : []),
    ...(prose ? [prose] : []),
    ...findings.map((finding, i) => {
      const where = finding.path ? ` · ${location({ ...finding, path: finding.path })}` : "";
      const body = commentBody(finding, finding.line ? { line: finding.line, startLine: finding.startLine } : undefined);
      return `### ${i + 1}. ${finding.severity}${where}\n\n${body}`;
    }),
  ].join("\n\n");
}
