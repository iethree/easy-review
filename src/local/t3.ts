import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import type { ReviewSubject } from "../shared/aiReview.ts";
import type { T3Project, T3Receipt, T3Thread } from "../shared/t3.ts";
import { t3Prompt, type T3Draft } from "../shared/t3Prompt.ts";
import type { ReviewJobs } from "./jobs.ts";
import { childEnv } from "./env.ts";
import { parseCloneMap } from "./config.ts";
import { findLocalClone, findRemote, git } from "./git.ts";
import { expandHome } from "./paths.ts";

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
export async function discoverT3(pr: ReviewSubject, override: string, signal: AbortSignal, clones = ""): Promise<T3Project> {
  signal.throwIfAborted();
  const candidate = override.trim() || (await findLocalClone(pr.owner, pr.name, parseCloneMap(clones), signal))?.path;
  if (!candidate || !isAbsolute(expandHome(candidate))) throw new Error("Enter the absolute path of your T3 project checkout.");
  const repo = `${pr.owner}/${pr.name}`;
  const path = await realpath(expandHome(candidate)).catch(() => null);
  signal.throwIfAborted();
  if (!path || !(await findRemote(path, repo))) throw new Error(`Choose a checkout with a GitHub remote for ${repo}.`);
  signal.throwIfAborted();
  const root = await git(["rev-parse", "--show-toplevel"], { cwd: path, timeoutMs: 5000 });
  if (root.trim() !== path) throw new Error("Choose the repository root for the T3 project.");
  const rows = await runT3(["list", "--project", path], signal);
  return { path, threads: parseThreads(rows, repo, pr.number) };
}

const uncertain = "Delivery unconfirmed.";

/** A draft review as the browser sends it, for T3 and kban alike: something in it, and all of it on one commit. */
export function validDraft(value: unknown): value is T3Draft {
  if (!record(value) || typeof value.headSha !== "string" || !/^[a-f0-9]{40}$/i.test(value.headSha) ||
      typeof value.summary !== "string" || !Array.isArray(value.comments) ||
      (!value.summary.trim() && !value.comments.length)) return false;
  return value.comments.every((c) => record(c) &&
    typeof c.body === "string" && c.body.trim() &&
    typeof c.path === "string" && c.path.trim() &&
    (c.side === "LEFT" || c.side === "RIGHT") &&
    typeof c.line === "number" && Number.isSafeInteger(c.line) && c.line > 0 &&
    (c.startLine === undefined || (typeof c.startLine === "number" && Number.isSafeInteger(c.startLine) &&
      c.startLine > 0 && c.startLine <= c.line)) && c.commitId === value.headSha);
}

/** The sidebar owns the draft. Build the prompt here from validated fields, never raw CLI arguments. */
export async function sendT3(
  jobs: Pick<ReviewJobs, "getConfig" | "currentHead">,
  pr: ReviewSubject,
  input: unknown,
  signal: AbortSignal,
): Promise<T3Receipt> {
  if (!record(input)) throw new Error("Missing T3 request.");
  const { path, draft, action, instructions, threadId, newThread } = input;
  if (typeof path !== "string" || !path || typeof instructions !== "string" || instructions.length > 20000 ||
      (action !== "Fix" && action !== "Investigate" && action !== "Fix and push") ||
      !(newThread === true && threadId === null || newThread === false && typeof threadId === "string" && threadId)) {
    throw new Error("Choose an action and destination.");
  }
  if (!validDraft(draft)) throw new Error("Provide a summary or comments on the reviewed commit.");
  const { headSha } = draft;
  const prompt = t3Prompt(pr, draft, action, instructions);
  signal.throwIfAborted();
  // A diff or a repository is of fixed commits: only a pull request moves on.
  if (!pr.target && await jobs.currentHead(pr) !== headSha) throw new Error("The PR has changed. Refresh and check your draft.");
  if (!jobs.getConfig().t3Enabled) throw new Error("T3 Code integration is disabled.");
  const project = await discoverT3(pr, path, signal);
  if (project.path !== path) throw new Error("The checkout has moved. Refresh the destination.");
  let args: string[];
  if (newThread) {
    signal.throwIfAborted();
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
