/**
 * Running Codex (`codex exec`) headlessly against a review's worktree: the
 * same job as claude.ts does for Claude Code, for reviewers set to Codex.
 *
 * Safe mode, the default:
 *   --sandbox read-only    shell commands can read, but not write or reach
 *                          the network
 *   --ignore-user-config   none of your ~/.codex/config.toml: no MCP servers,
 *                          plugins or notify hooks (sign-in still works)
 *   approval_policy=never  nobody is there to approve anything; it's refused
 * The repository's own .codex settings and hooks are only taken from a
 * project you've trusted, and a review's worktree isn't one.
 *
 * YOLO mode: --dangerously-bypass-approvals-and-sandbox, with your config —
 * every tool, no sandbox, as you.
 *
 * Codex takes no messages while a turn runs. A question sent meanwhile waits,
 * and is asked in a turn of its own, in the same session, once the turn ends
 * (the review is told to write itself again with the answer in it).
 */

import { homedir } from "node:os";
import { join, relative } from "node:path";
import type { AiReviewEffort, ReviewKind, TokenUsage } from "../shared/aiReview.ts";
import { type ClaudeProcess, type ClaudeRun, EMPTY_STREAM, type StreamState, chatSystemPrompt, reviewSystemPrompt } from "./claude.ts";
import { childEnv } from "./env.ts";

export interface CodexSettings {
  /** Empty: the CLI's default. */
  model: string;
  effort: AiReviewEffort;
  yolo: boolean;
  kind: ReviewKind;
}

/** A TOML string, for `-c key=value`: JSON's escapes are TOML's. */
const toml = (text: string) => JSON.stringify(text);

/**
 * `exec` for a review, or — with `resume`, a session id — `exec resume` to
 * ask in the session that wrote it. `chat` for a question in the chat beside
 * a finished review, rather than one sent while it runs.
 */
export function buildCodexArgs(prompt: string, s: CodexSettings, resume?: string, chat = false): string[] {
  const system = chat ? chatSystemPrompt(s.yolo, s.kind, "codex") : reviewSystemPrompt(s.yolo, s.kind, "codex");
  const fences = s.yolo
    ? ["--dangerously-bypass-approvals-and-sandbox"]
    : [
        "--ignore-user-config",
        // `exec resume` has no --sandbox; the setting does the same.
        ...(resume ? ["-c", `sandbox_mode=${toml("read-only")}`] : ["--sandbox", "read-only"]),
        "-c",
        `approval_policy=${toml("never")}`,
      ];
  return [
    "exec",
    ...(resume ? ["resume"] : []),
    "--json",
    ...fences,
    "-c",
    `developer_instructions=${toml(system)}`,
    ...(s.model ? ["--model", s.model] : []),
    ...(s.effort ? ["-c", `model_reasoning_effort=${toml(s.effort)}`] : []),
    "--",
    ...(resume ? [resume] : []),
    prompt,
  ];
}

/** Codex's state: Claude's, plus the turn in progress and what the run has used so far. */
export interface CodexState extends StreamState {
  /** The turn's latest message, its answer when the turn ends. */
  message: string | null;
  error: string | null;
  /** Turns started in this run: the review's, and one for each batch of questions sent while it ran. */
  turns: number;
  /** Tokens, added up over the run's turns; null until a turn reports any. */
  tokens: TokenUsage | null;
}

/** A turn's `usage`: `{ input_tokens, cached_input_tokens, output_tokens, … }`. Null when it has no counts. */
export function parseUsage(raw: unknown): TokenUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  const fields = [u.input_tokens, u.cached_input_tokens, u.output_tokens];
  if (!fields.some((v) => typeof v === "number")) return null;
  const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  return { inputTokens: count(u.input_tokens), cachedInputTokens: count(u.cached_input_tokens), outputTokens: count(u.output_tokens) };
}

function addUsage(total: TokenUsage | null, turn: TokenUsage | null): TokenUsage | null {
  if (!turn) return total;
  if (!total) return turn;
  return {
    inputTokens: total.inputTokens + turn.inputTokens,
    cachedInputTokens: total.cachedInputTokens + turn.cachedInputTokens,
    outputTokens: total.outputTokens + turn.outputTokens,
  };
}

