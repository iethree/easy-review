import { expect, test } from "bun:test";
import type { CliStatus } from "../shared/aiReview.ts";
import { providerLine } from "./providerStatus.ts";

const found: CliStatus = { available: true, version: "2.1.3", path: "/usr/local/bin/claude", error: null };
const missing: CliStatus = { available: false, version: null, path: null, error: "The codex CLI isn't on the server's PATH." };

const reviewers = [
  { name: "Security", provider: "claude" as const },
  { name: "Performance", provider: "claude" as const },
  { name: "Second opinion", provider: "codex" as const },
];

test("a CLI that runs shows its version and where it is, and the reviewers that use it", () => {
  const line = providerLine("claude", found, reviewers);
  expect(line.detected).toBe(true);
  expect(line.detail).toBe("claude 2.1.3 · /usr/local/bin/claude");
  expect(line.usage).toBe("Used by Security and Performance");
  expect(line.stranded).toEqual([]);
});

test("a CLI that isn't there says why, and names the reviewers that can't run", () => {
  const line = providerLine("codex", missing, reviewers);
  expect(line.detected).toBe(false);
  expect(line.detail).toBe("The codex CLI isn't on the server's PATH.");
  expect(line.stranded).toEqual(["Second opinion"]);
});

test("no reviewer on a provider, or many, read naturally", () => {
  expect(providerLine("codex", found, []).usage).toBe("No reviewer uses Codex: pick it for one in Reviewers");
  const many = ["A", "B", "C", "D", "E"].map((name) => ({ name, provider: "claude" as const }));
  expect(providerLine("claude", found, many).usage).toBe("Used by A, B and 3 more");
});

test("before the status arrives, nothing is claimed to be found", () => {
  expect(providerLine("claude", undefined, []).detected).toBe(false);
});
