import { afterEach, expect, mock, test } from "bun:test";
import { canMerge, methodToUse } from "../shared/merge.ts";
import { createApi } from "./api.ts";
import { GitHubClient } from "./github.ts";
import { buildMergeability, type RawMergeability } from "./mergeability.ts";

// GitHub is replaced for these tests: nothing here should ever merge anything.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const HEAD = "a".repeat(40);

function raw(pull: Partial<NonNullable<RawMergeability["pullRequest"]>> = {}, repo: Partial<RawMergeability> = {}) {
  return {
    viewerPermission: "WRITE",
    squashMergeAllowed: true,
    mergeCommitAllowed: true,
    rebaseMergeAllowed: true,
    pullRequest: {
      state: "OPEN",
      isDraft: false,
      headRefOid: HEAD,
      mergeStateStatus: "CLEAN",
      isMergeQueueEnabled: false,
      ...pull,
    },
    ...repo,
  } satisfies RawMergeability;
}

test("a pull request that meets every requirement can be merged, by squashing unless told otherwise", () => {
  const result = buildMergeability(raw());
  expect(result).toEqual({
    headSha: HEAD,
    blocker: null,
    settled: true,
    checksUnfinished: false,
    methods: ["squash", "merge", "rebase"],
  });
  expect(canMerge(result, HEAD)).toBe(true);
  expect(methodToUse(result.methods, null)).toBe("squash");
  expect(methodToUse(result.methods, "rebase")).toBe("rebase");
});

test("where squashing isn't allowed, the default is a method that is", () => {
  const { methods } = buildMergeability(raw({}, { squashMergeAllowed: false }));
  expect(methods).toEqual(["merge", "rebase"]);
  expect(methodToUse(methods, "squash")).toBe("merge");
});

test("checks that aren't required don't stop a merge, but are pointed out", () => {
  expect(buildMergeability(raw({ mergeStateStatus: "UNSTABLE" }))).toMatchObject({
    blocker: null,
    checksUnfinished: true,
  });
  expect(buildMergeability(raw({ mergeStateStatus: "HAS_HOOKS" })).blocker).toBeNull();
});

test("anything short of the requirements blocks it", () => {
  const blocked: RawMergeability[] = [
    ...["BLOCKED", "BEHIND", "DIRTY", "DRAFT", "UNKNOWN", "SOMETHING_NEW"].map((mergeStateStatus) =>
      raw({ mergeStateStatus }),
    ),
    raw({ isDraft: true }),
    raw({ state: "MERGED" }),
    raw({ state: "CLOSED" }),
    raw({ isMergeQueueEnabled: true }),
    raw({}, { viewerPermission: "READ" }),
    raw({}, { viewerPermission: "TRIAGE" }),
    raw({}, { viewerPermission: null }),
    raw({}, { squashMergeAllowed: false, mergeCommitAllowed: false, rebaseMergeAllowed: false }),
  ];
  for (const one of blocked) {
    const result = buildMergeability(one);
    expect(result.blocker).toBeString();
    expect(canMerge(result, HEAD)).toBe(false);
  }
});

test("merging is offered only for the commit on screen, once GitHub has answered", () => {
  expect(canMerge(buildMergeability(raw()), "b".repeat(40))).toBe(false);
  expect(canMerge(null, HEAD)).toBe(false);
});

/** Answers each mergeability query in turn (the last one from then on), and any merge with `merge`. */
function stubGitHub(answers: RawMergeability[], merge: { status: number; body: unknown } = { status: 200, body: { merged: true, sha: "c1" } }) {
  const merges: { url: string; method: string | undefined; body: unknown }[] = [];
  let asked = 0;
  globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/graphql")) {
      const repository = answers[Math.min(asked++, answers.length - 1)];
      return Response.json({ data: { repository } });
    }
    merges.push({ url: String(url), method: init?.method, body: JSON.parse(String(init?.body)) });
    return Response.json(merge.body, { status: merge.status });
  }) as unknown as typeof fetch;
  return { merges, asked: () => asked };
}

const mergeRequest = (body: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  new Request("http://localhost:5175/api/merge", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ owner: "acme", name: "app", number: 7, method: "squash", headSha: HEAD, ...body }),
  });

const api = () => createApi({ getToken: () => "test-token" });
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

test("GitHub is asked again while it works out whether a pull request can be merged", async () => {
  const { asked } = stubGitHub([raw({ mergeStateStatus: "UNKNOWN" }), raw()]);
  expect(await new GitHubClient("t").fetchMergeability("acme", "app", 7, 0)).toMatchObject({ blocker: null });
  expect(asked()).toBe(2);

  const never = stubGitHub([raw({ mergeStateStatus: "UNKNOWN" })]);
  expect(await new GitHubClient("t").fetchMergeability("acme", "app", 7, 0)).toMatchObject({ settled: false });
  expect(never.asked()).toBe(3);

  // One already merged stays "unknown" for good: no use waiting.
  const merged = stubGitHub([raw({ state: "MERGED", mergeStateStatus: "UNKNOWN" })]);
  await new GitHubClient("t").fetchMergeability("acme", "app", 7, 0);
  expect(merged.asked()).toBe(1);
});

test("merging sends the method and the commit you were looking at", async () => {
  const { merges } = stubGitHub([raw()]);
  const res = await api().handle(mergeRequest());
  expect(res.status).toBe(200);
  expect(merges).toEqual([
    {
      url: "https://api.github.com/repos/acme/app/pulls/7/merge",
      method: "PUT",
      body: { merge_method: "squash", sha: HEAD },
    },
  ]);
});

test("nothing is merged when a requirement isn't met, the branch has moved, or the method isn't allowed", async () => {
  // An admin's token could merge these through the API, so they must stop here.
  const blocked = stubGitHub([raw({ mergeStateStatus: "BLOCKED" }, { viewerPermission: "ADMIN" })]);
  expect((await api().handle(mergeRequest())).status).toBe(409);
  expect(blocked.merges).toHaveLength(0);

  const moved = stubGitHub([raw({ headRefOid: "b".repeat(40) })]);
  const res = await api().handle(mergeRequest());
  expect(res.status).toBe(409);
  expect(await errorOf(res)).toContain("New commits");
  expect(moved.merges).toHaveLength(0);

  const noRebase = stubGitHub([raw({}, { rebaseMergeAllowed: false })]);
  expect((await api().handle(mergeRequest({ method: "rebase" }))).status).toBe(409);
  expect(noRebase.merges).toHaveLength(0);
});

test("a malformed merge, or one from another site, never reaches GitHub", async () => {
  const { merges, asked } = stubGitHub([raw()]);
  for (const body of [{ method: "force" }, { headSha: "" }, { headSha: "main" }, { number: 0 }, { owner: "a/b" }]) {
    expect((await api().handle(mergeRequest(body))).status).toBe(400);
  }
  expect((await api().handle(mergeRequest({}, { origin: "https://evil.example" }))).status).toBe(403);
  expect(merges).toHaveLength(0);
  expect(asked()).toBe(0);
});

test("GitHub's reason for refusing a merge is passed on", async () => {
  stubGitHub([raw()], { status: 405, body: { message: "Squash merges are not allowed on this repository." } });
  const res = await api().handle(mergeRequest());
  expect(res.status).toBe(405);
  expect(await errorOf(res)).toBe("Squash merges are not allowed on this repository.");
});