/**
 * The `model` in Codex's config.toml ($CODEX_HOME, else ~/.codex), the model
 * a run on the CLI's default uses when it reads that config; null when none
 * is set or the file can't be read. `codex exec --json` doesn't name its model.
 */
export async function codexConfigModel(home = process.env.CODEX_HOME || join(homedir(), ".codex")): Promise<string | null> {
  try {
    const config = Bun.TOML.parse(await Bun.file(join(home, "config.toml")).text()) as { model?: unknown };
    return typeof config.model === "string" && config.model.trim() ? config.model.trim() : null;
  } catch {
    return null;
  }
}

function shortPath(path: unknown, cwd: string): string {
  if (typeof path !== "string" || !path) return "";
  const rel = relative(cwd, path);
  return rel && !rel.startsWith("..") ? rel : path;
}

/** `/bin/zsh -lc 'git log -3'` → `git log -3`: the command, without the shell it ran in. */
export function unwrapCommand(command: string): string {
  const m = /^\S*\b(?:ba|z)?sh\s+-l?c\s+'([\s\S]*)'$/.exec(command.trim());
  return m ? (m[1] ?? "").replace(/'\\''/g, "'") : command.trim();
}

/** "Ran `rg foo src`", "Edited src/a.ts", "Searched the web for “x”". Null for what isn't worth a line. */
export function describeItem(item: Record<string, unknown>, cwd: string): string | null {
  switch (item.type) {
    case "command_execution": {
      const command = unwrapCommand(String(item.command ?? ""));
      if (/\.easy-review\/pr\.diff\b/.test(command) && /^(cat|sed|head|less|nl)\b/.test(command)) return "Read the diff";
      return `Ran \`${(command.split("\n")[0] ?? "").slice(0, 80)}\``;
    }
    case "file_change": {
      const changes = Array.isArray(item.changes) ? (item.changes as { path?: unknown }[]) : [];
      const files = changes.map((c) => shortPath(c.path, cwd)).filter(Boolean);
      return files.length ? `Edited ${files.join(", ")}` : "Edited files";
    }
    case "web_search":
      return `Searched the web for “${String(item.query ?? "")}”`;
    case "mcp_tool_call":
      return `Used ${String(item.server ?? "")} · ${String(item.tool ?? "")}`;
    default:
      return null;
  }
}

const MAX_ACTIVITY = 200;

/** Folds one `codex exec --json` event into the running state. Pure, so it's testable. */
export function applyCodexEvent(state: CodexState, event: unknown, cwd: string): CodexState {
  if (!event || typeof event !== "object") return state;
  const e = event as Record<string, unknown>;
  const item = (e.item && typeof e.item === "object" ? e.item : {}) as Record<string, unknown>;

  switch (e.type) {
    case "thread.started":
      return { ...state, sessionId: typeof e.thread_id === "string" ? e.thread_id : state.sessionId };
    case "turn.started":
      return { ...state, result: null, message: null, error: null, turns: state.turns + 1 };
    case "item.started":
    case "item.completed": {
      if (e.type === "item.completed" && item.type === "agent_message" && typeof item.text === "string") {
        return { ...state, message: item.text };
      }
      // Commands and searches when they start, so you see what it's waiting on; edits once made.
      const when = item.type === "file_change" ? "item.completed" : "item.started";
      if (e.type !== when) return state;
      const line = describeItem(item, cwd);
      return line ? { ...state, activity: [...state.activity, line].slice(-MAX_ACTIVITY) } : state;
    }
    case "error":
      return { ...state, error: typeof e.message === "string" ? e.message : state.error };
    // No dollar cost: Codex doesn't give one, and a price table would only be a guess. The run's
    // duration is timed by runCodex, across its turns.
    case "turn.completed": {
      const tokens = addUsage(state.tokens, parseUsage(e.usage));
      return {
        ...state,
        tokens,
        result: { ok: state.message !== null, text: state.message ?? "", costUsd: null, tokens, turns: state.turns, durationMs: null },
      };
    }
    case "turn.failed": {
      const error = (e.error as { message?: unknown } | undefined)?.message;
      const tokens = addUsage(state.tokens, parseUsage(e.usage));
      return {
        ...state,
        tokens,
        result: {
          ok: false,
          text: typeof error === "string" ? error : (state.error ?? ""),
          costUsd: null,
          tokens,
          turns: state.turns,
          durationMs: null,
        },
      };
    }
    default:
      return state;
  }
}

/**
 * Runs `prompt` in a new session, or in `session` when given. Messages sent
 * while a turn runs are asked together in the next turn; the run ends with a
 * turn that leaves none waiting, or one that fails. `state.delivered` counts
 * the prompt and every message asked so far, as Claude's does.
 */
export async function runCodex(opts: {
  cwd: string;
  prompt: string;
  session?: string | null;
  settings: CodexSettings;
  /** A question in the chat beside a finished review. */
  chat?: boolean;
  timeoutMs: number;
  onState: (state: StreamState) => void;
  onSpawn: (proc: ClaudeProcess) => void;
}): Promise<ClaudeRun> {
  const env = childEnv();
  const bin = Bun.which("codex", { PATH: env.PATH ?? "" }) ?? "codex";

  let waiting: string[] = [];
  let open = true;
  let stopped = false;
  let current: { kill: () => void } | null = null;
  const stop = () => {
    stopped = true;
    current?.kill();
  };
  opts.onSpawn({
    kill: stop,
    send: (text) => {
      if (!open) return false;
      waiting.push(text);
      return true;
    },
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, opts.timeoutMs);

  const started = Date.now();
  let state: CodexState = {
    ...EMPTY_STREAM,
    sessionId: opts.session ?? null,
    // Codex's events don't name the model, so it's the one asked for; on the default, YOLO's reads
    // your config's. Safe mode's doesn't (--ignore-user-config), so its default goes unnamed.
    model: opts.settings.model || (opts.settings.yolo ? await codexConfigModel(env.CODEX_HOME || undefined) : null),
    delivered: 1,
    message: null,
    error: null,
    turns: 0,
    tokens: null,
  };
  let prompt = opts.prompt;
  let stderr = "";
  let exitCode = 0;

  try {
    for (;;) {
      const proc = Bun.spawn([bin, ...buildCodexArgs(prompt, opts.settings, state.sessionId ?? undefined, opts.chat)], {
        cwd: opts.cwd,
        env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      current = proc;
      if (stopped) proc.kill();
      const stderrPromise = new Response(proc.stderr).text();

      // Line-buffered: an event can arrive split across chunks.
      const decoder = new TextDecoder();
      let buffered = "";
      for await (const chunk of proc.stdout) {
        buffered += decoder.decode(chunk, { stream: true });
        let newline = buffered.indexOf("\n");
        while (newline >= 0) {
          const line = buffered.slice(0, newline).trim();
          buffered = buffered.slice(newline + 1);
          if (line) {
            try {
              state = applyCodexEvent(state, JSON.parse(line), opts.cwd);
              opts.onState(state);
            } catch {
              // A non-JSON line isn't worth failing the review over.
            }
          }
          newline = buffered.indexOf("\n");
        }
      }
      exitCode = await proc.exited;
      // Not a problem worth showing with a failure: stdin is closed from the start.
      stderr += (await stderrPromise).replace(/^Reading additional input from stdin.*\n?/gm, "");

      if (stopped || !state.result?.ok || waiting.length === 0 || !state.sessionId) break;
      // Questions that came while it worked: a turn of their own, in the same session.
      prompt = waiting.join("\n\n");
      state = { ...state, delivered: state.delivered + waiting.length };
      waiting = [];
      opts.onState(state);
    }
  } finally {
    open = false;
    clearTimeout(timer);
  }
  if (state.result) state = { ...state, result: { ...state.result, durationMs: Date.now() - started } };
  return { exitCode, timedOut, stderr, state };
}
