/** What Settings → AI review says about each CLI: found or not, and which reviewers run in it. */

import { providerName, type AiProvider, type CliStatus, type Reviewer } from "../shared/aiReview.ts";

/** The product name each CLI belongs to. */
export const PRODUCT: Record<AiProvider, string> = { claude: "Claude Code", codex: "Codex" };

export interface ProviderLine {
  provider: AiProvider;
  /** Its CLI runs. */
  detected: boolean;
  /** "claude 2.1.3 · /usr/local/bin/claude", or why it wasn't found. */
  detail: string;
  /** "Used by Security and Performance", or that no reviewer uses it. */
  usage: string;
  /** Reviewers that run in it while it isn't there: their reviews would fail. */
  stranded: string[];
}

function list(names: string[]): string {
  if (names.length <= 1) return names.join("");
  if (names.length > 3) return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function providerLine(
  provider: AiProvider,
  status: CliStatus | undefined,
  reviewers: readonly Pick<Reviewer, "name" | "provider">[],
): ProviderLine {
  const detected = Boolean(status?.available);
  const names = reviewers.filter((r) => (r.provider ?? "claude") === provider).map((r) => r.name);
  const detail = detected
    ? [`${provider} ${status?.version ?? ""}`.trim(), status?.path].filter(Boolean).join(" · ")
    : (status?.error ?? `The ${provider} CLI wasn't found.`);
  const usage = names.length
    ? `Used by ${list(names)}`
    : `No reviewer uses ${providerName(provider)}: pick it for one in Reviewers`;
  return { provider, detected, detail, usage, stranded: detected ? [] : names };
}
