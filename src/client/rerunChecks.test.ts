import { afterEach, expect, mock, test } from "bun:test";
import { rerunAndRefresh } from "./rerunChecks.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const pr = { owner: "acme", name: "app", number: 7, headSha: "abc" };

/** The app's own server, replaced: what was asked of it, and how long after the start. */
function stubServer(answers: Record<string, { status?: number; body: unknown }>) {
  const started = performance.now();
  const asked: { url: string; at: number; body?: unknown }[] = [];
  globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({
      url: String(url),
      at: performance.now() - started,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const answer = answers[String(url).split("?")[0] ?? ""];
    return new Response(JSON.stringify(answer?.body), { status: answer?.status ?? 200 });
  }) as unknown as typeof fetch;
  return asked;
}

test("the jobs are rerun, and the checks read again, uncached, only after the wait", async () => {
  const ci = { state: "PENDING" };
  const contexts = [{ name: "e2e", state: "PENDING", url: null }];
  const asked = stubServer({
    "/api/checks/rerun": { body: { ok: true } },
    "/api/pull": { body: { headSha: "abc", ci } },
    "/api/checks": { body: { contexts, complete: true } },
  });
  const result = await rerunAndRefresh(pr, [5, 6], 40);
  expect(result as unknown).toEqual({ refreshed: { ci, contexts, complete: true }, problem: undefined });
  expect(asked[0]).toMatchObject({ url: "/api/checks/rerun", body: { owner: "acme", name: "app", runIds: [5, 6] } });
  expect(asked).toHaveLength(3);
  for (const later of asked.slice(1)) expect(later.at).toBeGreaterThanOrEqual(35);
  expect(asked.find((a) => a.url.startsWith("/api/checks?"))?.url).toContain("fresh=1");
});

test("a refused rerun says why at once, and reads nothing", async () => {
  const asked = stubServer({ "/api/checks/rerun": { status: 403, body: { error: "Already running" } } });
  await expect(rerunAndRefresh(pr, [5], 60_000)).rejects.toThrow("Already running");
  expect(asked).toHaveLength(1);
});

test("checks of another commit, or that couldn't be read, aren't shown as this one's", async () => {
  stubServer({
    "/api/checks/rerun": { body: { ok: true, problem: "1 of 2" } },
    "/api/pull": { body: { headSha: "def", ci: {} } },
    "/api/checks": { body: { contexts: [] } },
  });
  expect(await rerunAndRefresh(pr, [5], 0)).toEqual({ refreshed: null, problem: "1 of 2" });
  stubServer({ "/api/checks/rerun": { body: { ok: true } }, "/api/pull": { status: 502, body: { error: "No" } }, "/api/checks": { body: {} } });
  expect(await rerunAndRefresh(pr, [5], 0)).toEqual({ refreshed: null, problem: undefined });
});
