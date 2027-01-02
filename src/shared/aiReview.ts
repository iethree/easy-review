/** Types for local Claude Code and Codex reviews, shared by the local server and the client. */

import { overallVerdict, type AiVerdict } from "./findings.ts";
import type { PullRequest } from "./types.ts";

export type AiReviewStatus =
  | "queued"
  | "preparing"
  | "reviewing"
  | "done"
  | "failed"
  | "cancelled";

export const ACTIVE_STATUSES: readonly AiReviewStatus[] = ["queued", "preparing", "reviewing"];

export function isActive(status: AiReviewStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

/** How many of these reviews are still under way: queued, preparing or reviewing. */
export function activeCount(reviews: readonly Pick<AiReviewSummary, "status">[]): number {
  return reviews.filter((r) => isActive(r.status)).length;
}

/** Reviewing, or answering a question about its review: either way, its checkout is in use. */
export function isBusy(job: Pick<AiReviewSummary, "status" | "chatPhase">): boolean {
  return isActive(job.status) || Boolean(job.chatPhase);
}

export type AiReviewEffort = "" | "low" | "medium" | "high" | "xhigh" | "max";

/** The CLI that runs a reviewer: Claude Code (`claude`) or Codex (`codex`). */
export type AiProvider = "claude" | "codex";

export const PROVIDERS: readonly AiProvider[] = ["claude", "codex"];

/** "Claude" or "Codex", for messages and labels. */
export function providerName(provider: AiProvider | undefined): string {
  return provider === "codex" ? "Codex" : "Claude";
}

/** One model a CLI offers, as its model menu shows it. */
export interface ModelOption {
  /** What goes after --model / -m. */
  value: string;
  label: string;
  description: string;
}

/** A provider's models: the newest of each family, in its CLI's order; none when its CLI isn't there. */
export interface ProviderModels {
  provider: AiProvider;
  label: string;
  available: boolean;
  error: string | null;
  models: ModelOption[];
  /** Every model name the CLI takes, older and hidden ones too: a reviewer naming one runs on it. */
  known: string[];
}

export interface ModelsResponse {
  providers: ProviderModels[];
}

export interface AiReviewConfig {
  /**
   * The standing instructions from before there were reviewers. Only read
   * once, to seed the first reviewer (see src/local/reviewers.ts).
   */
  instructions: string;
  /** Model alias or id for Claude reviewers left on the default; empty uses the CLI's default. */
  model: string;
  /** Likewise for Codex reviewers left on the default. */
  codexModel: string;
  effort: AiReviewEffort;
  timeoutMinutes: number;
  maxConcurrent: number;
  /**
   * Optional `owner/name = /path/to/clone` lines. Clones in the usual places
   * (~/projects/<name> and friends) are found without this.
   */
  clones: string;
  /**
   * Off (safe mode, the default): Claude only reads the code — Read, Grep and
   * Glob — fenced off from the pull request's settings, hooks and MCP
   * servers. On (YOLO mode), for code you trust: every tool, no permission
   * checks, your MCP servers, and the repository's own settings and hooks. It
   * runs the pull request's code on this machine, as you.
   */
  yolo: boolean;
  /** Explicit opt-in to sending findings to a local T3 Code project. */
  t3Enabled: boolean;
  /** Allow sending a draft review to the linked kban board. */
  kbanEnabled: boolean;
  /** Added to every review, whichever reviewer runs it; in order. */
  globalInstructions: InstructionSet[];
}

/**
 * Instructions for every review — "we're on Java 21", "flag any new
 * dependency" — added after the reviewer's own. Switched off, a set is kept
 * but left out.
 */
export interface InstructionSet {
  id: string;
  name: string;
  instructions: string;
  enabled: boolean;
}

/** The sets a review started now gets: those switched on, with something in them. */
export function activeInstructions(sets: readonly InstructionSet[]): { name: string; instructions: string }[] {
  return sets
    .filter((s) => s.enabled && s.instructions.trim())
    .map((s) => ({ name: s.name.trim(), instructions: s.instructions.trim() }));
}

/** The tools a review gets in safe mode. In YOLO mode it gets all of them. */
export const SAFE_TOOLS = ["Read", "Grep", "Glob"] as const;

/**
 * A named set of review instructions — "Security", "Performance" — kept as a
 * Markdown file in ~/.easy-review/reviewers. A pull request can be reviewed
 * by several at once, each in its own Claude session.
 */
export interface Reviewer {
  /** The file name, without .md. */
  id: string;
  name: string;
  instructions: string;
  /**
   * How many of this reviewer's reviews may run at once; null for as many as
   * the total allows (AiReviewConfig.maxConcurrent).
   */
  concurrency: number | null;
  /** The CLI it runs in. */
  provider: AiProvider;
  /**
   * Model alias or id; empty for the default: the provider's model in
   * Settings (see defaultModel), or else the CLI's own.
   */
  model: string;
}

/** The model a reviewer left on the default runs with: Settings' for its provider; empty for the CLI's own. */
export function defaultModel(provider: AiProvider, config: Pick<AiReviewConfig, "model" | "codexModel">): string {
  return provider === "codex" ? config.codexModel : config.model;
}

/**
 * A model as a reviewer file and a form give it: a CLI's alias or id, which
 * goes in argv, so nothing that could pass for a flag or hold a space.
 */
export const MODEL_ID = /^[A-Za-z0-9][\w.:/@[\]-]{0,127}$/;

/**
 * Whether `model` is one of the names a CLI takes (ProviderModels.known):
 * "opus[1m]", claude's context-window suffix on a model it lists, is.
 */
export function takesModel(known: readonly string[], model: string): boolean {
  const wanted = [model, model.replace(/\[[^\]]*\]$/, "")].map((m) => m.toLowerCase());
  return known.some((k) => wanted.includes(k.toLowerCase()));
}

