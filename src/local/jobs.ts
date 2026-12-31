/**
 * Local review jobs: queue → prepare a worktree → run Claude or Codex → keep the result.
 *
 * Jobs are saved to ~/.easy-review/reviews as they progress, so a finished
 * review survives a restart; one that was mid-flight when the server stopped
 * comes back as failed rather than pretending to still be running.
 *
 * The checkouts they run in are large, so they don't outlive their use: they
 * go when nothing has used them for CHECKOUT_MAX_AGE_DAYS, or when you remove
 * them in Settings. Submitting your review of the pull request leaves them,
 * so you can still chat with Claude about its review. The review itself is
 * always kept.
 */

import { access, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  CHECKOUT_MAX_AGE_DAYS,
  DEFAULT_AI_CONFIG,
  activeInstructions,
  defaultModel,
  isActive,
  isBusy,
  prKey,
  providerName,
  reviewKey,
  type AiChatMessage,
  type AiQuestion,
  type AiReviewConfig,
  type AiReviewJob,
  type AiReviewSummary,
  type Checkout,
  type RemoveCheckoutsResult,
  type ReviewKind,
  type Reviewer,
} from "../shared/aiReview.ts";
import { GitHubClient } from "../server/github.ts";
import { verdictOf } from "../shared/findings.ts";
import { diskUsage, isStale, scanCheckouts } from "./checkouts.ts";
import { knownModels, runnableModel } from "./models.ts";
import {
  buildArgs,
  buildPrompt,
  buildQuestion,
  chatAnswer,
  questionMessage,
  runClaude,
  type ClaudeProcess,
  type ClaudeRun,
  type StreamState,
} from "./claude.ts";
import { runCodex } from "./codex.ts";
import { loadConfig, parseCloneMap, saveConfig } from "./config.ts";
import { checkoutRefs, prepareCommitWorktree, prepareWorktree, removeWorktree, resolveClone } from "./git.ts";
import { localPaths } from "./paths.ts";
import { nextReviews } from "./queue.ts";
import { seedReviewers } from "./reviewers.ts";
import { keepReport, placesReport } from "./reports.ts";
import { dropScreenshots, keepScreenshots } from "./screenshots.ts";

type Killable = { kill: () => void };

/** A question that can't be asked now; the message says why. */
export class ChatError extends Error {}

export function summarize(job: AiReviewJob): AiReviewSummary {
  const {
    id, reviewerId, reviewerName, owner, name, number, title, headSha, status, phase,
    createdAt, startedAt, finishedAt, updatedAt, error, costUsd, turns, chatPhase,
  } = job;
  return {
    id, kind: job.kind ?? "pr", baseSha: job.baseSha ?? null, adhoc: job.adhoc ?? false,
    reviewerId, reviewerName, owner, name, number, title, headSha, status, phase,
    createdAt, startedAt, finishedAt, updatedAt, error, costUsd, tokens: job.tokens ?? null, turns, chatPhase: chatPhase ?? null,
    // Kept when the review is finished; reviews saved before verdicts have none.
    verdict: job.verdict ?? null,
  };
}

function describePr(
  owner: string,
  name: string,
  number: number,
  pr: { title: string; body: string; author: string; url: string; baseRef: string; headSha: string },
): string {
  return `# ${pr.title}

- Repository: ${owner}/${name}
- Pull request: #${number} (${pr.url})
- Author: ${pr.author}
- Base branch: ${pr.baseRef}
- Head commit: ${pr.headSha}

## Description, as written by the author

${pr.body.trim() || "_No description._"}
`;
}

function describeCommits(
  owner: string,
  name: string,
  kind: Exclude<ReviewKind, "pr">,
  c: { baseRef: string; baseSha: string | null; headRef: string; headSha: string },
): string {
  if (kind === "repo") {
    return `# ${owner}/${name} at ${c.headRef}

- Repository: ${owner}/${name} (https://github.com/${owner}/${name})
- Commit: ${c.headSha}${c.headRef !== c.headSha ? ` (${c.headRef})` : ""}

This is a review of the whole repository as it stands at that commit. There is no pull request, and no diff.
`;
  }
  const at = (ref: string, sha: string | null) => `${sha}${ref !== sha ? ` (${ref})` : ""}`;
  return `# ${c.baseRef} → ${c.headRef}

- Repository: ${owner}/${name}
- Base: ${at(c.baseRef, c.baseSha)}
- Head: ${at(c.headRef, c.headSha)}
- On GitHub: https://github.com/${owner}/${name}/compare/${c.baseSha}...${c.headSha}

This is a review of the changes from the base to the head. There is no pull request, so no description.
`;
}

