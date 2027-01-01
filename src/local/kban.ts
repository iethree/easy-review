import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describeTarget, type AiReviewJob } from "../shared/aiReview.ts";
import { commentBody, splitReview } from "../shared/findings.ts";
import type { T3Draft, T3Pull } from "../shared/t3Prompt.ts";
import { findRemote, git } from "./git.ts";
import type { ReviewJobs } from "./jobs.ts";

interface Board {
  id: string;
  key?: string;
}

const PROJECT_ID = /^(?:[a-z0-9]{22}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i;

/** A configured clone can itself be a linked worktree. Git lists the main checkout first. */
async function mainCheckout(cwd: string): Promise<string | null> {
  const dotGit = await lstat(join(cwd, ".git"));
  if (dotGit.isDirectory()) return cwd;
  if (!dotGit.isFile()) return null;
  const list = await git(["worktree", "list", "--porcelain", "-z"], { cwd, timeoutMs: 10_000 });
  const [entry, state] = list.split("\0", 2);
  if (!entry?.startsWith("worktree ") || state === "bare") return null;
  return entry.slice("worktree ".length);
}

/** Only the main checkout can supply the destination. A PR can put anything in its worktree. */
export async function kbanBoard(job: AiReviewJob): Promise<Board | null> {
  if (!job.clonePath || job.status !== "done") return null;
  try {
    const checkout = await mainCheckout(job.clonePath);
    if (!checkout) return null;
    const path = join(checkout, ".kban");
    const file = await lstat(path);
    if (!file.isFile() || file.size > 16_384) return null;
    const { project, key } = JSON.parse(await readFile(path, "utf8"));
    if (typeof project !== "string") return null;
    if (key != null && (typeof key !== "string" || !/^[a-z0-9]{16}$/i.test(key))) return null;
    const id = project.match(/^https:\/\/kban\.dev\/p\/(?:[^/?#]+\/)?([^/?#]+)\/?$/)?.[1] ?? project;
    if (!PROJECT_ID.test(id)) return null;
    if (!(await findRemote(checkout, `${job.owner}/${job.name}`))) return null;
    return { id, key };
  } catch {
    return null;
  }
}

/**
 * The board for a repository: what its newest finished review, of anything,
 * finds linked. The link is the repository's, so neither the pull request nor
 * the commit matters.
 */
export async function repoBoard(
  jobs: Pick<ReviewJobs, "get" | "list">,
  { owner, name }: Pick<T3Pull, "owner" | "name">,
): Promise<Board | null> {
  const repo = `${owner}/${name}`.toLowerCase();
  const tried = new Set<string>();
  for (const { id, status, ...of } of jobs.list()) {
    if (status !== "done" || `${of.owner}/${of.name}`.toLowerCase() !== repo) continue;
    const job = jobs.get(id);
    if (!job?.clonePath || tried.has(job.clonePath)) continue;
    tried.add(job.clonePath);
    const board = await kbanBoard(job);
    if (board) return board;
  }
  return null;
}

/** `src/a.ts:3–5`, and whether that is in the old version. */
function location(at: { path: string; line?: number; startLine?: number; side?: string }): string {
  const lines = at.line ? `:${at.startLine ? `${at.startLine}–` : ""}${at.line}` : "";
  return `\`${at.path}${lines}\`${at.side === "LEFT" ? " (before)" : ""}`;
}

/** Your draft review of a pull request, as you edited it. `reviewerOf` names whose finding a comment was, if known. */
export function draftCard(pr: T3Pull, draft: T3Draft, reviewerOf: (comment: T3Draft["comments"][number]) => string | undefined) {
  const repo = `${pr.owner}/${pr.name}`;
  const target = `${repo} #${pr.number}`;
  return {
    title: `Review findings for ${target}`,
    description: [
      `[${target}](https://github.com/${repo}/pull/${pr.number}) · reviewed commit \`${draft.headSha}\``,
      ...(draft.summary.trim() ? [draft.summary.trim()] : []),
      ...draft.comments.map((comment, i) => {
        const reviewer = reviewerOf(comment);
        return `### ${i + 1}. ${location(comment)}${reviewer ? ` · ${reviewer}` : ""}\n\n${comment.body.trim()}`;
      }),
    ].join("\n\n"),
  };
}

/** Every finding of one review: for a diff or a repository, which has no draft to pick them into. */
export function reviewCard(job: AiReviewJob) {
  if (job.status !== "done" || !job.review || !job.headSha) return null;
  const { findings } = splitReview(job.review);
  if (!findings.length) return null;

  const repo = `${job.owner}/${job.name}`;
  const ref = job.kind === "diff" ? `compare/${job.baseSha}...${job.headSha}`
    : job.kind === "repo" ? `tree/${job.headSha}` : `pull/${job.number}`;
  const target = `${repo} ${describeTarget(job)}`;
  const sections = findings.map((finding, i) => {
    const where = finding.path ? ` · ${location({ ...finding, path: finding.path })}` : "";
    const body = commentBody(finding, finding.line ? { line: finding.line, startLine: finding.startLine } : undefined);
    return `### ${i + 1}. ${finding.severity}${where}\n\n${body}`;
  });
  return {
    title: `Review findings for ${target}`,
    description: [
      `[${target}](https://github.com/${repo}/${ref}) · ${job.reviewerName} · reviewed commit \`${job.headSha}\``,
      ...sections,
    ].join("\n\n"),
  };
}

const unconfirmed = "Card creation unconfirmed. Check the kban board before retrying.";

/** Use the first column, just like kban add. Never follow a redirect carrying the key or findings. */
export async function createKbanCard(
  board: Board,
  card: { title: string; description: string },
  signal: AbortSignal,
  stillEnabled: () => boolean,
) {
  const url = `https://kban.dev/api/p/${board.id}`;
  const headers = new Headers({ "Content-Type": "application/json" });
  if (board.key) headers.set("X-Kban-Key", board.key);
  const options = { headers, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), redirect: "error" } as const;
  const lookup = await fetch(url, options).catch(() => null);
  if (!lookup) throw new Error("Could not reach kban. Check your connection.");
  if (!lookup.ok) throw new Error(`Could not open the kban board (HTTP ${lookup.status}). Check the project and key in .kban.`);
  const data = await lookup.json().catch(() => null) as { project?: { columns?: { id: string }[] } } | null;
  const columnId = data?.project?.columns?.[0]?.id;
  if (typeof columnId !== "string" || !columnId) throw new Error("Could not find a column on the linked kban board.");
  if (!stillEnabled()) throw new Error("kban integration is disabled.");
  const response = await fetch(`${url}/ops`, {
    ...options,
    method: "POST",
    body: JSON.stringify({ agentName: "easy-review", ops: [{ type: "addCard", columnId, card }] }),
  }).catch(() => null);
  if (!response || response.status >= 500) throw new Error(unconfirmed);
  if (!response.ok) throw new Error(`kban rejected the card (HTTP ${response.status}). Check write access to the board.`);
  const result = await response.json().catch(() => null) as { ok?: boolean; results?: { id: string }[] } | null;
  const id = result?.results?.[0]?.id;
  if (result?.ok !== true || typeof id !== "string" || !id) throw new Error(unconfirmed);
  return { url: `https://kban.dev/p/${board.id}?card=${encodeURIComponent(id)}` };
}
