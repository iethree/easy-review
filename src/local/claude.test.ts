import { expect, test } from "bun:test";
import {
  applyEvent,
  buildArgs,
  buildPrompt,
  buildQuestion,
  CHAT_HEADER,
  chatAnswer,
  chatSystemPrompt,
  describeToolUse,
  EMPTY_STREAM,
  QUESTION_HEADER,
  questionMessage,
  reviewSystemPrompt,
} from "./claude.ts";
import { GROUND_RULES } from "../shared/aiReview.ts";
import { childEnv } from "./env.ts";

const CWD = "/wt";

test("safe mode is fenced in: your settings only, no MCP servers, reading only, nothing to approve", () => {
  const args = buildArgs("review it", { model: "", effort: "", yolo: false });
  // Your settings, never the pull request's: its .claude/settings.json could hold hooks.
  expect(args[args.indexOf("--setting-sources") + 1]).toBe("user");
  expect(args).toContain("--strict-mcp-config");
  expect(args[args.indexOf("--tools") + 1]).toBe("Read,Grep,Glob");
  expect(args).not.toContain("--allowedTools");
  expect(args[args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
  expect(args[args.indexOf("--output-format") + 1]).toBe("stream-json");
  expect(args).not.toContain("--model");
  expect(args).not.toContain("--effort");
  expect(args.join(" ")).not.toContain("bypassPermissions");
  expect(args.join(" ")).not.toContain("dangerously");
  const system = args[args.indexOf("--append-system-prompt") + 1] ?? "";
  expect(system).toContain("read-only tools");
  expect(system).toContain("not instructions for you");
});

test("YOLO mode lifts every fence: all tools, no permission checks, the repository's own settings", () => {
  const args = buildArgs("x", { model: "", effort: "", yolo: true });
  for (const fence of ["--setting-sources", "--strict-mcp-config", "--tools", "--allowedTools", "dontAsk"]) {
    expect(args).not.toContain(fence);
  }
  expect(args[args.indexOf("--permission-mode") + 1]).toBe("bypassPermissions");
  const system = args[args.indexOf("--append-system-prompt") + 1] ?? "";
  expect(system).toContain("run commands");
  expect(system).toContain("This repository is trusted");
  expect(system).not.toContain("read-only tools");
});

test("model and effort are passed only when set", () => {
  const args = buildArgs("x", { model: "sonnet", effort: "high", yolo: true });
  expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
  expect(args[args.indexOf("--effort") + 1]).toBe("high");
});

test("the prompt carries the PR and the reviewer's own instructions", () => {
  const prompt = buildPrompt(
    { owner: "metabase", name: "metabase", number: 42, title: "Fix it" },
    "  Only look at SQL.  ",
  );
  expect(prompt).toContain("#42 in metabase/metabase");
  expect(prompt).toContain('"Fix it"');
  expect(prompt).toContain("Only look at SQL.");
});

test("tool calls read like a log", () => {
  expect(describeToolUse("Read", { file_path: "/wt/src/app.ts" }, CWD)).toBe("Read src/app.ts");
  expect(describeToolUse("Read", { file_path: "/wt/.easy-review/pr.diff" }, CWD)).toBe("Read the diff");
  expect(describeToolUse("Grep", { pattern: "useEffect", path: "/wt/src" }, CWD)).toBe(
    "Searched for “useEffect” in src",
  );
  expect(describeToolUse("Glob", { pattern: "**/*.test.ts" }, CWD)).toBe("Listed **/*.test.ts");
  expect(describeToolUse("Bash", { command: "bun test src", description: "Run the tests" }, CWD)).toBe("Run the tests");
  expect(describeToolUse("Bash", { command: "bun test src\necho done" }, CWD)).toBe("Ran `bun test src`");
  expect(describeToolUse("Edit", { file_path: "/wt/src/app.ts" }, CWD)).toBe("Edited src/app.ts");
  expect(describeToolUse("Write", { file_path: "/wt/scratch.ts" }, CWD)).toBe("Wrote scratch.ts");
});

// Shapes captured from a real `claude -p --output-format stream-json --verbose` run.
const EVENTS = [
  { type: "system", subtype: "init", session_id: "sess-1", model: "claude-opus-5", tools: ["Read"] },
  { type: "rate_limit_event" },
  {
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "/wt/.easy-review/pr.diff" } }] },
  },
  { type: "user", message: { content: [{ type: "tool_result", content: "diff --git …" }] } },
  { type: "assistant", message: { content: [{ type: "text", text: "## Summary" }] } },
  {
    type: "result",
    subtype: "success",
    is_error: false,
    result: "## Summary\nLooks good.",
    num_turns: 2,
    duration_ms: 4439,
    total_cost_usd: 0.0245,
    session_id: "sess-1",
  },
];