function answer(text: string, error = false): AiChatMessage {
  return { role: "assistant", text, ...(error ? { error: true } : {}), at: new Date().toISOString() };
}

export class ReviewJobs {
  private jobs = new Map<string, AiReviewJob>();
  /** The git or claude process each running job is waiting on. */
  private procs = new Map<string, Killable>();
  /** Sends a question to each review Claude is running. */
  private inputs = new Map<string, ClaudeProcess["send"]>();
  private running = new Set<string>();
  private cancelled = new Set<string>();
  /** The claude process answering each job's question, and those stopped. */
  private chats = new Map<string, Killable>();
  private chatsStopped = new Set<string>();
  /** Serialises clone/fetch/worktree work per repository. */
  private locks = new Map<string, Promise<unknown>>();
  private saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private config: AiReviewConfig = DEFAULT_AI_CONFIG;

  constructor(
    private readonly getToken: () => Promise<string | undefined>,
    /** `autoSweep: false` skips the startup and hourly clean-up — for tests. */
    private readonly options: { autoSweep?: boolean } = {},
  ) {}

  async init(): Promise<void> {
    this.config = await loadConfig();
    await seedReviewers(this.config.instructions);
    const dir = localPaths().reviews;
    await mkdir(dir, { recursive: true });

    for (const file of await readdir(dir)) {
      if (!file.endsWith(".json")) continue;
      try {
        const job = (await Bun.file(join(dir, file)).json()) as AiReviewJob;
        // Saved before there were reviewers.
        job.reviewerId ??= "";
        job.reviewerName ??= "Claude";
        job.instructions ??= "";
        job.chatPhase ??= null;
        // Saved before there was anything but pull requests to review.
        job.kind ??= "pr";
        job.baseSha ??= null;
        job.adhoc ??= false;
        if (job.chatPhase) {
          job.chat = [...(job.chat ?? []), answer("The server stopped while Claude was answering.", true)];
          job.chatPhase = null;
          await this.save(job);
        }
        if (isActive(job.status)) {
          Object.assign(job, {
            status: "failed",
            phase: "Interrupted",
            error: "The server stopped while this review was running.",
            finishedAt: job.finishedAt ?? new Date().toISOString(),
          });
          await this.save(job);
        }
        this.jobs.set(job.id, job);
      } catch {
        // One unreadable file shouldn't hide the rest.
      }
    }

    if (this.options.autoSweep !== false) {
      const sweep = () =>
        void this.sweepStaleCheckouts()
          .then(({ removed }) => {
            if (removed.length === 0) return;
            const s = removed.length === 1 ? "" : "s";
            console.log(`  removed ${removed.length} checkout${s} unused for ${CHECKOUT_MAX_AGE_DAYS} days`);
          })
          .catch(() => {});
      // Not awaited: removing a few big checkouts shouldn't hold up startup.
      sweep();
      setInterval(sweep, 60 * 60 * 1000).unref();
    }
  }

  getConfig(): AiReviewConfig {
    return this.config;
  }

  async setConfig(input: unknown): Promise<AiReviewConfig> {
    this.config = await saveConfig(input);
    this.pump(); // A higher concurrency limit may free queued jobs.
    return this.config;
  }

  counts() {
    let running = 0;
    let queued = 0;
    for (const job of this.jobs.values()) {
      if (job.status === "queued") queued++;
      else if (isActive(job.status)) running++;
    }
    return { running, queued };
  }

