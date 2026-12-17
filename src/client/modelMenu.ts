/** The model menu on a reviewer, in Settings → Reviewers. */

import { PROVIDERS, providerName, type AiProvider, type ModelsResponse } from "../shared/aiReview.ts";

/** A provider and a model as one menu value: "claude:" (its default), "codex:gpt-6.2-sol". */
export const toChoice = (provider: AiProvider, model: string) => `${provider}:${model}`;

export function fromChoice(value: string): { provider: AiProvider; model: string } {
  const colon = value.indexOf(":");
  const provider = PROVIDERS.find((p) => p === value.slice(0, colon)) ?? "claude";
  return { provider, model: value.slice(colon + 1) };
}

type MenuItem = { value: string; label: string; description: string; disabled?: boolean };

/**
 * The model menu: each provider's default, then its models cheapest first,
 * grouped by provider. A provider whose CLI isn't installed is shown, but
 * can't be picked; a model the list doesn't have (written into the file by
 * hand, or gone from the CLI) is kept, so it isn't lost on save.
 */
export function modelMenu(
  models: ModelsResponse | null,
  current: { provider: AiProvider; model: string },
): { group: string; items: MenuItem[] }[] {
  return PROVIDERS.map((provider) => {
    const listed = models?.providers.find((p) => p.provider === provider);
    const disabled = listed ? !listed.available : false;
    const items: MenuItem[] = [
      {
        value: toChoice(provider, ""),
        label: `${providerName(provider)} default`,
        description:
          provider === "claude" ? "The model set in Settings → Claude review, or Claude's own" : "Codex's own default",
        disabled,
      },
      ...(listed?.models ?? []).map((m) => ({
        value: toChoice(provider, m.value),
        label: m.label === m.value ? m.value : `${m.label} (${m.value})`,
        description: m.description,
        disabled,
      })),
    ];
    if (current.provider === provider && current.model && !items.some((i) => i.value === toChoice(provider, current.model))) {
      items.push({ value: toChoice(provider, current.model), label: current.model, description: "Not in the CLI's list" });
    }
    const label = providerName(provider);
    return { group: listed && !listed.available ? `${label} (not installed)` : label, items };
  });
}
