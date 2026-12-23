import { expect, test } from "bun:test";
import { activeCount, describeTarget, formatTokenCount, formatTokens, prKey, reviewKey } from "./aiReview.ts";

const head = "b".repeat(40);
const base = "a".repeat(40);

test("a review's key says what it is of, whatever its kind", () => {
  const pr = { kind: "pr", owner: "Acme", name: "App", number: 7, baseSha: null, headSha: head } as const;
  expect(reviewKey(pr)).toBe(prKey(pr));
  expect(reviewKey({ ...pr, kind: "diff", number: 0, baseSha: base })).toBe(`acme/app@${base}..${head}`);
  expect(reviewKey({ ...pr, kind: "repo", number: 0 })).toBe(`acme/app@${head}`);
  // Two diffs with the same head, from different bases, are different reviews.
  expect(reviewKey({ ...pr, kind: "diff", number: 0, baseSha: base })).not.toBe(
    reviewKey({ ...pr, kind: "diff", number: 0, baseSha: "c".repeat(40) }),
  );
});

test("what a review is of, in a few words", () => {
  expect(describeTarget({ kind: "pr", number: 7, baseSha: null, headSha: head })).toBe("#7");
  expect(describeTarget({ kind: "diff", number: 0, baseSha: base, headSha: head })).toBe("aaaaaaa…bbbbbbb");
  expect(describeTarget({ kind: "repo", number: 0, baseSha: null, headSha: head })).toBe("the repository at bbbbbbb");
});

test("only queued, preparing and reviewing reviews count as under way", () => {
  expect(activeCount([])).toBe(0);
  expect(
    activeCount([
      { status: "queued" },
      { status: "preparing" },
      { status: "reviewing" },
      { status: "done" },
      { status: "failed" },
      { status: "cancelled" },
    ]),
  ).toBe(3);
});

test("token counts read short: as they are, then in thousands, then millions", () => {
  expect(formatTokenCount(950)).toBe("950");
  expect(formatTokenCount(22936)).toBe("22.9k");
  expect(formatTokenCount(22000)).toBe("22k");
  expect(formatTokenCount(999_960)).toBe("1M");
  expect(formatTokenCount(1_234_567)).toBe("1.2M");
  expect(formatTokens({ inputTokens: 22936, cachedInputTokens: 20890, outputTokens: 43 })).toBe("22.9k tokens in (20.9k cached), 43 out");
  expect(formatTokens({ inputTokens: 500, cachedInputTokens: 0, outputTokens: 1500 })).toBe("500 tokens in, 1.5k out");
});
