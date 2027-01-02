import { afterEach, expect, mock, test } from "bun:test";
import { createApi } from "./api.ts";

// GitHub is replaced for these tests: nothing here should ever post a real review.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubGitHub() {
  const sent: { url: string; body: unknown }[] = [];
  globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ id: 1, state: "APPROVED", html_url: "https://github.com/r" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return sent;
}

const review = (body: Record<string, unknown>) =>
  new Request("http://localhost:5175/api/review", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ owner: "acme", name: "app", number: 7, ...body }),
  });

const api = () => createApi({ getToken: () => "test-token" });

test("without a token, the caller is told to sign in with gh and GitHub is never called", async () => {
  const sent = stubGitHub();
  const res = await createApi({ getToken: () => undefined }).handle(
    new Request("http://localhost:5175/api/reviews"),
  );
  expect(res.status).toBe(401);
  expect(((await res.json()) as { error: string }).error).toContain("gh auth login");
  expect(sent).toHaveLength(0);
});

test("an approval needs no emoji: the review pane sends its summary as written", async () => {
  const sent = stubGitHub();
  for (const body of [undefined, "", "LGTM", "LGTM 🎉"]) {
    const res = await api().handle(review({ event: "APPROVE", body }));
    expect(res.status).toBe(200);
  }
  expect(sent.map((s) => s.body)).toEqual([
    { event: "APPROVE" },
    { event: "APPROVE" },
    { event: "APPROVE", body: "LGTM" },
    { event: "APPROVE", body: "LGTM 🎉" },
  ]);
});

test("an approval that starts with an emoji is posted exactly as written", async () => {
  const sent = stubGitHub();
  const res = await api().handle(review({ event: "APPROVE", body: "🎉 Nice work" }));
  expect(res.status).toBe(200);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.url).toBe("https://api.github.com/repos/acme/app/pulls/7/reviews");
  expect(sent[0]?.body).toEqual({ event: "APPROVE", body: "🎉 Nice work" });
});

test("the emoji alone is a complete approval", async () => {
  const sent = stubGitHub();
  const res = await api().handle(review({ event: "APPROVE", body: "🚀" }));
  expect(res.status).toBe(200);
  expect(sent[0]?.body).toEqual({ event: "APPROVE", body: "🚀" });
});

test("requesting changes is unaffected: a comment, no emoji needed", async () => {
  const sent = stubGitHub();
  const missing = await api().handle(review({ event: "REQUEST_CHANGES" }));
  expect(missing.status).toBe(400);
  const ok = await api().handle(review({ event: "REQUEST_CHANGES", body: "Please add a test" }));
  expect(ok.status).toBe(200);
  expect(sent).toHaveLength(1);
});

const lineComment = (overrides: Record<string, unknown> = {}) => ({
  path: "src/app.ts",
  line: 12,
  side: "RIGHT",
  body: "This could use a test",
  ...overrides,
});

test("comments on the code go up inside the review, on the commit they were written against", async () => {
  const sent = stubGitHub();
  const res = await api().handle(
    review({
      event: "REQUEST_CHANGES",
      body: "A couple of things",
      commitId: "abc1234",
      comments: [lineComment(), lineComment({ side: "LEFT", line: 40, body: "  Why remove this?  " })],
    }),
  );
  expect(res.status).toBe(200);
  // One request: the review and its comments appear together, or not at all.
  expect(sent).toHaveLength(1);
  expect(sent[0]?.url).toBe("https://api.github.com/repos/acme/app/pulls/7/reviews");
  expect(sent[0]?.body).toEqual({
    event: "REQUEST_CHANGES",
    body: "A couple of things",
    commit_id: "abc1234",
    comments: [
      { path: "src/app.ts", line: 12, side: "RIGHT", body: "This could use a test" },
      { path: "src/app.ts", line: 40, side: "LEFT", body: "Why remove this?" },
    ],
  });
});

test("an approval carries its comments too", async () => {
  const sent = stubGitHub();
  const res = await api().handle(
    review({ event: "APPROVE", body: "🎉 Nice", commitId: "abc1234", comments: [lineComment()] }),
  );
  expect(res.status).toBe(200);
  expect(sent[0]?.body).toMatchObject({ event: "APPROVE", body: "🎉 Nice", commit_id: "abc1234" });
  expect(sent).toHaveLength(1);
});

test("one comment with nowhere to land, or nothing to say, stops the whole review", async () => {
  const sent = stubGitHub();
  const broken = [
    { line: 0 },
    { line: -3 },
    { line: 1.5 },
    { side: "MIDDLE" },
    { path: "" },
    { body: "" },
    { body: "   " },
    // A range must start before it ends.
    { startLine: 12 },
    { startLine: 20 },
    { startLine: 0 },
  ];
  for (const overrides of broken) {
    const res = await api().handle(
      review({ event: "APPROVE", body: "🎉", commitId: "abc1234", comments: [lineComment(), lineComment(overrides)] }),
    );
    expect(res.status).toBe(400);
  }
  expect(sent).toHaveLength(0);
});

