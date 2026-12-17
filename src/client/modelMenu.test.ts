import { expect, test } from "bun:test";
import type { ModelsResponse } from "../shared/aiReview.ts";
import { fromChoice, modelMenu, toChoice } from "./modelMenu.ts";

const MODELS: ModelsResponse = {
  providers: [
    {
      provider: "claude",
      label: "Claude",
      available: true,
      error: null,
      models: [
        { value: "haiku", label: "Haiku 5.5", description: "Fastest" },
        { value: "opus", label: "Opus 5.5", description: "Complex work" },
      ],
    },
    { provider: "codex", label: "Codex", available: false, error: "Not installed", models: [] },
  ],
};

test("a provider and a model make one menu value, and come back out of it", () => {
  expect(toChoice("codex", "gpt-6.2-sol")).toBe("codex:gpt-6.2-sol");
  expect(fromChoice("codex:gpt-6.2-sol")).toEqual({ provider: "codex", model: "gpt-6.2-sol" });
  expect(fromChoice("claude:")).toEqual({ provider: "claude", model: "" });
  // A model can have a colon of its own.
  expect(fromChoice("claude:a:b")).toEqual({ provider: "claude", model: "a:b" });
});

test("grouped by provider, its default first, in the order the server gave", () => {
  const menu = modelMenu(MODELS, { provider: "claude", model: "" });
  expect(menu.map((g) => g.group)).toEqual(["Claude", "Codex (not installed)"]);
  expect(menu[0]?.items.map((i) => i.value)).toEqual(["claude:", "claude:haiku", "claude:opus"]);
  expect(menu[0]?.items[1]?.label).toBe("Haiku 5.5 (haiku)");
  // A CLI that isn't there can't be picked.
  expect(menu[1]?.items.every((i) => i.disabled)).toBe(true);
});

test("a model the list doesn't have is kept, so saving doesn't lose it", () => {
  const menu = modelMenu(MODELS, { provider: "claude", model: "opus[1m]" });
  expect(menu[0]?.items.at(-1)).toMatchObject({ value: "claude:opus[1m]", label: "opus[1m]" });
  // Before the list has loaded, the defaults and the current model are still there.
  expect(modelMenu(null, { provider: "codex", model: "gpt-6-luna" })[1]?.items.map((i) => i.value)).toEqual([
    "codex:",
    "codex:gpt-6-luna",
  ]);
});
