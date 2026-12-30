import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import type { AiReviewJob } from "../shared/aiReview.ts";
import type { T3Project, T3Thread } from "../shared/t3.ts";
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

function runT3(args: string[], signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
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
    proc.stdin?.end();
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