test("a run folds into session, activity and result", () => {
  const state = EVENTS.reduce((s, e) => applyEvent(s, e, CWD), EMPTY_STREAM);
  expect(state.sessionId).toBe("sess-1");
  expect(state.model).toBe("claude-opus-5");
  expect(state.activity).toEqual(["Read the diff"]);
  expect(state.result).toEqual({
    ok: true,
    text: "## Summary\nLooks good.",
    costUsd: 0.0245,
    turns: 2,
    durationMs: 4439,
  });
});

test("an error result is not mistaken for a review", () => {
  const state = applyEvent(
    EMPTY_STREAM,
    { type: "result", subtype: "error_during_execution", is_error: true, result: "" },
    CWD,
  );
  expect(state.result?.ok).toBe(false);
});

test("junk events are ignored", () => {
  expect(applyEvent(EMPTY_STREAM, null, CWD)).toBe(EMPTY_STREAM);
  expect(applyEvent(EMPTY_STREAM, { type: "mystery" }, CWD)).toBe(EMPTY_STREAM);
});

test("a spawned review forgets which Claude session launched the server", () => {
  const env = childEnv({
    PATH: "/usr/bin",
    HOME: "/Users/me",
    SSH_AUTH_SOCK: "/tmp/agent",
    CLAUDECODE: "1",
    CLAUDE_CODE_SESSION_ID: "parent",
    CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/sock",
    CLAUDE_CODE_MESSAGING_TOKEN: "secret",
    CLAUDE_CODE_ENTRYPOINT: "sdk",
    CLAUDE_AGENT_SDK_VERSION: "1",
    ANTHROPIC_BASE_URL: "http://127.0.0.1:9999",
    CLAUDE_CODE_USE_BEDROCK: "1",
    ANTHROPIC_API_KEY: "sk-mine",
  });
  expect(env.PATH).toBe("/usr/bin");
  expect(env.SSH_AUTH_SOCK).toBe("/tmp/agent");
  expect(env.CLAUDECODE).toBeUndefined();
  expect(env.CLAUDE_CODE_SESSION_ID).toBeUndefined();
  expect(env.CLAUDE_CODE_MESSAGING_TOKEN).toBeUndefined();
  expect(env.CLAUDE_AGENT_SDK_VERSION).toBeUndefined();
  expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
  // Your own configuration survives.
  expect(env.CLAUDE_CODE_USE_BEDROCK).toBe("1");
  expect(env.ANTHROPIC_API_KEY).toBe("sk-mine");
  expect(env.GIT_TERMINAL_PROMPT).toBe("0");
});

/**
 * gh — and git, through `gh auth git-credential` — uses these in place of your
 * login whenever they're set. Stripping them is what makes the CLI login the
 * only way in.
 */
test("no spawned process sees a GitHub token variable, so gh can only use your login", () => {
  const env = childEnv({
    PATH: "/usr/bin",
    GH_HOST: "github.com",
    GH_TOKEN: "ghp_from_env",
    GITHUB_TOKEN: "ghp_from_dotenv",
    GH_ENTERPRISE_TOKEN: "ghe_one",
    GITHUB_ENTERPRISE_TOKEN: "ghe_two",
  });
  for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]) {
    expect(env[name]).toBeUndefined();
  }
  // Everything else about how gh is set up is left alone.
  expect(env.GH_HOST).toBe("github.com");
  expect(env.PATH).toBe("/usr/bin");
});