/** The most reviews at once, in total or of one reviewer. */
export const MAX_CONCURRENT = 6;

/** Enough to draw a row's robot icon; polled frequently, so kept small. */
/**
 * What a review is of: a pull request, by number; the changes between two
 * commits ("diff"); or a whole repository at one commit ("repo").
 */
export type ReviewKind = "pr" | "diff" | "repo";

/** Tokens used, added up over a run's turns. `inputTokens` includes the cached ones. */
export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

/** 950 → "950", 22936 → "22.9k", 1234567 → "1.2M". */
export function formatTokenCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 999_950) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** "22.9k tokens in (20.9k cached), 43 out". */
export function formatTokens(t: TokenUsage): string {
  const cached = t.cachedInputTokens ? ` (${formatTokenCount(t.cachedInputTokens)} cached)` : "";
  return `${formatTokenCount(t.inputTokens)} tokens in${cached}, ${formatTokenCount(t.outputTokens)} out`;
}

export interface AiReviewSummary {
  id: string;
  /** Reviews from before there were kinds are of pull requests. */
  kind: ReviewKind;
  /**
   * A diff's base commit, in full; null for the other kinds. For a diff and a
   * repository `number` is 0, and `headSha` is the commit reviewed.
   */
  baseSha: string | null;
  /** Started from New review, not from a list: shown on the page of those. */
  adhoc: boolean;
  /** Who reviewed: the reviewer's id, and its name as it was at the time. */
  reviewerId: string;
  reviewerName: string;
  owner: string;
  name: string;
  number: number;
  title: string;
  /** The commit that was reviewed. */
  headSha: string;
  status: AiReviewStatus;
  /** What it is doing right now, in words. */
  phase: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
  error: string | null;
  costUsd: number | null;
  /** Tokens the run used, for a CLI that reports them and no cost (Codex). Absent on older reviews. */
  tokens?: TokenUsage | null;
  turns: number | null;
  /** What Claude is doing to answer a question about the review; null when it isn't. */
  chatPhase: string | null;
  /** What the finished review would do with the pull request; null when it doesn't say. */
  verdict: AiVerdict | null;
}

export interface AiReviewActivity {
  at: string;
  text: string;
}

export type CloneSource = "configured" | "detected" | "managed";

/** A question or instruction sent to a review while it runs, for the review to address. */
export interface AiQuestion {
  text: string;
  at: string;
  /** Claude has it: it was in the prompt, or reached the session mid-run. */
  delivered: boolean;
}

/** A question about a finished review, or Claude's answer, in the session that wrote it. */
export interface AiChatMessage {
  role: "user" | "assistant";
  /** Markdown. For an answer that failed, why. */
  text: string;
  /** The part of the review a question is about. */
  quote?: string;
  /** The answer failed or was stopped: `text` says why. */
  error?: boolean;
  costUsd?: number | null;
  at: string;
}

