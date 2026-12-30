import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import type { AiReviewJob } from "../shared/aiReview.ts";
import type { T3Project, T3Receipt, T3Thread } from "../shared/t3.ts";
import { splitReview } from "../shared/findings.ts";
import { t3Prompt, type SelectedFinding } from "../shared/t3Prompt.ts";
import type { ReviewJobs } from "./jobs.ts";
import { childEnv } from "./env.ts";
import { findRemote, git } from "./git.ts";
import { expandHome } from "./paths.ts";

type Review = Pick<AiReviewJob, "owner" | "name" | "number" | "clonePath" | "cloneSource">;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function parseThreads(value: unknown, repo: string, number: number): T3Thread[] {
  const invalid = new Error("Unexpected thread list from T3. Check your t3 CLI version.");
  if (!Array.isArray(value)) throw invalid;
  const ids = new Set<string>();
  return value.map((row) => {
    if (!record(row) || typeof row.threadId !== "string" || !/^[\w][\w.:-]*$/.test(row.threadId) ||
        ids.has(row.threadId) || typeof row.title !== "string") throw invalid;
    ids.add(row.threadId);
    const prs = row.pullRequests ?? [];
    if (!Array.isArray(prs)) throw invalid;
    const links = row.linkedPullRequest == null ? prs : [...prs, row.linkedPullRequest];
    const linked = links.some((pr) => record(pr) && typeof pr.repository === "string" &&
      pr.repository.toLowerCase() === repo.toLowerCase() && pr.number === number &&
      (pr.host === undefined || pr.host === "github.com") && pr.source !== "stack-dismissed");
    return { id: row.threadId, title: row.title, linked };
  });
}

function runT3(args: string[], signal?: AbortSignal, message?: string): Promise<unknown> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const proc = execFile("t3", ["thread", ...args, "--json", "--log-level", "error"], {
      env: childEnv(), cwd: homedir(), timeout: 15000, maxBuffer: 8 * 1024 * 1024, signal,
    }, (error, stdout) => {
      if (error) {
        if (error.code === "ENOENT") return reject(new Error("Cannot find the t3 CLI on PATH."));
        if (error.killed) return reject(new Error("T3 timed out or was cancelled."));
        return reject(new Error("Could not reach this T3 project. Check the checkout path and running T3 server."));
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error("Unexpected output from T3. Check your t3 CLI version."));
      }
    });
    proc.stdin?.on("error", () => reject(new Error("Could not write the prompt to T3.")));
    proc.stdin?.end(message);
  });
}

/** Only look up an existing checkout. Never clone, register a project or fall back to cwd. */
export async function discoverT3(review: Review, override: string, signal: AbortSignal): Promise<T3Project> {
  const candidate = override.trim() || (review.cloneSource !== "managed" && review.clonePath);
  if (!candidate || !isAbsolute(expandHome(candidate))) throw new Error("Enter the absolute path of your T3 project checkout.");
  const repo = `${review.owner}/${review.name}`;
  const path = await realpath(expandHome(candidate)).catch(() => null);
  signal.throwIfAborted();
  if (!path || !(await findRemote(path, repo))) throw new Error(`Choose a checkout with a GitHub remote for ${repo}.`);
  signal.throwIfAborted();
  const root = await git(["rev-parse", "--show-toplevel"], { cwd: path, timeoutMs: 5000 });
  if (root.trim() !== path) throw new Error("Choose the repository root for the T3 project.");
  const rows = await runT3(["list", "--project", path], signal);
  return { path, threads: parseThreads(rows, repo, review.number) };
}

const uncertain = "Delivery unconfirmed.";

/** Rebuild from stored reviews, never accepting a raw CLI command or arbitrary review text. */
export async function sendT3(
  jobs: Pick<ReviewJobs, "get" | "list" | "getConfig" | "currentHead">,
  review: AiReviewJob,
  input: unknown,
  signal: AbortSignal,
): Promise<T3Receipt> {
  if (!record(input)) throw new Error("Missing T3 request.");
  const { path, keys, action, instructions, threadId, newThread } = input;
  if (typeof path !== "string" || !path || typeof instructions !== "string" || instructions.length > 20000 ||
      (action !== "Fix" && action !== "Investigate" && action !== "Fix and push") ||
      !Array.isArray(keys) || !keys.length || keys.length !== new Set(keys).size ||
      !(newThread === true && threadId === null || newThread === false && typeof threadId === "string" && threadId)) {
    throw new Error("Choose findings, action and destination.");
  }
  const { owner, name, number, headSha } = review;
  const repo = `${owner}/${name}`;
  const stale = new Error("The review or PR has changed. Refresh and select current findings.");
  if (!headSha || input.headSha !== headSha) throw stale;
  const parsed = new Map<string, ReturnType<typeof splitReview>>();
  const items: SelectedFinding[] = keys.map((key) => {
    const match = typeof key === "string" ? /^([\w-]+):(\d+)$/.exec(key) : null;
    if (!match?.[1]) throw stale;
    const job = jobs.get(match[1]);
    if (!job?.review || job.status !== "done" || job.headSha !== headSha || job.owner !== owner ||
        job.name !== name || job.number !== number) throw stale;
    const result = parsed.get(job.id) ?? splitReview(job.review);
    parsed.set(job.id, result);
    const finding = result.findings[Number(match[2])];
    if (!finding) throw stale;
    return { key, reviewId: job.id, reviewer: job.reviewerName, headSha, finding };
  });
  if (items[0]?.reviewId !== review.id) throw stale;
  const prompt = t3Prompt({ repo, number, headSha, url: `https://github.com/${repo}/pull/${number}` }, items, action, instructions);
  signal.throwIfAborted();
  if (await jobs.currentHead(review) !== headSha) throw stale;
  const project = await discoverT3(review, path, signal);
  if (project.path !== path) throw new Error("The checkout has moved. Refresh the destination.");
  let args: string[];
  if (newThread) {
    signal.throwIfAborted();
    if (!/^[a-f0-9]{40}$/i.test(headSha)) throw stale;
    await git(["cat-file", "-e", `${headSha}^{commit}`], { cwd: path, timeoutMs: 5000 }).catch(() => {
      throw new Error("The reviewed commit is missing from this checkout. Fetch it before creating a worktree.");
    });
    args = ["start", path, "-", "--worktree", headSha];
  } else {
    if (typeof threadId !== "string" || !project.threads.some((t) => t.id === threadId)) {
      throw new Error("That thread is no longer in the project. Choose a destination again.");
    }
    args = ["send", threadId, "-"];
  }
  const latest = jobs.list().filter((r) => r.owner === owner && r.name === name && r.number === number);
  for (const id of parsed.keys()) {
    const job = jobs.get(id);
    if (!job || latest.some((r) => r.reviewerId === job.reviewerId && r.createdAt > job.createdAt)) throw stale;
  }
  signal.throwIfAborted();
  if (!jobs.getConfig().t3Enabled) throw new Error("T3 Code integration is disabled.");
  // Once dispatched, disabling the integration must never interrupt the agent.
  const result = await runT3(args, undefined, prompt).catch(() => { throw new Error(uncertain); });
  if (!record(result) || typeof result.threadId !== "string" || !result.threadId ||
      typeof result.runId !== "string" || !result.runId ||
      (!newThread && (result.threadId !== threadId || (result.delivery !== "queued" && result.delivery !== "started")))) {
    throw new Error(uncertain);
  }
  return { threadId: result.threadId, delivery: result.delivery === "queued" ? "queued" : "started" };
}