  list(): AiReviewSummary[] {
    return [...this.jobs.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(summarize);
  }

  get(id: string): AiReviewJob | undefined {
    return this.jobs.get(id);
  }

  /**
   * Starts a review of a pull request by each reviewer — or, for a reviewer
   * already reviewing it, returns the review under way. `adhoc` when it was
   * asked for from New review rather than from a list.
   */
  async start(
    owner: string,
    name: string,
    number: number,
    reviewers: Reviewer[],
    { adhoc = false, t3Head }: { adhoc?: boolean; t3Head?: string } = {},
  ): Promise<AiReviewJob[]> {
    const key = prKey({ owner, name, number });
    const pending = this.underWay(key, reviewers);
    if (pending.done) return pending.jobs;

    const pr = await (await this.github()).fetchPullRequest(owner, name, number);
    if (t3Head) {
      if (!this.config.t3Enabled) throw new Error("T3 Code integration is disabled.");
      if (pr.headSha !== t3Head) throw new Error("The PR changed again. Refresh before re-reviewing.");
      // Another window may have started (or finished) the new pass during the GitHub request.
      for (const job of this.jobs.values()) {
        if (reviewKey(job) === key && (isActive(job.status) || (job.headSha === t3Head && job.status === "done"))) {
          pending.running.set(job.reviewerId, job);
        }
      }
    }
    return this.enqueue(reviewers, pending.running, describePr(owner, name, number, pr), (reviewer) =>
      this.newJob(reviewer, {
        kind: "pr",
        owner,
        name,
        number,
        title: pr.title,
        headSha: pr.headSha,
        baseRef: pr.baseRef,
        baseSha: null,
        adhoc,
      }),
    );
  }

  /**
   * Starts a review of commits that aren't a pull request: the changes from
   * `base` to `head` ("diff"), or the whole repository at `head` ("repo"; no
   * head means its default branch). Each is a branch, a tag or a commit,
   * resolved to a commit here, so the review stays of what you asked for.
   */
  async startCommits(
    owner: string,
    name: string,
    target: { kind: "diff"; base: string; head: string } | { kind: "repo"; head: string },
    reviewers: Reviewer[],
  ): Promise<AiReviewJob[]> {
    const gh = await this.github();
    const headRef = target.head.trim() || (await gh.fetchDefaultBranch(owner, name));
    const headSha = await gh.resolveCommit(owner, name, headRef);
    const baseRef = target.kind === "diff" ? target.base.trim() : "";
    const baseSha = target.kind === "diff" ? await gh.resolveCommit(owner, name, baseRef) : null;
    if (baseSha === headSha) throw new Error("The base and the head are the same commit: there is nothing to review.");

    const fields = { kind: target.kind, owner, name, number: 0, headSha, baseSha, baseRef, adhoc: true };
    const pending = this.underWay(reviewKey(fields), reviewers);
    if (pending.done) return pending.jobs;

    const title =
      target.kind === "diff" ? `${baseRef} → ${headRef}` : `${owner}/${name} at ${headRef}`;
    const description = describeCommits(owner, name, target.kind, { baseRef, baseSha, headRef, headSha });
    return this.enqueue(reviewers, pending.running, description, (reviewer) => ({
      ...this.newJob(reviewer, { ...fields, title }),
      headRef,
    }));
  }

  async currentHead({ owner, name, number }: Pick<AiReviewSummary, "owner" | "name" | "number">): Promise<string> {
    return (await (await this.github()).fetchPullRequest(owner, name, number)).headSha;
  }

  private async github(): Promise<GitHubClient> {
    const token = await this.getToken();
    if (!token) throw new Error("Not signed in to GitHub — run `gh auth login`.");
    return new GitHubClient(token);
  }

  /** The reviews of this already running, by reviewer; `done` when every reviewer has one. */
  private underWay(key: string, reviewers: Reviewer[]) {
    const running = new Map<string, AiReviewJob>();
    for (const job of this.jobs.values()) {
      if (reviewKey(job) === key && isActive(job.status)) running.set(job.reviewerId, job);
    }
    const done = reviewers.every((r) => running.has(r.id));
    return { running, done, jobs: done ? reviewers.map((r) => running.get(r.id) as AiReviewJob) : [] };
  }

  private async enqueue(
    reviewers: Reviewer[],
    running: Map<string, AiReviewJob>,
    description: string,
    make: (reviewer: Reviewer) => AiReviewJob,
  ): Promise<AiReviewJob[]> {
    const started: AiReviewJob[] = [];
    for (const reviewer of reviewers) {
      const existing = running.get(reviewer.id);
      if (existing) {
        started.push(existing);
        continue;
      }
      const job = make(reviewer);
      this.jobs.set(job.id, job);
      await this.save(job);
      this.descriptions.set(job.id, description);
      started.push(job);
    }
    this.pump();
    return started;
  }

  private newJob(
    reviewer: Reviewer,
    target: Pick<AiReviewJob, "kind" | "owner" | "name" | "number" | "title" | "headSha" | "baseRef" | "baseSha" | "adhoc">,
  ): AiReviewJob {
    const now = new Date().toISOString();
    return {
      id: crypto.randomUUID(),
      reviewerId: reviewer.id,
      reviewerName: reviewer.name,
      instructions: reviewer.instructions,
      concurrency: reviewer.concurrency,
      provider: reviewer.provider,
      modelChoice: reviewer.model,
      // Taken now, like the reviewer's: what you switch on or off later is for later reviews.
      globalInstructions: activeInstructions(this.config.globalInstructions),
      ...target,
      status: "queued",
      phase: "Waiting for a free slot",
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      updatedAt: now,
      error: null,
      costUsd: null,
      tokens: null,
      turns: null,
      chatPhase: null,
      verdict: null,
      review: null,
      activity: [],
      clonePath: null,
      cloneSource: null,
      worktreePath: null,
      sessionId: null,
      model: null,
      stderrTail: null,
    };
  }

  cancel(id: string): AiReviewJob | undefined {
    const job = this.jobs.get(id);
    if (!job || !isActive(job.status)) return job;
    this.cancelled.add(id);
    this.procs.get(id)?.kill();
    // A queued job has no process yet; it's finished here and now.
    if (job.status === "queued") this.finish(job, { status: "cancelled", phase: "Cancelled" });
    return job;
  }

  async remove(id: string): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (isActive(job.status)) throw new Error("Cancel the review before deleting it.");
    this.stopChat(id);

    const others = [...this.jobs.values()].filter((j) => j.id !== id);
    if (job.clonePath && job.worktreePath) {
      // A re-review of the same commit shares the checkout; leave it for them.
      const shared = others.some((j) => j.worktreePath === job.worktreePath);
      if (!shared) {
        const { refs, number } = checkoutRefs(job.worktreePath);
        // A pull request's refs serve every checkout of it; the others' are the checkout's own.
        const needed = number !== null && others.some((j) => j.kind === "pr" && prKey(j) === prKey(job));
        await removeWorktree(job.clonePath, job.worktreePath, needed ? [] : refs);
      }
    }

    this.jobs.delete(id);
    clearTimeout(this.saveTimers.get(id));
    await rm(join(localPaths().reviews, `${id}.json`), { force: true });
    await dropScreenshots(id);
    return true;
  }

