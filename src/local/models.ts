/**
 * The models each CLI offers, for the model menu on a reviewer: asked of the
 * CLIs themselves, so a new model shows up without a release of easy-review.
 *
 *   claude  the `initialize` control request of `--input-format stream-json`,
 *           whose reply lists the models its /model menu shows. No message is
 *           sent, so it costs nothing.
 *   codex   `codex debug models`, the catalog its model picker reads.
 *
 * Neither says what a model costs, so they're put in order — cheapest first —
 * by their family, whose order is stable while the versions come and go.
 */

import { tmpdir } from "node:os";
import { type AiProvider, type ModelOption, type ProviderModels, providerName } from "../shared/aiReview.ts";
import { detectCli } from "./claude.ts";
import { childEnv } from "./env.ts";

/** Each provider's model families, cheapest first. */
const FAMILIES: Record<AiProvider, readonly string[]> = {
  claude: ["haiku", "sonnet", "opus", "fable"],
  codex: ["nano", "luna", "mini", "sol", "terra", "astra", "pro"],
};

/** Where a model's family comes, cheapest first; one we don't know goes after the rest. */
export function costRank(provider: AiProvider, model: string): number {
  const families = FAMILIES[provider];
  const words = model.toLowerCase().split(/[^a-z]+/);
  // The last family named wins: "gpt-5-codex-mini" is a mini.
  let rank = -1;
  for (const word of words) {
    const i = families.indexOf(word);
    if (i >= 0) rank = i;
  }
  return rank >= 0 ? rank : families.length;
}

/** "claude-opus-5-5" → [5, 5]; "gpt-6.2-sol" → [6, 2]; an alias ("opus") → null, the latest. Dates aren't versions. */
function version(model: string): number[] | null {
  const parts = model.split(/[^0-9]+/).filter((p) => p && p.length < 8).map(Number);
  return parts.length ? parts : null;
}

/** Newest first: an alias, which follows the latest, before any version. */
function newerFirst(a: string, b: string): number {
  const va = version(a);
  const vb = version(b);
  if (!va || !vb) return (va ? 1 : 0) - (vb ? 1 : 0);
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const d = (vb[i] ?? 0) - (va[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** Cheapest family first; within one, newest first. */
export function byCost(provider: AiProvider, models: readonly ModelOption[]): ModelOption[] {
  return [...models].sort(
    (a, b) =>
      costRank(provider, a.value) - costRank(provider, b.value) ||
      newerFirst(a.value, b.value) ||
      a.label.localeCompare(b.label),
  );
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The `models` of claude's initialize reply. "default" is left out: a reviewer has a default of its own. */
export function parseClaudeModels(raw: unknown): ModelOption[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.flatMap((m): ModelOption[] => {
    const value = text(m?.value);
    if (!value || value === "default" || seen.has(value)) return [];
    seen.add(value);
    return [{ value, label: text(m.displayName) || value, description: text(m.description) }];
  });
}

/** `codex debug models`: those its own picker lists, not the hidden ones. */
export function parseCodexModels(raw: unknown): ModelOption[] {
  const models = (raw as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return [];
  const seen = new Set<string>();
  return models.flatMap((m): ModelOption[] => {
    const value = text(m?.slug);
    if (!value || seen.has(value) || (m.visibility && m.visibility !== "list")) return [];
    seen.add(value);
    return [{ value, label: text(m.display_name) || value, description: text(m.description) }];
  });
}

const LIST_TIMEOUT_MS = 30_000;

async function claudeModels(path: string): Promise<ModelOption[]> {
  const proc = Bun.spawn(
    [
      path,
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      // Fenced as a safe-mode review is: nothing here needs a project's settings or MCP servers.
      "--setting-sources",
      "user",
      "--strict-mcp-config",
    ],
    { cwd: tmpdir(), env: childEnv(), stdin: "pipe", stdout: "pipe", stderr: "ignore" },
  );
  const timer = setTimeout(() => proc.kill(), LIST_TIMEOUT_MS);
  try {
    proc.stdin.write(`${JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } })}\n`);
    proc.stdin.flush();
    const decoder = new TextDecoder();
    let buffered = "";
    for await (const chunk of proc.stdout) {
      buffered += decoder.decode(chunk, { stream: true });
      let newline = buffered.indexOf("\n");
      while (newline >= 0) {
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf("\n");
        let event: { type?: string; response?: { request_id?: string; subtype?: string; response?: { models?: unknown }; error?: string } };
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.type !== "control_response" || event.response?.request_id !== "models") continue;
        if (event.response.subtype === "error") throw new Error(event.response.error ?? "claude couldn't list its models.");
        return parseClaudeModels(event.response.response?.models);
      }
    }
    throw new Error("claude exited without listing its models.");
  } finally {
    clearTimeout(timer);
    proc.kill();
  }
}

async function codexModels(path: string): Promise<ModelOption[]> {
  const proc = Bun.spawn([path, "debug", "models"], { cwd: tmpdir(), env: childEnv(), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), LIST_TIMEOUT_MS);
  try {
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`codex debug models exited ${code}${err.trim() ? `: ${err.trim().split("\n").at(-1)}` : ""}`);
    return parseCodexModels(JSON.parse(out));
  } finally {
    clearTimeout(timer);
  }
}

/** One provider's models, cheapest first; an empty list, and why, when they can't be had. */
export async function listModels(provider: AiProvider): Promise<ProviderModels> {
  const base = { provider, label: providerName(provider) };
  const cli = await detectCli(provider);
  if (!cli.available || !cli.path) return { ...base, available: false, error: cli.error, models: [] };
  try {
    const models = provider === "codex" ? await codexModels(cli.path) : await claudeModels(cli.path);
    return { ...base, available: true, error: null, models: byCost(provider, models) };
  } catch (err) {
    // The CLI is there, so its reviewers can still run on its default model.
    return { ...base, available: true, error: err instanceof Error ? err.message : String(err), models: [] };
  }
}