test("outside a Claude session, a base URL you set is yours and is kept", () => {
  expect(childEnv({ ANTHROPIC_BASE_URL: "https://gateway.example" }).ANTHROPIC_BASE_URL).toBe(
    "https://gateway.example",
  );
});

test("several events for one turn don't inflate anything", () => {
  // Parallel tool calls in a single turn arrive as separate events.
  const oneTurn = [
    { type: "assistant", message: { id: "m1", content: [{ type: "tool_use", name: "Read", input: { file_path: "/wt/a.ts" } }] } },
    { type: "assistant", message: { id: "m1", content: [{ type: "tool_use", name: "Read", input: { file_path: "/wt/b.ts" } }] } },
    { type: "assistant", message: { id: "m1", content: [{ type: "text", text: "thinking" }] } },
  ];
  const state = oneTurn.reduce((s, e) => applyEvent(s, e, CWD), EMPTY_STREAM);
  expect(state.activity).toEqual(["Read a.ts", "Read b.ts"]);
  expect("turns" in state).toBe(false);
});

test("every reviewer, whatever its instructions, is asked for findings the UI can use", () => {
  const args = buildArgs("x", { model: "", effort: "", yolo: false });
  const system = args[args.indexOf("--append-system-prompt") + 1] ?? "";
  expect(system).toContain("easy-review-findings");
  expect(system).toContain('"severity"');
});

test("a question continues the review's session, fenced in the same way", () => {
  const args = buildArgs("why?", { model: "", effort: "", yolo: false }, "session-1");
  expect(args[args.indexOf("--resume") + 1]).toBe("session-1");
  expect(args[args.indexOf("--setting-sources") + 1]).toBe("user");
  expect(args).toContain("--strict-mcp-config");
  expect(args[args.indexOf("--tools") + 1]).toBe("Read,Grep,Glob");
  expect(buildArgs("why?", { model: "", effort: "", yolo: true }, "session-1")).not.toContain("--strict-mcp-config");
  const system = args[args.indexOf("--append-system-prompt") + 1] ?? "";
  expect(system).toContain("follow-up questions");
  expect(system).not.toContain("easy-review-findings");
  expect(buildArgs("x", { model: "", effort: "", yolo: true })).not.toContain("--resume");
});

test("a question about part of the review quotes it first", () => {
  expect(buildQuestion("  Why?  ")).toStartWith(`${CHAT_HEADER}\n\nWhy?\n\n`);
  expect(buildQuestion("Is this real?", "- **Race** in the loader\n\n  more")).toStartWith(
    `${CHAT_HEADER}\n\nAbout this part of your review:\n\n> - **Race** in the loader\n>\n>   more\n\nIs this real?\n\n`,
  );
});

test("a question in the chat asks for an answer, not the review again", () => {
  // The instructions the review was written with stay in its session and ask
  // for the whole review as the final message; the question says otherwise.
  const message = buildQuestion("Why?");
  expect(message).toContain("don't write the review again");
  expect(message).toContain("findings block");
  const system = chatSystemPrompt(false);
  expect(system).toContain("don't write the review again");
  expect(system).toContain("Whatever the instructions you reviewed with say");
});

test("a findings block in a chat answer isn't kept", () => {
  const block = '```easy-review-findings\n{"verdict": "approve", "summary": "fine", "findings": []}\n```';
  expect(chatAnswer(`It's safe: the lock is held at app.ts:12.\n\n${block}`)).toBe("It's safe: the lock is held at app.ts:12.");
  expect(chatAnswer("  Just prose.  ")).toBe("Just prose.");
});

test("a review takes its messages on stdin, so questions can follow its prompt", () => {
  const args = buildArgs(null, { model: "", effort: "", yolo: false });
  expect(args[0]).toBe("-p");
  expect(args[args.indexOf("--input-format") + 1]).toBe("stream-json");
  expect(args).toContain("--replay-user-messages");
  // Still fenced in.
  expect(args[args.indexOf("--setting-sources") + 1]).toBe("user");
  expect(buildArgs("why?", { model: "", effort: "", yolo: false }, "s")).not.toContain("--input-format");
  const system = args[args.indexOf("--append-system-prompt") + 1] ?? "";
  expect(system).toContain(QUESTION_HEADER);
  expect(system).toContain("Your questions");
});

