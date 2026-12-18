import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeProcess } from "./claude.ts";
import {
  type CodexState,
  applyCodexEvent,
  buildCodexArgs,
  codexConfigModel,
  describeItem,
  parseUsage,
  runCodex,
  unwrapCommand,
} from "./codex.ts";
import { EMPTY_STREAM } from "./claude.ts";

const CWD = "/wt";
/** A `turn.completed` event's usage, as codex-cli 0.178.0 gives it. */
const USAGE = {
  input_tokens: 22936,
  cached_input_tokens: 20890,
  cache_write_input_tokens: 0,
  output_tokens: 43,
  reasoning_output_tokens: 0,
};
const SAFE = { model: "", effort: "" as const, yolo: false, kind: "pr" as const };

test("safe mode: a read-only sandbox, none of your Codex config, nobody to approve anything", () => {
  const args = buildCodexArgs("Review it.", SAFE);
  expect(args.slice(0, 2)).toEqual(["exec", "--json"]);
  expect(args).toContain("--ignore-user-config");
  expect(args.join(" ")).toContain("--sandbox read-only");
  expect(args).toContain('approval_policy="never"');
  expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
  // The prompt comes last, after `--`, so nothing in it is read as a flag.
  expect(args.slice(-2)).toEqual(["--", "Review it."]);
  // The fixed framing goes in as developer instructions, as a TOML string.
  const dev = args.find((a) => a.startsWith("developer_instructions="));
  expect(JSON.parse(dev?.slice("developer_instructions=".length) ?? "")).toContain("read-only sandbox");
  expect(args).not.toContain("--model");
});

test("YOLO mode bypasses the sandbox, and the model and effort are passed on", () => {
  const args = buildCodexArgs("Review it.", { model: "gpt-6.2-sol", effort: "high", yolo: true, kind: "pr" });
  expect(args).toContain("--dangerously-bypass-approvals-and-sandbox");
  expect(args).not.toContain("--ignore-user-config");
  expect(args.join(" ")).toContain("--model gpt-6.2-sol");
  expect(args).toContain('model_reasoning_effort="high"');
});

test("resuming asks in the session, with the sandbox set by config since `exec resume` has no --sandbox", () => {
  const args = buildCodexArgs("Why?", SAFE, "thread-1", true);
  expect(args.slice(0, 3)).toEqual(["exec", "resume", "--json"]);
  expect(args).not.toContain("--sandbox");
  expect(args).toContain('sandbox_mode="read-only"');
  expect(args.slice(-3)).toEqual(["--", "thread-1", "Why?"]);
  const dev = args.find((a) => a.startsWith("developer_instructions=")) ?? "";
  expect(dev).toContain("follow-up questions");
});

test("commands are shown without the shell they ran in", () => {
  expect(unwrapCommand("/bin/zsh -lc 'rg foo src'")).toBe("rg foo src");
  expect(unwrapCommand(`bash -lc 'echo '\\''hi'\\'''`)).toBe("echo 'hi'");
  expect(unwrapCommand("git status")).toBe("git status");
  expect(describeItem({ type: "command_execution", command: "/bin/zsh -lc 'cat .easy-review/pr.diff'" }, CWD)).toBe(
    "Read the diff",
  );
  expect(describeItem({ type: "file_change", changes: [{ path: "/wt/src/a.ts" }] }, CWD)).toBe("Edited src/a.ts");
  expect(describeItem({ type: "web_search", query: "bun spawn" }, CWD)).toBe("Searched the web for “bun spawn”");
  expect(describeItem({ type: "reasoning", text: "…" }, CWD)).toBeNull();
});

const START: CodexState = { ...EMPTY_STREAM, message: null, error: null, turns: 0, tokens: null };
const fold = (events: unknown[]) => events.reduce<CodexState>((s, e) => applyCodexEvent(s, e, CWD), START);