test("comments without the commit they were written against are refused", async () => {
  const sent = stubGitHub();
  for (const commitId of [undefined, "", "not-a-sha"]) {
    const res = await api().handle(
      review({ event: "APPROVE", body: "🎉", commitId, comments: [lineComment()] }),
    );
    expect(res.status).toBe(400);
  }
  expect(sent).toHaveLength(0);
});

test("the old standalone comment route is gone", async () => {
  const sent = stubGitHub();
  const res = await api().handle(
    new Request("http://localhost:5175/api/comment", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ owner: "acme", name: "app", number: 7, ...lineComment() }),
    }),
  );
  expect(res.status).toBe(404);
  expect(sent).toHaveLength(0);
});

test("the conversation route checks its input", async () => {
  const sent = stubGitHub();
  const res = await api().handle(
    new Request("http://localhost:5175/api/conversation?owner=acme&name=app&number=x"),
  );
  expect(res.status).toBe(400);
  expect(sent).toHaveLength(0);
});

test("the conversation route turns GitHub's comments into a timeline", async () => {
  globalThis.fetch = mock(async () =>
    new Response(
      JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              comments: {
                totalCount: 1,
                nodes: [
                  {
                    id: "c1",
                    url: "u",
                    body: "hi",
                    createdAt: "2026-09-11T10:00:00Z",
                    isMinimized: false,
                    minimizedReason: null,
                    author: { __typename: "User", login: "alice", avatarUrl: null },
                  },
                ],
              },
              reviews: { totalCount: 0, nodes: [] },
              reviewThreads: { totalCount: 0, nodes: [] },
            },
          },
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  ) as unknown as typeof fetch;
  const res = await api().handle(
    new Request("http://localhost:5175/api/conversation?owner=acme&name=app&number=7&updated=t"),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { items: { kind: string; body: string }[]; truncated: boolean };
  expect(body.items).toEqual([expect.objectContaining({ kind: "comment", body: "hi" })]);
  expect(body.truncated).toBe(false);
});

test("a comment on several lines goes up as GitHub's start_line to line, on one side", async () => {
  const sent = stubGitHub();
  const res = await api().handle(
    review({
      event: "COMMENT",
      body: "One suggestion",
      commitId: "abc1234",
      comments: [lineComment({ startLine: 10, body: "Use this:\n\n```suggestion\nconst x = 1;\n```" })],
    }),
  );
  expect(res.status).toBe(200);
  expect(sent[0]?.body).toMatchObject({
    comments: [
      {
        path: "src/app.ts",
        start_line: 10,
        start_side: "RIGHT",
        line: 12,
        side: "RIGHT",
        body: "Use this:\n\n```suggestion\nconst x = 1;\n```",
      },
    ],
  });
});

/** GitHub's attachment redirect to signed storage, then the image itself. */
function stubImages(final: Response) {
  const sent: { url: string; auth: string | null }[] = [];
  globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    sent.push({ url: href, auth: new Headers(init?.headers).get("authorization") });
    if (href.startsWith("https://github.com/")) {
      return new Response(null, { status: 302, headers: { location: "https://storage.example/signed.png?sig=1" } });
    }
    return final;
  }) as unknown as typeof fetch;
  return sent;
}

const image = (src: string) =>
  new Request(`http://localhost:5175/api/image?${new URLSearchParams({ url: src })}`);

test("a GitHub attachment is fetched with your token, which never goes on to where it redirects", async () => {
  const sent = stubImages(new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } }));
  const res = await api().handle(image("https://github.com/user-attachments/assets/abc"));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/png");
  expect(res.headers.get("content-security-policy")).toContain("sandbox");
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]));
  expect(sent).toEqual([
    { url: "https://github.com/user-attachments/assets/abc", auth: "Bearer test-token" },
    { url: "https://storage.example/signed.png?sig=1", auth: null },
  ]);
});

test("only GitHub's images are fetched, and only images come back", async () => {
  const sent = stubImages(new Response("<script>alert(1)</script>", { headers: { "content-type": "text/html" } }));
  for (const src of ["https://evil.example/x.png", "https://github.com/settings/tokens", "http://github.com/user-attachments/assets/a"]) {
    expect((await api().handle(image(src))).status).toBe(400);
  }
  expect(sent).toHaveLength(0);
  expect((await api().handle(image("https://github.com/user-attachments/assets/abc"))).status).toBe(415);
});