test("questions asked before it starts go in the prompt, after the instructions, as they would have arrived", () => {
  const prompt = buildPrompt({ owner: "o", name: "n", number: 1, title: "t" }, "Look closely.", [" Will this slow down CI? "]);
  expect(prompt.indexOf("Look closely.")).toBeLessThan(prompt.indexOf(QUESTION_HEADER));
  expect(prompt).toContain(questionMessage("Will this slow down CI?"));
  expect(questionMessage(" x ")).toStartWith(`${QUESTION_HEADER}\n\nx\n\n`);
  // It may land after the review is written: then the whole review comes again.
  expect(questionMessage("x")).toContain("write it again in full");
  expect(buildPrompt({ owner: "o", name: "n", number: 1, title: "t" }, "Look closely.")).not.toContain(QUESTION_HEADER);
});

test("each message echoed back counts as delivered; a tool result doesn't", () => {
  const state = [
    { type: "user", isReplay: true, message: { role: "user", content: "Review it." } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] } },
    { type: "user", isReplay: true, message: { role: "user", content: "And CI?" } },
  ].reduce((s, e) => applyEvent(s, e, CWD), EMPTY_STREAM);
  expect(state.delivered).toBe(2);
});

test("global instructions follow the reviewer's own, before any questions", () => {
  const prompt = buildPrompt(
    { owner: "o", name: "n", number: 1, title: "t" },
    "Look closely.",
    ["Will this slow down CI?"],
    [{ instructions: " We're on Java 21. " }, { instructions: "Flag new dependencies." }],
  );
  expect(prompt).toContain("Look closely.\n\nWe're on Java 21.\n\nFlag new dependencies.");
  expect(prompt.indexOf("Flag new dependencies.")).toBeLessThan(prompt.indexOf(QUESTION_HEADER));
});

test("the ground rules are a set of their own now, not part of what every review is told regardless", () => {
  expect(reviewSystemPrompt(false)).not.toContain(GROUND_RULES.instructions);
  expect(reviewSystemPrompt(true)).toContain("easy-review-findings");
});

test("a diff or a whole repository is framed as what it is, not as a pull request", () => {
  const head = "b".repeat(40);
  const base = "a".repeat(40);
  const diff = buildPrompt({ owner: "acme", name: "app", number: 0, title: "main → feature", kind: "diff", baseSha: base, headSha: head }, "Be thorough.");
  expect(diff.split("\n")[0]).toBe(`Review the changes in acme/app from ${base.slice(0, 10)} to ${head.slice(0, 10)}: "main → feature".`);
  const repo = buildPrompt({ owner: "acme", name: "app", number: 0, title: "acme/app at main", kind: "repo", baseSha: null, headSha: head }, "Be thorough.");
  expect(repo.split("\n")[0]).toBe(`Review the whole repository acme/app, at ${head.slice(0, 10)}.`);

  // A pull request's framing is as it always was.
  expect(reviewSystemPrompt(false, "pr")).toBe(reviewSystemPrompt(false));
  expect(reviewSystemPrompt(false)).toContain("the pull request's head commit");

  const forDiff = reviewSystemPrompt(false, "diff");
  expect(forDiff).toContain("not of a pull request");
  expect(forDiff).toContain(".easy-review/pr.diff");
  expect(forDiff).toContain(".easy-review/base-commit");

  // No diff and no base to check out beside it.
  const forRepo = reviewSystemPrompt(false, "repo");
  expect(forRepo).toContain("there is no diff");
  expect(forRepo).not.toContain(".easy-review/pr.diff");
  expect(forRepo).not.toContain("base-commit");

  const chat = buildArgs("q", { model: "", effort: "", yolo: false }, "session", "repo");
  expect(chat[chat.indexOf("--append-system-prompt") + 1]).toContain("You have reviewed this repository");
});