test("a turn's last message is its answer, and its session is the thread", () => {
  const state = fold([
    { type: "thread.started", thread_id: "t1" },
    { type: "turn.started" },
    { type: "item.started", item: { type: "command_execution", command: "/bin/zsh -lc 'git log -3'" } },
    { type: "item.completed", item: { type: "command_execution", command: "/bin/zsh -lc 'git log -3'" } },
    { type: "item.completed", item: { type: "agent_message", text: "Looking…" } },
    { type: "item.completed", item: { type: "agent_message", text: "The review." } },
    { type: "turn.completed", usage: USAGE },
  ]);
  expect(state.sessionId).toBe("t1");
  expect(state.activity).toEqual(["Ran `git log -3`"]);
  expect(state.result).toMatchObject({
    ok: true,
    text: "The review.",
    costUsd: null,
    turns: 1,
    tokens: { inputTokens: 22936, cachedInputTokens: 20890, outputTokens: 43 },
  });
});

test("a turn's usage is read as codex-cli 0.178 reports it; none, or an empty one, is no usage", () => {
  expect(parseUsage(USAGE)).toEqual({ inputTokens: 22936, cachedInputTokens: 20890, outputTokens: 43 });
  expect(parseUsage({ input_tokens: 10, output_tokens: 2 })).toEqual({ inputTokens: 10, cachedInputTokens: 0, outputTokens: 2 });
  expect(parseUsage({})).toBeNull();
  expect(parseUsage(undefined)).toBeNull();
});

test("turns are counted, and tokens added up, across the run's turns", () => {
  const state = fold([
    { type: "thread.started", thread_id: "t1" },
    { type: "turn.started" },
    { type: "item.completed", item: { type: "agent_message", text: "The review." } },
    { type: "turn.completed", usage: USAGE },
    { type: "turn.started" },
    { type: "item.completed", item: { type: "agent_message", text: "The review, again." } },
    { type: "turn.completed", usage: { input_tokens: 1000, cached_input_tokens: 500, output_tokens: 7 } },
    { type: "turn.started" },
    { type: "item.completed", item: { type: "agent_message", text: "Once more." } },
    { type: "turn.completed", usage: {} },
  ]);
  expect(state.turns).toBe(3);
  expect(state.result).toMatchObject({
    ok: true,
    text: "Once more.",
    turns: 3,
    tokens: { inputTokens: 23936, cachedInputTokens: 21390, outputTokens: 50 },
    // Timed by runCodex, not by an event.
    durationMs: null,
  });
});

test("a failed turn is an error, with Codex's reason", () => {
  const state = fold([
    { type: "thread.started", thread_id: "t1" },
    { type: "turn.started" },
    { type: "error", message: "The model is not supported." },
    { type: "turn.failed", error: { message: "The model is not supported." } },
  ]);
  expect(state.result).toMatchObject({ ok: false, text: "The model is not supported.", turns: 1, tokens: null });
});

test("the model in Codex's config.toml, if one is set", async () => {
  const home = await mkdtemp(join(tmpdir(), "er-codex-home-"));
  try {
    expect(await codexConfigModel(home)).toBeNull();
    await Bun.write(join(home, "config.toml"), 'approval_policy = "never"\n');
    expect(await codexConfigModel(home)).toBeNull();
    await Bun.write(join(home, "config.toml"), 'model = "gpt-6.2-sol"\n\n[profiles.fast]\nmodel = "gpt-6-luna"\n');
    expect(await codexConfigModel(home)).toBe("gpt-6.2-sol");
    await Bun.write(join(home, "config.toml"), "model = [unclosed");
    expect(await codexConfigModel(home)).toBeNull();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

/* -------------------------------------------------------------------------- */
/* The process                                                                 */
/* -------------------------------------------------------------------------- */

let dir: string;
const savedPath = process.env.PATH;

/**
 * A stand-in for `codex exec --json`: a turn that takes a moment, then
 * answers with what it was asked — and, resumed, with the session id too.
 */
const FAKE_CODEX = `#!/usr/bin/env bun
const args = process.argv.slice(2);
const print = (event) => console.log(JSON.stringify(event));
const dash = args.indexOf("--");
const resumed = args[1] === "resume";
const thread = resumed ? args[dash + 1] : "thread-1";
const prompt = args.at(-1);
print({ type: "thread.started", thread_id: thread });
print({ type: "turn.started" });
print({ type: "item.started", item: { type: "command_execution", command: "/bin/zsh -lc 'cat a'" } });
await Bun.sleep(prompt.includes("SLOW") ? 5000 : 200);
if (prompt.includes("FAIL")) {
  print({ type: "turn.failed", error: { message: "It broke." } });
} else {
  print({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ resumed, thread, prompt }) } });
  print({
    type: "turn.completed",
    usage: { input_tokens: 1200, cached_input_tokens: 1000, cache_write_input_tokens: 0, output_tokens: 30, reasoning_output_tokens: 10 },
  });
}
`;

beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "er-codex-")));
  const bin = join(dir, "bin");
  await mkdir(bin);
  await Bun.write(join(bin, "codex"), FAKE_CODEX);
  await chmod(join(bin, "codex"), 0o755);
  process.env.PATH = `${bin}:${savedPath}`;
});