test("an image from another site can't be loaded through it", async () => {
  const sent = stubImages(new Response("x", { headers: { "content-type": "image/png" } }));
  const req = new Request(`http://localhost:5175/api/image?url=${encodeURIComponent("https://github.com/user-attachments/assets/a")}`, {
    headers: { "sec-fetch-site": "cross-site" },
  });
  expect((await api().handle(req)).status).toBe(403);
  expect(sent).toHaveLength(0);
});

const SHA40 = "0123456789abcdef0123456789abcdef01234567";
const fileRequest = (params: Record<string, string>) =>
  new Request(`http://localhost:5175/api/file?${new URLSearchParams({ owner: "acme", name: "app", sha: SHA40, ...params })}`);

test("a file comes back as its lines, read at the commit asked for", async () => {
  const sent: { url: string; accept: string | null }[] = [];
  globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), accept: new Headers(init?.headers).get("accept") });
    return new Response("one\ntwo\n\nfour\n");
  }) as unknown as typeof fetch;
  const res = await api().handle(fileRequest({ path: "src/a b/c#.ts" }));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ lines: ["one", "two", "", "four"] });
  expect(sent).toEqual([
    {
      url: `https://api.github.com/repos/acme/app/contents/src/a%20b/c%23.ts?ref=${SHA40}`,
      accept: "application/vnd.github.raw+json",
    },
  ]);
});

test("the file route takes only a commit SHA and a path inside the repository", async () => {
  const sent = stubGitHub();
  for (const params of <Record<string, string>[]>[
    { path: "../secrets" },
    { path: "a/../../b" },
    { path: "/etc/passwd" },
    { path: "" },
    { path: "a//b" },
    { path: "a.ts", sha: "main" },
    { path: "a.ts", owner: "acme/other" },
  ]) {
    expect((await api().handle(fileRequest(params))).status).toBe(400);
  }
  expect(sent).toHaveLength(0);
});

test("a file too big to show more of is refused, not sent", async () => {
  globalThis.fetch = mock(async () => new Response("x".repeat(2_000_001))) as unknown as typeof fetch;
  const res = await api().handle(fileRequest({ path: "big.json" }));
  expect(res.status).toBe(413);
});

const rerun = (body: Record<string, unknown>) =>
  new Request("http://localhost:5175/api/checks/rerun", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ owner: "acme", name: "app", ...body }),
  });

/** GitHub, refusing to rerun these workflow runs. */
function stubReruns(refused: number[] = []) {
  const sent: string[] = [];
  globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
    sent.push(`${init?.method ?? "GET"} ${String(url)}`);
    const id = Number(String(url).match(/runs\/(\d+)/)?.[1]);
    return refused.includes(id)
      ? new Response(JSON.stringify({ message: "This workflow is already running" }), { status: 403 })
      : new Response("{}", { status: 201 });
  }) as unknown as typeof fetch;
  return sent;
}

test("rerunning failed checks starts each workflow run's failed jobs, once", async () => {
  const sent = stubReruns();
  const res = await api().handle(rerun({ runIds: [53302199911, 6, 6] }));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
  expect(sent).toEqual([
    "POST https://api.github.com/repos/acme/app/actions/runs/53302199911/rerun-failed-jobs",
    "POST https://api.github.com/repos/acme/app/actions/runs/6/rerun-failed-jobs",
  ]);
});

test("a rerun fails only when none could be started, and otherwise says what couldn't", async () => {
  stubReruns([5, 6]);
  const none = await api().handle(rerun({ runIds: [5, 6] }));
  expect(none.status).toBe(403);
  expect(await none.json()).toEqual({ error: "This workflow is already running" });
  stubReruns([5]);
  const some = await api().handle(rerun({ runIds: [5, 6] }));
  expect(some.status).toBe(200);
  expect(await some.json()).toEqual({
    ok: true,
    problem: "1 of 2 workflow runs couldn't be rerun: This workflow is already running",
  });
});

test("the rerun route checks its input before GitHub sees any of it", async () => {
  const sent = stubReruns();
  const bad = [{}, { runIds: [] }, { runIds: ["5/../6"] }, { runIds: [1.5] }, { runIds: [0] }, { owner: "../x", runIds: [5] },
    { runIds: Array.from({ length: 31 }, (_, i) => i + 1) }];
  for (const body of bad) expect((await api().handle(rerun(body))).status).toBe(400);
  expect(sent).toHaveLength(0);
});

test("check names are cached until they're asked for fresh", async () => {
  let asked = 0;
  globalThis.fetch = mock(async () => {
    asked++;
    return new Response(JSON.stringify({ data: {} }), { status: 200 });
  }) as unknown as typeof fetch;
  const one = api();
  const get = (extra = "") =>
    one.handle(new Request(`http://localhost:5175/api/checks?owner=acme&name=app&number=7&sha=abc${extra}`));
  await get();
  await get();
  expect(asked).toBe(1);
  await get("&fresh=1");
  expect(asked).toBe(2);
});
