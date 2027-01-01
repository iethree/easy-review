import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describeTarget, type AiReviewJob } from "../shared/aiReview.ts";
import { commentBody, splitReview } from "../shared/findings.ts";
import { findRemote, git } from "./git.ts";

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

export function reviewCard(job: AiReviewJob) {
  if (job.status !== "done" || !job.review || !job.headSha) return null;
  const { findings } = splitReview(job.review);
  if (!findings.length) return null;

  const repo = `${job.owner}/${job.name}`;
  const ref = job.kind === "diff" ? `compare/${job.baseSha}...${job.headSha}`
    : job.kind === "repo" ? `tree/${job.headSha}` : `pull/${job.number}`;
  const target = `${repo} ${describeTarget(job)}`;
  const sections = findings.map((finding, i) => {
    const lines = finding.line ? `:${finding.startLine ? `${finding.startLine}–` : ""}${finding.line}` : "";
    const where = finding.path ? ` · \`${finding.path}${lines}\`${finding.side === "LEFT" ? " (before)" : ""}` : "";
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
  card: NonNullable<ReturnType<typeof reviewCard>>,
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