afterAll(async () => {
  process.env.PATH = savedPath;
  await rm(dir, { recursive: true, force: true });
});

function run(prompt: string, onSpawn: (proc: ClaudeProcess) => void = () => {}, timeoutMs = 10_000, settings = SAFE) {
  return runCodex({ cwd: dir, prompt, settings, timeoutMs, onState: () => {}, onSpawn });
}

test("a review is one turn, and its answer is the review", async () => {
  const result = await run("Review it.");
  expect(result.exitCode).toBe(0);
  expect(result.state.sessionId).toBe("thread-1");
  expect(result.state.delivered).toBe(1);
  expect(JSON.parse(result.state.result?.text ?? "{}")).toEqual({ resumed: false, thread: "thread-1", prompt: "Review it." });
  expect(result.state.result).toMatchObject({
    costUsd: null,
    turns: 1,
    tokens: { inputTokens: 1200, cachedInputTokens: 1000, outputTokens: 30 },
  });
  // The fake's turn takes 200ms.
  expect(result.state.result?.durationMs).toBeGreaterThanOrEqual(150);
  expect(result.state.model).toBeNull();
});

test("the model is the one asked for; on the default, YOLO's is your config's, and safe mode's goes unnamed", async () => {
  const savedHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(dir, "codex-home");
  await Bun.write(join(dir, "codex-home", "config.toml"), 'model = "gpt-6-luna"\n');
  try {
    expect((await run("Review it.", undefined, undefined, { ...SAFE, model: "gpt-6.2-sol" })).state.model).toBe("gpt-6.2-sol");
    expect((await run("Review it.", undefined, undefined, { ...SAFE, model: "gpt-6.2-sol", yolo: true })).state.model).toBe(
      "gpt-6.2-sol",
    );
    // Safe mode runs with --ignore-user-config, so the config's model isn't the one it used.
    expect((await run("Review it.")).state.model).toBeNull();
    expect((await run("Review it.", undefined, undefined, { ...SAFE, yolo: true })).state.model).toBe("gpt-6-luna");
  } finally {
    if (savedHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = savedHome;
  }
});

test("questions sent while it works are asked together in a turn of their own, in the same session", async () => {
  let proc: ClaudeProcess | undefined;
  const result = await run("Review it.", (p) => {
    proc = p;
    setTimeout(() => {
      p.send("Does this break embedding?");
      p.send("Will it slow down CI?");
    }, 50);
  });
  expect(result.state.delivered).toBe(3);
  expect(JSON.parse(result.state.result?.text ?? "{}")).toEqual({
    resumed: true,
    thread: "thread-1",
    prompt: "Does this break embedding?\n\nWill it slow down CI?",
  });
  // Two turns, the review's and the questions', and the tokens of both.
  expect(result.state.result).toMatchObject({
    turns: 2,
    tokens: { inputTokens: 2400, cachedInputTokens: 2000, outputTokens: 60 },
  });
  expect(proc?.send("Too late?")).toBe(false);
});

test("a failed turn ends the run, questions or not", async () => {
  const result = await run("FAIL", (p) => setTimeout(() => p.send("Anything?"), 50));
  expect(result.state.result).toMatchObject({ ok: false, text: "It broke." });
  expect(result.state.delivered).toBe(1);
});

test("stopping or timing out kills the turn under way", async () => {
  const stopped = await run("SLOW", (p) => setTimeout(() => p.kill(), 50));
  expect(stopped.state.result).toBeNull();
  const late = await run("SLOW", () => {}, 100);
  expect(late.timedOut).toBe(true);
});