  /* ---------------------------------------------------------------------- */
  /* Follow-up questions                                                     */
  /* ---------------------------------------------------------------------- */

  /**
   * Asks a question about a finished review, in the Claude session that
   * wrote it, in its checkout and with the tools it had. Returns at once; the
   * answer arrives on the job, with chatPhase saying what Claude is doing.
   */
  async ask(id: string, question: string, quote?: string): Promise<AiReviewJob> {
    const job = this.jobs.get(id);
    if (!job) throw new ChatError("No such review");
    if (isActive(job.status)) throw new ChatError("Wait for the review to finish.");
    const agent = providerName(job.provider);
    if (job.chatPhase) throw new ChatError(`${agent} is still answering the last question.`);
    if (!job.sessionId) throw new ChatError(`This review has no ${agent} session to continue.`);
    const cwd = job.worktreePath;
    if (!cwd || !(await access(cwd).then(() => true, () => false))) {
      throw new ChatError("Its checkout has been removed, so its session can't be continued. Re-run the review to ask about it.");
    }

    const asked: AiChatMessage = {
      role: "user",
      text: question.trim(),
      ...(quote?.trim() ? { quote: quote.trim() } : {}),
      at: new Date().toISOString(),
    };
    this.update(job, { chat: [...(job.chat ?? []), asked], chatPhase: "Thinking" });
    void this.answer(job, cwd, job.sessionId, buildQuestion(question, quote)).finally(() => {
      this.chats.delete(id);
      this.chatsStopped.delete(id);
    });
    return job;
  }