export interface AiReviewJob extends AiReviewSummary {
  /** A pull request's base branch; for a diff, its base as you gave it (a branch, tag or commit). */
  baseRef: string;
  /** For a diff or a repository, the head or commit as you gave it. */
  headRef?: string;
  /** The reviewer's instructions as they were when this review started. */
  instructions: string;
  /** The CLI it ran in. Absent: Claude, as every review was before there was a choice. */
  provider?: AiProvider;
  /**
   * The reviewer's model then (see Reviewer.model); empty for the default.
   * Absent on reviews from before reviewers had one: they use Settings'.
   */
  modelChoice?: string;
  /** The reviewer's own limit then (see Reviewer.concurrency). Absent on reviews from before there was one. */
  concurrency?: number | null;
  /** The global instructions switched on then. Absent on reviews from before there were any. */
  globalInstructions?: { name: string; instructions: string }[];
  /** The finished review, as Markdown. */
  review: string | null;
  /** What Claude has been doing: "Read src/foo.ts", "Grep “bar”". */
  activity: AiReviewActivity[];
  clonePath: string | null;
  cloneSource: CloneSource | null;
  worktreePath: string | null;
  sessionId: string | null;
  model: string | null;
  /**
   * Ran in YOLO mode (see AiReviewConfig). Absent until it runs, and on
   * reviews from before the setting: those are continued in safe mode.
   */
  yolo?: boolean;
  /** The last of whatever the process wrote to stderr, for failures. */
  stderrTail: string | null;
  /** Follow-up questions and their answers, oldest first. */
  chat?: AiChatMessage[];
  /** Questions sent while it ran, for it to address in the review; oldest first. */
  questions?: AiQuestion[];
}

export interface CliStatus {
  available: boolean;
  version: string | null;
  path: string | null;
  error: string | null;
}

export interface LocalStatus {
  claude: CliStatus;
  codex: CliStatus;
  /** Where worktrees, clones and saved reviews live. */
  root: string;
  running: number;
  queued: number;
}

/** Checkouts no review has used for longer than this are removed automatically. */
export const CHECKOUT_MAX_AGE_DAYS = 7;

/** A pull request checked out for Claude to review, as found on disk. */
export interface Checkout {
  path: string;
  owner: string;
  name: string;
  kind: ReviewKind;
  /** The pull request's; 0 for a diff or a repository. */
  number: number;
  /** The start of the checked-out commit, as in the folder name. */
  sha: string;
  /** A diff's base, likewise; null otherwise. */
  baseSha: string | null;
  /** From the latest review that ran here; null when none is on record. */
  title: string | null;
  /** When a review last ran here — or, with none on record, when the folder last changed. */
  lastUsedAt: string;
  /** A review is running in it, so it can't be removed. */
  inUse: boolean;
  /** Saved reviews that ran in this checkout. */
  reviews: number;
  /** The clone it belongs to, when known. */
  clonePath: string | null;
  /** Null until measured: `du` over a large checkout takes a moment. */
  sizeBytes: number | null;
}

export interface CheckoutsResponse {
  checkouts: Checkout[];
  maxAgeDays: number;
}

export interface RemoveCheckoutsResult {
  removed: string[];
  failed: { path: string; error: string }[];
}

export const EFFORTS: AiReviewEffort[] = ["", "low", "medium", "high", "xhigh", "max"];

export const DEFAULT_INSTRUCTIONS = `Do a thorough review of this pull request. Start from .easy-review/pr.diff, then read the surrounding code wherever you need context to judge a change.

Focus on:
- Correctness: logic errors, edge cases, off-by-ones, null handling, races.
- Security: injection, missing auth or permission checks, secrets, unsafe input.
- Tests: whether the change is covered, and what is missing.
- Design: naming, duplication, and whether it fits the patterns this codebase already uses.

Structure the review as:
1. A short summary of what the change does, and your verdict: approve, approve with nits, or request changes.
2. Blocking issues — each with file:line, what is wrong, and a suggested fix.
3. Non-blocking suggestions.
4. Questions for the author.

Cite file paths with line numbers. Skip praise, and skip anything a linter would catch.`;

/**
 * The one set there is to begin with: the part of what every review was
 * always told that is a matter of taste, rather than something easy-review
 * depends on (see reviewSystemPrompt in src/local/claude.ts).
 */
export const GROUND_RULES: InstructionSet = {
  id: "ground-rules",
  name: "Ground rules",
  instructions:
    "Make your points distinct and concrete: one issue, at one place in the code, per point — never two problems folded into one, and never the same problem twice.",
  enabled: true,
};

export const DEFAULT_AI_CONFIG: AiReviewConfig = {
  instructions: DEFAULT_INSTRUCTIONS,
  model: "",
  codexModel: "",
  effort: "",
  timeoutMinutes: 20,
  maxConcurrent: 2,
  clones: "",
  yolo: false,
  t3Enabled: false,
  kbanEnabled: false,
  globalInstructions: [GROUND_RULES],
};

export function prKey(pr: { owner: string; name: string; number: number }): string {
  return `${pr.owner}/${pr.name}#${pr.number}`.toLowerCase();
}

/**
 * What a review is of, as one string: its pull request's key, or the repo
 * and the commits. Reviews with the same key are of the same thing.
 */
