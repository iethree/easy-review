/**
 * The models each CLI offers, for the model menu on a reviewer: asked of the
 * CLIs themselves, so a new model shows up without a release of easy-review.
 *
 *   claude  the `initialize` control request of `--input-format stream-json`,
 *           whose reply lists the models its /model menu shows. No message is
 *           sent, so it costs nothing.
 *   codex   `codex debug models`, the catalog its model picker reads.
 *
 * Both lists carry older generations too. The menu shows only the newest of
 * each family — the CLI's own names, with the version numbers taken out — in
 * the order the CLI gives. Nothing here names a model or a family.
 */

import { tmpdir } from "node:os";
import { type AiProvider, type ModelOption, type ModelsResponse, type ProviderModels, PROVIDERS, providerName, takesModel } from "../shared/aiReview.ts";
import { detectCli } from "./claude.ts";
import { childEnv } from "./env.ts";

/** A model as a CLI's list gives it, before it's cut to the latest. */
export interface CatalogModel extends ModelOption {
  /** The model it runs: an alias's ("opus" → "claude-opus-5-5"), or its own value. */
  resolved: string;
  /** Whether the CLI's own menu shows it; a hidden one still runs. */
  shown: boolean;
}

/** What a CLI's list comes to: the latest models for the menu, and every name it takes. */
export interface Catalog {
  models: ModelOption[];
  known: string[];
}

/** "claude-opus-5-5" → [5, 5]; "gpt-6.2-sol" → [6, 2]; none → null. Dates aren't versions. */
function version(model: string): number[] | null {
  const parts = model.split(/[^0-9]+/).filter((p) => p && p.length < 8).map(Number);
  return parts.length ? parts : null;
}

function compareVersions(a: number[] | null, b: number[] | null): number {
  if (!a || !b) return (a ? 1 : 0) - (b ? 1 : 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** A model's family: its name with the version taken out. "claude-opus-5-5" and "claude-opus-4-6-20250101" → "claude-opus-#"; "gpt-6.2-sol" → "gpt-#-sol". */
export function family(model: string): string {
  return model.toLowerCase().replace(/\d+(?:[.-]\d+)*/g, "#");
}

/**
 * The newest of each family among the models a CLI's menu shows, in the
 * CLI's order. An alias and the id it stands for are one model: the first
 * listed is kept.
 */
export function latestGeneration(models: readonly CatalogModel[]): ModelOption[] {
  const shown = models.filter((m) => m.shown);
  const newest = new Map<string, number[] | null>();
  for (const m of shown) {
    const f = family(m.resolved);
    const v = version(m.resolved);
    if (!newest.has(f) || compareVersions(v, newest.get(f) ?? null) > 0) newest.set(f, v);
  }
  const seen = new Set<string>();
  return shown.flatMap((m): ModelOption[] => {
    const resolved = m.resolved.toLowerCase();
    if (seen.has(resolved) || compareVersions(version(m.resolved), newest.get(family(m.resolved)) ?? null) < 0) return [];
    seen.add(resolved);
    return [{ value: m.value, label: m.label, description: m.description }];
  });
}

function catalog(models: readonly CatalogModel[]): Catalog {
  const known = new Set<string>();
  for (const m of models) {
    known.add(m.value);
    known.add(m.resolved);
  }
  return { models: latestGeneration(models), known: [...known] };
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * The `models` of claude's initialize reply. "default" isn't offered — a
 * reviewer has a default of its own — but it's a name claude takes.
 */
export function parseClaudeModels(raw: unknown): Catalog {
  if (!Array.isArray(raw)) return { models: [], known: [] };
  const seen = new Set<string>();
  return catalog(
    raw.flatMap((m): CatalogModel[] => {
      const value = text(m?.value);
      if (!value || seen.has(value)) return [];
      seen.add(value);
      return [
        {
          value,
          label: text(m.displayName) || value,
          description: text(m.description),
          resolved: text(m.resolvedModel) || value,
          shown: value !== "default",
        },
      ];
    }),
  );
}

/** `codex debug models`, in its picker's order: those it lists are offered, the hidden ones only known. */
export function parseCodexModels(raw: unknown): Catalog {
  const models = (raw as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return { models: [], known: [] };
  const priority = (m: { priority?: unknown }) => (typeof m?.priority === "number" ? m.priority : Number.POSITIVE_INFINITY);
  const seen = new Set<string>();
  return catalog(
    [...models]
      .sort((a, b) => priority(a) - priority(b))
      .flatMap((m): CatalogModel[] => {
        const value = text(m?.slug);
        if (!value || seen.has(value)) return [];
        seen.add(value);
        return [
          {
            value,
            label: text(m.display_name) || value,
            description: text(m.description),
            resolved: value,
            shown: !m.visibility || m.visibility === "list",
          },
        ];
      }),
  );
}

/**
 * The model a review runs with. `wanted` — the reviewer's — if the CLI still
 * takes it; else `fallback` — Settings' default for the provider — if it
 * takes that; else "", the CLI's own default. Without a list to check
 * against, `wanted` or `fallback` as given: the CLI may still take it.
 */
export function runnableModel(wanted: string, fallback: string, known: readonly string[] | null): string {
  if (!known?.length) return wanted || fallback;
  if (wanted && takesModel(known, wanted)) return wanted;
  if (fallback && takesModel(known, fallback)) return fallback;
  return "";
}

const LIST_TIMEOUT_MS = 30_000;

async function claudeModels(path: string): Promise<Catalog> {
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

async function codexModels(path: string): Promise<Catalog> {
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

/** One provider's latest models, and every name it takes; none, and why, when they can't be had. */
export async function listModels(provider: AiProvider): Promise<ProviderModels> {
  const base = { provider, label: providerName(provider) };
  const cli = await detectCli(provider);
  if (!cli.available || !cli.path) return { ...base, available: false, error: cli.error, models: [], known: [] };
  try {
    const { models, known } = provider === "codex" ? await codexModels(cli.path) : await claudeModels(cli.path);
    return { ...base, available: true, error: null, models, known };
  } catch (err) {
    // The CLI is there, so its reviewers can still run on its default model.
    return { ...base, available: true, error: err instanceof Error ? err.message : String(err), models: [], known: [] };
  }
}

/** Models change with a CLI's releases, not by the minute; listing claude's starts a session. */
const MODELS_MAX_AGE_MS = 60 * 60_000;

let cached: { value: Promise<ModelsResponse>; at: number } | null = null;

/** Every provider's models, asked of the CLIs at most once an hour unless `refresh`. */
export function modelList(refresh = false): Promise<ModelsResponse> {
  if (refresh || !cached || Date.now() - cached.at > MODELS_MAX_AGE_MS) {
    const value = Promise.all(PROVIDERS.map(listModels)).then((providers) => ({ providers }));
    cached = { value, at: Date.now() };
    // A failure isn't kept: the next ask tries again.
    value.catch(() => {
      if (cached?.value === value) cached = null;
    });
  }
  return cached.value;
}

/** Every name a provider's CLI takes; null when it couldn't say. */
export async function knownModels(provider: AiProvider): Promise<string[] | null> {
  try {
    const listed = (await modelList()).providers.find((p) => p.provider === provider);
    return listed?.available && !listed.error ? listed.known : null;
  } catch {
    return null;
  }
}