  /* ---------------------------------------------------------------------- */
  /* Questions while it runs                                                 */
  /* ---------------------------------------------------------------------- */

  /**
   * A question or instruction for a review under way, which it addresses
   * before it finishes. Before Claude has started, it goes in the prompt;
   * after, straight into the session.
   */
  question(id: string, text: string): AiReviewJob {
    const job = this.jobs.get(id);
    if (!job) throw new ChatError("No such review");
    if (!isActive(job.status)) throw new ChatError("The review has finished. Ask about it in its chat instead.");
    const send = this.inputs.get(id);
    if (send && !send(questionMessage(text))) {
      throw new ChatError("The review is finishing, so it can't take a question now. Ask in its chat once it's done.");
    }
    const asked: AiQuestion = { text: text.trim(), at: new Date().toISOString(), delivered: false };
    this.update(job, { questions: [...(job.questions ?? []), asked] });
    return job;
  }

  stopChat(id: string): AiReviewJob | undefined {
    const job = this.jobs.get(id);
    if (!job?.chatPhase) return job;
    this.chatsStopped.add(id);
    this.chats.get(id)?.kill();
    return job;
  }

  private async answer(job: AiReviewJob, cwd: string, sessionId: string, prompt: string): Promise<void> {
    const config = this.config;
    let reply: AiChatMessage;
    let session = sessionId;
    try {
      let seen = 0;
      const result = await this.runAgent(job, {
        cwd,
        prompt,
        resume: sessionId,
        // The mode it reviewed in; reviews from before the setting continue in safe mode.
        yolo: job.yolo ?? false,
        config,
        onSpawn: (proc) => {
          this.chats.set(job.id, proc);
          if (this.chatsStopped.has(job.id)) proc.kill();
        },
        onState: (state: StreamState) => {
          if (state.activity.length === seen) return;
          seen = state.activity.length;
          this.update(job, { chatPhase: state.activity.at(-1) ?? job.chatPhase }, { quiet: true });
        },
      });
      session = result.state.sessionId ?? sessionId;
      await keepScreenshots(cwd, job.id).catch(() => []);
      const r = result.state.result;
      reply = this.chatsStopped.has(job.id)
        ? answer("Stopped.", true)
        : r?.ok && r.text.trim()
          ? { ...answer(chatAnswer(r.text)), costUsd: r.costUsd }
          : answer(
              result.timedOut
                ? `Timed out after ${config.timeoutMinutes} minutes.`
                : r && !r.ok
                  ? `${providerName(job.provider)} stopped with an error${r.text ? `: ${r.text.slice(0, 300)}` : "."}`
                  : `${job.provider ?? "claude"} exited with code ${result.exitCode} without an answer.${
                      result.stderr.trim() ? ` ${result.stderr.trim().split("\n").slice(-3).join(" ")}` : ""
                    }`,
              true,
            );
    } catch (err) {
      reply = answer(err instanceof Error ? err.message : String(err), true);
    }
    this.update(job, { chat: [...(job.chat ?? []), reply], chatPhase: null, sessionId: session });
  }

  /* ---------------------------------------------------------------------- */
  /* Checkouts                                                               */
  /* ---------------------------------------------------------------------- */

  /** Measured sizes, remembered until a review runs in that checkout again. */
  private sizes = new Map<string, { usedAt: string; bytes: number | null }>();

  /** Everything checked out, most recently used first. Sizes cost a `du` each. */
  async listCheckouts({ sizes = false }: { sizes?: boolean } = {}): Promise<Checkout[]> {
    const checkouts = await scanCheckouts(this.jobs.values());
    if (!sizes) return checkouts;
    return Promise.all(
      checkouts.map(async (checkout) => {
        let known = this.sizes.get(checkout.path);
        if (!known || known.usedAt !== checkout.lastUsedAt) {
          known = { usedAt: checkout.lastUsedAt, bytes: await diskUsage(checkout.path) };
          this.sizes.set(checkout.path, known);
        }
        return { ...checkout, sizeBytes: known.bytes };
      }),
    );
  }

