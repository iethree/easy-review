import { expect, test } from "bun:test";
import { family, latestGeneration, parseClaudeModels, parseCodexModels, runnableModel, type CatalogModel } from "./models.ts";

/** Shaped as claude 2.1's initialize reply gives them, trimmed to what's read. */
const CLAUDE = [
  { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Default (recommended)", description: "Opus 5.5" },
  { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5", description: "For complex work" },
  { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable 5.2", description: "For your toughest challenges" },
  { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet 5.5", description: "Most efficient" },
  { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku 5.5", description: "Fastest" },
  { value: "claude-fable-5-1", resolvedModel: "claude-fable-5-1", displayName: "Fable 5.1", overflow: true },
  { value: "claude-haiku-4-5-20251001", resolvedModel: "claude-haiku-4-5-20251001", displayName: "Haiku 4.5", overflow: true },
  { value: "claude-sonnet-5", resolvedModel: "claude-sonnet-5", displayName: "Sonnet 5", overflow: true },
  { value: "claude-opus-5", resolvedModel: "claude-opus-5", displayName: "Opus 5", overflow: true },
  { value: "claude-opus-4-6", resolvedModel: "claude-opus-4-6", displayName: "Opus 4.6", overflow: true },
];

/** Shaped as `codex debug models` gives them, out of priority order on purpose. */
const CODEX = {
  models: [
    { slug: "gpt-6-luna", display_name: "GPT-6-Luna", visibility: "list", priority: 9 },
    { slug: "gpt-6.3-astra", display_name: "GPT-6.3-Astra", description: "Most capable", visibility: "list", priority: 1 },
    { slug: "gpt-6.2-astra", display_name: "GPT-6.2-Astra", visibility: "list", priority: 2 },
    { slug: "gpt-6.2-sol", display_name: "GPT-6.2-Sol", visibility: "list", priority: 3 },
    { slug: "gpt-reserve", display_name: "GPT-Reserve", visibility: "hide", priority: 4 },
    { slug: "gpt-6.1-terra", display_name: "GPT-6.1 Terra", visibility: "list", priority: 5 },
    { slug: "gpt-6.1-sol", display_name: "GPT-6.1-Sol", visibility: "list", priority: 6 },
    { slug: "gpt-6-astra", display_name: "GPT-6-Astra", visibility: "list", priority: 7 },
    { slug: "gpt-5.6-sol", display_name: "GPT-5.6-Sol", visibility: "hide", priority: 10 },
    { slug: "gpt-5.6-luna", display_name: "GPT-5.6-Luna", visibility: "list", priority: 12 },
    { slug: "codex-auto-review", display_name: "Codex Auto Review", visibility: "hide", priority: 13 },
  ],
};

test("a family is a model's name with its version taken out", () => {
  expect(family("claude-opus-5-5")).toBe("claude-opus-#");
  expect(family("claude-opus-4-6")).toBe("claude-opus-#");
  expect(family("claude-haiku-4-5-20251001")).toBe("claude-haiku-#");
  expect(family("gpt-6.2-sol")).toBe("gpt-#-sol");
  expect(family("gpt-6-sol")).toBe("gpt-#-sol");
  expect(family("GPT-6.3-Astra")).toBe("gpt-#-astra");
});

test("claude offers the newest of each family, by alias, in its own order", () => {
  const { models } = parseClaudeModels(CLAUDE);
  expect(models.map((m) => m.value)).toEqual(["opus", "fable", "sonnet", "haiku"]);
  expect(models[0]).toEqual({ value: "opus", label: "Opus 5.5", description: "For complex work" });
});

test("claude knows its older models, ids and 'default', though it doesn't offer them", () => {
  const { known } = parseClaudeModels(CLAUDE);
  for (const name of ["default", "opus", "claude-opus-5-5", "claude-opus-4-6", "claude-haiku-4-5-20251001"]) {
    expect(known).toContain(name);
  }
  expect(parseClaudeModels(undefined)).toEqual({ models: [], known: [] });
});

test("codex offers the newest of each family its picker lists, in its priority order", () => {
  const { models, known } = parseCodexModels(CODEX);
  expect(models.map((m) => m.value)).toEqual(["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"]);
  expect(models[0]).toEqual({ value: "gpt-6.3-astra", label: "GPT-6.3-Astra", description: "Most capable" });
  // Hidden and older ones still run, so they're known.
  for (const name of ["gpt-reserve", "gpt-5.6-sol", "gpt-6-astra", "codex-auto-review"]) expect(known).toContain(name);
  expect(parseCodexModels({})).toEqual({ models: [], known: [] });
});

test("one model is offered once, under the first name listed for it", () => {
  const m = (value: string, resolved = value): CatalogModel => ({ value, label: value, description: "", resolved, shown: true });
  expect(latestGeneration([m("opus", "claude-opus-5-5"), m("claude-opus-5-5"), m("claude-opus-5")]).map((x) => x.value)).toEqual(["opus"]);
  // A model with no version is a family of its own.
  expect(latestGeneration([m("custom"), m("gpt-6-luna"), m("gpt-5.6-luna")]).map((x) => x.value)).toEqual(["custom", "gpt-6-luna"]);
});

test("a model the CLI still takes runs as named", () => {
  const known = parseClaudeModels(CLAUDE).known;
  expect(runnableModel("opus", "", known)).toBe("opus");
  expect(runnableModel("claude-opus-4-6", "sonnet", known)).toBe("claude-opus-4-6");
  expect(runnableModel("opus[1m]", "", known)).toBe("opus[1m]");
  expect(runnableModel("", "sonnet", known)).toBe("sonnet");
});

test("a model the CLI no longer takes falls back to Settings' default, then the CLI's own", () => {
  const known = parseCodexModels(CODEX).known;
  expect(runnableModel("gpt-5.1-codex", "gpt-6.2-sol", known)).toBe("gpt-6.2-sol");
  expect(runnableModel("gpt-5.1-codex", "", known)).toBe("");
  expect(runnableModel("gpt-5.1-codex", "gpt-4o", known)).toBe("");
  expect(runnableModel("", "gpt-4o", known)).toBe("");
});

test("without a list to check against, the model runs as named", () => {
  expect(runnableModel("claude-opus-4-1", "sonnet", null)).toBe("claude-opus-4-1");
  expect(runnableModel("", "sonnet", [])).toBe("sonnet");
});