export function reviewKey(job: Pick<AiReviewSummary, "kind" | "owner" | "name" | "number" | "baseSha" | "headSha">): string {
  const repo = `${job.owner}/${job.name}`.toLowerCase();
  if (job.kind === "diff") return `${repo}@${job.baseSha}..${job.headSha}`;
  if (job.kind === "repo") return `${repo}@${job.headSha}`;
  return prKey(job);
}

/** What a review is of, in a few words: "#123", "a1b2c3d…e4f5a6b", "the repository at a1b2c3d". */
export function describeTarget(job: Pick<AiReviewSummary, "kind" | "number" | "baseSha" | "headSha">): string {
  if (job.kind === "diff") return `${(job.baseSha ?? "").slice(0, 7)}…${job.headSha.slice(0, 7)}`;
  if (job.kind === "repo") return `the repository at ${job.headSha.slice(0, 7)}`;
  return `#${job.number}`;
}

/** Where it is on GitHub. */
export function targetUrl(job: Pick<AiReviewSummary, "owner" | "name" | "kind" | "baseSha" | "headSha" | "number">): string {
  const repo = `https://github.com/${job.owner}/${job.name}`;
  if (job.kind === "diff") return `${repo}/compare/${job.baseSha}...${job.headSha}`;
  if (job.kind === "repo") return `${repo}/tree/${job.headSha}`;
  return `${repo}/pull/${job.number}`;
}

/** What your draft review is of: a pull request, or the diff or repository in `target`, whose `number` is 0. */
export type ReviewSubject = Pick<PullRequest, "owner" | "name" | "number"> & {
  target?: Pick<NonNullable<PullRequest["target"]>, "kind" | "baseSha">;
};

function subjectJob({ owner, name, number, target }: ReviewSubject, headSha: string) {
  return { owner, name, number, headSha, kind: target?.kind ?? "pr", baseSha: target?.baseSha ?? null } as const;
}

/** The reviewKey of the reviews of the same thing. */
export function subjectKey(subject: ReviewSubject, headSha: string): string {
  return reviewKey(subjectJob(subject, headSha));
}

export function subjectUrl(subject: ReviewSubject, headSha: string): string {
  return targetUrl(subjectJob(subject, headSha));
}

/** "owner/name #12", "owner/name a1b2c3d…e4f5a6b", "owner/name at a1b2c3d". */
export function subjectName(subject: ReviewSubject, headSha: string): string {
  const what = subject.target?.kind === "repo" ? `at ${headSha.slice(0, 7)}` : describeTarget(subjectJob(subject, headSha));
  return `${subject.owner}/${subject.name} ${what}`;
}

/**
 * What a pull request's reviews, the latest by each reviewer, would do with it
 * now: the finished ones of its current commit, the most severe of them. An
 * empty headSha is a pull request whose commit isn't known; every review counts.
 */
export function verdictFor(reviews: readonly AiReviewSummary[], headSha: string): AiVerdict | null {
  return overallVerdict(
    reviews.filter((j) => j.status === "done" && (headSha === "" || j.headSha === headSha)).map((j) => j.verdict),
  );
}

/**
 * Continue the review interactively. In safe mode, with the same fences and
 * tools, since the directory holds someone else's code; in YOLO mode, as
 * Claude normally runs (you are there to answer its permission prompts).
 */
export function resumeCommand(job: Pick<AiReviewJob, "worktreePath" | "sessionId" | "yolo" | "provider">): string | null {
  if (!job.worktreePath || !job.sessionId) return null;
  const quoted = `'${job.worktreePath.replace(/'/g, `'\\''`)}'`;
  if (job.provider === "codex") {
    // Interactive, so you can answer its approval prompts; safe mode keeps it in the read-only sandbox.
    const fences = job.yolo ? "" : " --sandbox read-only";
    return `cd ${quoted} && codex resume ${job.sessionId}${fences}`;
  }
  const fences = job.yolo ? "" : ` --setting-sources user --strict-mcp-config --tools ${SAFE_TOOLS.join(",")}`;
  return `cd ${quoted} && claude --resume ${job.sessionId}${fences}`;
}

/**
 * Whether Claude stopped because its sign-in expired or is missing — then
 * signing in again (`claude auth login`) is the fix, and the page offers it.
 */
export function needsClaudeSignIn(text: string | null | undefined): boolean {
  if (!text) return false;
  return /Failed to authenticate|claude auth login|Not logged in|Please run \/login|OAuth token has expired|authentication_error/i.test(
    text,
  );
}

/** Where `claude auth login`, run by the server for you, has got to. */
export type ClaudeLoginState =
  | { state: "idle" }
  /** Waiting for you to finish in the browser. `url` is the sign-in page, once Claude prints it. */
  | { state: "waiting"; url: string | null; browserOpened: boolean }
  | { state: "done"; at: string }
  | { state: "failed"; error: string };