  /**
   * Removes checkouts. Only paths that really are checkouts are touched —
   * anything else is refused, whatever the request says — and never one a
   * review is running in. The reviews themselves are kept.
   */
  async removeCheckouts(paths: readonly string[]): Promise<RemoveCheckoutsResult> {
    const result: RemoveCheckoutsResult = { removed: [], failed: [] };
    const all = await scanCheckouts(this.jobs.values());
    const wanted = new Set(paths);
    const known = new Set(all.map((checkout) => checkout.path));
    for (const path of wanted) {
      if (!known.has(path)) result.failed.push({ path, error: "Not a checkout" });
    }

    const gone = new Set<string>();
    for (const checkout of all) {
      if (!wanted.has(checkout.path)) continue;
      try {
        await this.removeCheckout(checkout, all, gone);
        gone.add(checkout.path);
        result.removed.push(checkout.path);
      } catch (err) {
        result.failed.push({
          path: checkout.path,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return result;
  }

  /** Removes checkouts that nothing has used for CHECKOUT_MAX_AGE_DAYS. */
  async sweepStaleCheckouts(now = Date.now()): Promise<RemoveCheckoutsResult> {
    const all = await scanCheckouts(this.jobs.values());
    // A checkout deleted by hand would leave its review offering a command
    // that `cd`s into nothing, so forget it.
    const onDisk = new Set(all.map((checkout) => checkout.path));
    for (const job of this.jobs.values()) {
      if (job.worktreePath && !onDisk.has(job.worktreePath) && !isBusy(job)) {
        this.update(job, { worktreePath: null });
      }
    }
    const stale = all.filter((checkout) => isStale(checkout, now)).map((checkout) => checkout.path);
    return stale.length > 0 ? this.removeCheckouts(stale) : { removed: [], failed: [] };
  }

  private async removeCheckout(checkout: Checkout, all: Checkout[], gone: Set<string>): Promise<void> {
    // The same lock that preparing a checkout takes, so the two never overlap.
    await this.withLock(`${checkout.owner}/${checkout.name}`.toLowerCase(), async () => {
      // Asked again inside the lock: a review may have started here meanwhile.
      const busy = [...this.jobs.values()].some((job) => job.worktreePath === checkout.path && isBusy(job));
      if (busy) throw new Error("A review is running in this checkout");

      if (checkout.clonePath) {
        // A PR's refs are shared by every checkout of it in that clone; the others' are their own.
        const { refs } = checkoutRefs(checkout.path);
        const needed =
          checkout.kind === "pr" &&
          all.some(
            (other) =>
              other.path !== checkout.path &&
              !gone.has(other.path) &&
              other.clonePath === checkout.clonePath &&
              other.kind === "pr" &&
              other.number === checkout.number,
          );
        await removeWorktree(checkout.clonePath, checkout.path, needed ? [] : refs);
      } else {
        await rm(checkout.path, { recursive: true, force: true });
      }

      this.sizes.delete(checkout.path);
      for (const job of this.jobs.values()) {
        if (job.worktreePath === checkout.path) this.update(job, { worktreePath: null });
      }
    });
  }

  /* ---------------------------------------------------------------------- */

  /** PR descriptions are fetched once, at start; held here until the job runs. */
  private descriptions = new Map<string, string>();

  /**
   * A reviewer's limit changed: the reviews of it still waiting take the new
   * one (those running carry on), and any it frees start.
   */
  setReviewerLimit(reviewerId: string, concurrency: number | null): void {
    for (const job of this.jobs.values()) {
      if (job.status === "queued" && job.reviewerId === reviewerId) job.concurrency = concurrency;
    }
    this.pump();
  }

  private pump(): void {
    const all = [...this.jobs.values()];
    const { start, heldByReviewer } = nextReviews(
      all.filter((j) => j.status === "queued" && !this.running.has(j.id)),
      all.filter((j) => this.running.has(j.id)),
      this.config.maxConcurrent,
    );
    const held = new Set(heldByReviewer);
    for (const job of all) {
      if (job.status !== "queued" || start.includes(job)) continue;
      const phase = held.has(job)
        ? `Waiting: ${job.reviewerName} runs ${job.concurrency} at once`
        : "Waiting for a free slot";
      if (job.phase !== phase) this.update(job, { phase }, { quiet: true });
    }

    for (const job of start) {
      this.running.add(job.id);
      void this.run(job).finally(() => {
        this.running.delete(job.id);
        this.procs.delete(job.id);
        this.inputs.delete(job.id);
        this.cancelled.delete(job.id);
        this.descriptions.delete(job.id);
        this.pump();
      });
    }
  }

  private async run(job: AiReviewJob): Promise<void> {
    const config = this.config;
    const phase = (text: string) => this.update(job, { phase: text });
    const onSpawn = (proc: Killable) => this.procs.set(job.id, proc);

    try {
      this.update(job, {
        status: "preparing",
        phase: "Finding a local clone",
        startedAt: new Date().toISOString(),
      });

      const repo = `${job.owner}/${job.name}`.toLowerCase();
      const { clone, worktree } = await this.withLock(repo, async () => {
        const clone = await resolveClone(job.owner, job.name, parseCloneMap(config.clones), phase);
        this.update(job, { clonePath: clone.path, cloneSource: clone.source });
        if (this.cancelled.has(job.id)) return { clone, worktree: null };
        const description = this.descriptions.get(job.id) ?? `# ${job.title}\n`;
        const worktree =
          job.kind === "pr"
            ? await prepareWorktree(
                clone,
                { owner: job.owner, name: job.name, number: job.number, baseRef: job.baseRef, description },
                phase,
                onSpawn,
              )
            : await prepareCommitWorktree(
                clone,
                { owner: job.owner, name: job.name, kind: job.kind, headSha: job.headSha, baseSha: job.baseSha, description },
                phase,
                onSpawn,
              );
        return { clone, worktree };
      });

      if (this.cancelled.has(job.id) || !worktree) {
        this.finish(job, { status: "cancelled", phase: "Cancelled" });
        return;
      }

      this.update(job, {
        status: "reviewing",
        phase: `${providerName(job.provider)} is reading the diff`,
        worktreePath: worktree.path,
        headSha: worktree.headSha,
        clonePath: clone.path,
        // How it ran, for its questions and for continuing it in a terminal.
        yolo: config.yolo,
      });

      let seen = 0;
      // Questions asked before now go in the prompt; any asked after are sent
      // as messages, in order, so the nth is message n + 1 (the prompt is the first).
      const early = job.questions?.length ?? 0;
      const result = await this.runAgent(job, {
        cwd: worktree.path,
        // Legacy jobs, from before reviewers, re-run with the old setting.
        prompt: buildPrompt(
          job,
          job.instructions || config.instructions,
          (job.questions ?? []).map((q) => q.text),
          job.globalInstructions,
        ),
        yolo: config.yolo,
        config,
        onSpawn: (proc) => {
          onSpawn(proc);
          // Cancelled while its model was being checked, before there was a process to stop.
          if (this.cancelled.has(job.id)) proc.kill();
          // Asked while it was starting: too late for the prompt, too early to have been sent.
          for (const q of job.questions?.slice(early) ?? []) proc.send(questionMessage(q.text));
          this.inputs.set(job.id, proc.send);
        },
        onState: (state: StreamState) => {
          const fresh = state.activity.slice(seen).map((text) => ({
            at: new Date().toISOString(),
            text,
          }));
          seen = state.activity.length;
          const questions = job.questions ?? [];
          const reached = state.delivered > 0 ? early + state.delivered - 1 : 0;
          this.update(
            job,
            {
              sessionId: state.sessionId,
              model: state.model,
              activity: fresh.length ? [...job.activity, ...fresh].slice(-200) : job.activity,
              phase: fresh.at(-1)?.text ?? job.phase,
              ...(questions.some((q, i) => i < reached && !q.delivered) && {
                questions: questions.map((q, i) => (i < reached ? { ...q, delivered: true } : q)),
              }),
            },
            { quiet: true },
          );
        },
      });

      const tail = result.stderr.trim().split("\n").slice(-15).join("\n") || null;
      const r = result.state.result;
      // Before the worktree can be cleaned up: they're part of the review.
      await keepScreenshots(worktree.path, job.id).catch(() => []);
      // Only for a review that shows one: reviewers started together share the checkout.
      if (r?.ok && placesReport(r.text)) {
        await keepReport(worktree.path, job.id, new Date(job.startedAt ?? job.createdAt)).catch(() => false);
      }

      if (this.cancelled.has(job.id)) {
        this.finish(job, { status: "cancelled", phase: "Cancelled", stderrTail: tail });
      } else if (r?.ok && r.text.trim()) {
        this.finish(job, {
          status: "done",
          phase: "Review ready",
          review: r.text,
          verdict: verdictOf(r.text),
          costUsd: r.costUsd,
          tokens: r.tokens ?? null,
          turns: r.turns ?? job.turns,
          sessionId: result.state.sessionId ?? job.sessionId,
          stderrTail: tail,
        });
      } else {
        const why = result.timedOut
          ? `Timed out after ${config.timeoutMinutes} minutes.`
          : r && !r.ok
            ? `${providerName(job.provider)} stopped with an error${r.text ? `: ${r.text.slice(0, 300)}` : "."}`
            : `${job.provider ?? "claude"} exited with code ${result.exitCode} without a review.`;
        this.finish(job, { status: "failed", phase: "Failed", error: why, stderrTail: tail });
      }
    } catch (err) {
      const cancelled = this.cancelled.has(job.id);
      this.finish(job, {
        status: cancelled ? "cancelled" : "failed",
        phase: cancelled ? "Cancelled" : "Failed",
        error: cancelled ? null : err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Runs the review's CLI, Claude Code or Codex, as its reviewer was set.
   * With `resume`, asks `prompt` in that session: a question in the chat.
   * Without, starts the review, which takes questions while it runs.
   */
  private async runAgent(
    job: AiReviewJob,
    opts: {
      cwd: string;
      prompt: string;
      resume?: string;
      yolo: boolean;
      config: AiReviewConfig;
      onState: (state: StreamState) => void;
      onSpawn: (proc: ClaudeProcess) => void;
    },
  ): Promise<ClaudeRun> {
    const { cwd, prompt, resume, yolo, config, onState, onSpawn } = opts;
    const provider = job.provider ?? "claude";
    // A reviewer on the default takes its provider's model in Settings, if one is set there. One the
    // CLI no longer lists falls back to Settings', and then to the CLI's own: a reviewer saved with
    // a model that's since been retired still runs.
    const wanted = job.modelChoice ?? "";
    const fallback = defaultModel(provider, config);
    const model = wanted || fallback ? runnableModel(wanted, fallback, await knownModels(provider)) : "";
    const timeoutMs = config.timeoutMinutes * 60_000;
    if (provider === "codex") {
      return runCodex({
        cwd,
        prompt,
        session: resume,
        chat: resume !== undefined,
        settings: { model, effort: config.effort, yolo, kind: job.kind },
        timeoutMs,
        onState,
        onSpawn,
      });
    }
    const settings = { model, effort: config.effort, yolo };
    return resume !== undefined
      ? runClaude({ cwd, args: buildArgs(prompt, settings, resume, job.kind), timeoutMs, onState, onSpawn })
      : runClaude({ cwd, args: buildArgs(null, settings, undefined, job.kind), prompt, timeoutMs, onState, onSpawn });
  }

  private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(fn);
    this.locks.set(key, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(key) === next) this.locks.delete(key);
    }
  }

  private finish(job: AiReviewJob, patch: Partial<AiReviewJob>): void {
    this.update(job, { ...patch, finishedAt: new Date().toISOString() });
  }

  /** Status changes are saved at once; streaming progress at most every 2s. */
  private update(job: AiReviewJob, patch: Partial<AiReviewJob>, opts: { quiet?: boolean } = {}): void {
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    if (!opts.quiet) {
      clearTimeout(this.saveTimers.get(job.id));
      this.saveTimers.delete(job.id);
      void this.save(job);
    } else if (!this.saveTimers.has(job.id)) {
      this.saveTimers.set(
        job.id,
        setTimeout(() => {
          this.saveTimers.delete(job.id);
          void this.save(job);
        }, 2_000),
      );
    }
  }

  private async save(job: AiReviewJob): Promise<void> {
    if (!this.jobs.has(job.id)) return; // deleted meanwhile
    await Bun.write(join(localPaths().reviews, `${job.id}.json`), JSON.stringify(job, null, 2));
  }
}
