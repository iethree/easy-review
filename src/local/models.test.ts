import { expect, test } from "bun:test";
import { byCost, costRank, parseClaudeModels, parseCodexModels } from "./models.ts";

test("families go cheapest first; one we don't know goes after the rest", () => {
  expect(costRank("claude", "haiku")).toBeLessThan(costRank("claude", "claude-sonnet-5-5"));
  expect(costRank("claude", "sonnet")).toBeLessThan(costRank("claude", "opus[1m]"));
  expect(costRank("claude", "claude-opus-5")).toBeLessThan(costRank("claude", "fable"));
  expect(costRank("claude", "claude-fable-5-2")).toBeLessThan(costRank("claude", "something-new"));
  expect(costRank("codex", "gpt-6-luna")).toBeLessThan(costRank("codex", "gpt-6.2-sol"));
  expect(costRank("codex", "gpt-6.2-sol")).toBeLessThan(costRank("codex", "gpt-6.1-terra"));
  expect(costRank("codex", "gpt-6.1-terra")).toBeLessThan(costRank("codex", "gpt-6.3-astra"));
  expect(costRank("codex", "gpt-5-codex-mini")).toBe(costRank("codex", "mini"));
});

test("within a family, an alias and then the newest come first", () => {
  const opt = (value: string) => ({ value, label: value, description: "" });
  const claude = byCost("claude", ["claude-opus-5", "fable", "opus", "claude-haiku-4-5-20251001", "haiku", "claude-opus-5-5"].map(opt));
  expect(claude.map((m) => m.value)).toEqual(["haiku", "claude-haiku-4-5-20251001", "opus", "claude-opus-5-5", "claude-opus-5", "fable"]);
  const codex = byCost("codex", ["gpt-6.3-astra", "gpt-6-sol", "gpt-6.2-sol", "gpt-6-luna", "gpt-6.1-terra"].map(opt));
  expect(codex.map((m) => m.value)).toEqual(["gpt-6-luna", "gpt-6.2-sol", "gpt-6-sol", "gpt-6.1-terra", "gpt-6.3-astra"]);
});

test("claude's list, without its 'default' or repeats", () => {
  expect(
    parseClaudeModels([
      { value: "default", displayName: "Default (recommended)", description: "Opus 5.5" },
      { value: "opus", displayName: "Opus 5.5", description: "For complex work" },
      { value: "opus", displayName: "Opus again" },
      { value: "claude-sonnet-5" },
      { displayName: "No value" },
    ]),
  ).toEqual([
    { value: "opus", label: "Opus 5.5", description: "For complex work" },
    { value: "claude-sonnet-5", label: "claude-sonnet-5", description: "" },
  ]);
  expect(parseClaudeModels(undefined)).toEqual([]);
});

test("codex's catalog, without the models its own picker hides", () => {
  expect(
    parseCodexModels({
      models: [
        { slug: "gpt-6.2-sol", display_name: "GPT-6.2-Sol", description: "Fast", visibility: "list" },
        { slug: "codex-auto-review", display_name: "Codex Auto Review", visibility: "hide" },
        { slug: "gpt-6-luna", display_name: "GPT-6-Luna" },
      ],
    }),
  ).toEqual([
    { value: "gpt-6.2-sol", label: "GPT-6.2-Sol", description: "Fast" },
    { value: "gpt-6-luna", label: "GPT-6-Luna", description: "" },
  ]);
  expect(parseCodexModels({})).toEqual([]);
});
