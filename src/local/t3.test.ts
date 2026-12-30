import { expect, test } from "bun:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_ORIGIN, forward } from "../../desktop/proxy.ts";
import { DEFAULT_AI_CONFIG, type AiReviewJob } from "../shared/aiReview.ts";
import { t3Prompt } from "../shared/t3Prompt.ts";
import { createLocalApi } from "./api.ts";
import { ReviewJobs } from "./jobs.ts";
import { matchThread } from "../shared/t3.ts";
import { git } from "./git.ts";
import { discoverT3, parseThreads } from "./t3.ts";

const pr = { repository: "Org/Repo", number: 7 };
const first = { threadId: "a", title: "A", linkedPullRequest: pr };
const second = { threadId: "b", title: "B", pullRequests: [pr] };

test("only a unique owner/repo and PR match is automatic, and a missing override blocks automatic selection", () => {
  const path = "/checkout";
  const threads = parseThreads([
    first, { ...second, pullRequests: [{ ...pr, repository: "other/repo" }, { ...pr, number: 6 }] },
  ], "org/repo", 7);
  expect(matchThread({ path, threads }, null)).toBe("a");
  expect(matchThread({ path, threads }, { path, threadId: "b" })).toBe("b");
  expect(matchThread({ path, threads }, { path, threadId: "removed" })).toBeNull();
  expect(matchThread({ path, threads }, { path: "/moved", threadId: "a" })).toBeNull();
  expect(matchThread({ path, threads: parseThreads([first, second], "org/repo", 7) }, null)).toBeNull();
  expect(matchThread({ path, threads: parseThreads([first, second], "org/repo", 8) }, null)).toBeNull();
  expect(parseThreads([second], "org/repo", 7)[0]?.linked).toBe(true);
  for (const bad of [null, {}, [{}], [first, first], [{ ...first, threadId: "--help" }]]) {
    expect(() => parseThreads(bad, "org/repo", 7)).toThrow();
  }
});

async function fixture(run: (path: string, script: (body: string) => Promise<void>) => Promise<void>) {
  const path = await realpath(await mkdtemp(join(tmpdir(), "t3 test ")));
  const original = process.env.PATH;
  process.env.PATH = `${path}:${original}`;
  try {
    await git(["init", "-q"], { cwd: path });
    await git(["remote", "add", "origin", "git@github.com:org/repo.git"], { cwd: path });
    await run(path, async (body) => {
      await Bun.write(join(path, "t3"), `#!/bin/sh\n${body}\n`);
      await chmod(join(path, "t3"), 0o755);
    });
  } finally {
    process.env.PATH = original;
    await rm(path, { recursive: true, force: true });
  }
}

test("discovery uses the checked clone, refuses other remotes and handles broken CLI responses", async () => {
  await fixture(async (path, script) => {
    const review = { owner: "org", name: "repo", number: 7, clonePath: path, cloneSource: "detected" as const };
    const signal = new AbortController().signal;
    await script(`[ "$1 $2 $3" = "thread list --project" ] && [ "$4" = "${path}" ] || exit 1
echo '${JSON.stringify([first])}'`);
    const project = await discoverT3(review, "", signal);
    expect(matchThread(project, null)).toBe("a");
    expect(project.path).toBe(path);
    await expect(discoverT3({ ...review, name: "other" }, path, signal)).rejects.toThrow("remote");
    await expect(discoverT3({ ...review, cloneSource: "managed" }, "", signal)).rejects.toThrow("absolute");
    await script("echo broken");
    await expect(discoverT3(review, path, signal)).rejects.toThrow("Unexpected output");
    await script("exit 1");
    await expect(discoverT3(review, path, signal)).rejects.toThrow("running T3");
    await expect(discoverT3(review, path, AbortSignal.abort())).rejects.toThrow();
  });
});

test("send through web and desktop routes with a fake CLI, checking stale, concurrent and uncertain sends", async () => {
  await fixture(async (path, script) => {
    await git(["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-m", "test"], { cwd: path });
    const headSha = (await git(["rev-parse", "HEAD"], { cwd: path })).trim();
    const finding = { severity: "blocking" as const, title: "Broken", body: "Line one\nLine two" };
    const review = {
      id: "review", owner: "org", name: "repo", number: 7, headSha, status: "done", reviewerName: "A",
      review: ["```easy-review-findings", JSON.stringify([finding]), "```"].join("\n"),
    } as AiReviewJob;
    const jobs = new ReviewJobs(async () => undefined, { autoSweep: false });
    let enabled = true;
    jobs.getConfig = () => ({ ...DEFAULT_AI_CONFIG, t3Enabled: enabled });
    jobs.get = (id) => id === review.id ? review : undefined;
    jobs.list = () => [review];
    jobs.currentHead = async () => headSha;
    const { handle } = createLocalApi(jobs);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handle });
    const url = server.url.origin;
    const route = "/api/local/t3/send";
    const instructions = "Keep this literal\n$(echo hello) ' \"";
    const input = { reviewId: "review", keys: ["review:0"], action: "Fix", instructions, path, headSha, newThread: false, threadId: "a" };
    const post = (value: unknown) => ({ method: "POST", body: JSON.stringify(value) });
    const send = (overrides = {}) => fetch(url + route, post({ ...input, ...overrides }));
    const fake = `if [ "$2" = list ]; then echo '${JSON.stringify([first])}'; exit; fi
echo "$@" >> "${path}/args"
cat > "${path}/message"`;
    const args = () => Bun.file(join(path, "args"));
    try {
      await script(`${fake}
if [ "$2" = start ]; then echo '{"threadId":"new","runId":"b"}'
else echo '{"threadId":"a","runId":"a","delivery":"queued"}'; fi`);
      expect((await send({ keys: [] })).ok).toBe(false);
      expect((await send({ threadId: "missing" })).ok).toBe(false);
      jobs.currentHead = async () => "changed";
      expect((await send()).ok).toBe(false);
      expect(await args().exists()).toBe(false);

      const wait = Promise.withResolvers<string>();
      const checking = Promise.withResolvers<void>();
      jobs.currentHead = () => { checking.resolve(); return wait.promise; };
      const firstSend = send();
      await checking.promise;
      expect((await send()).status).toBe(409);
      enabled = false;
      wait.resolve(headSha);
      expect((await firstSend).ok).toBe(false);
      expect((await send()).status).toBe(403);
      const rerun = await fetch(`${url}/api/local/reviews`, post({ owner: "org", name: "repo", number: 7, t3Head: headSha }));
      expect(rerun.status).toBe(403);
      expect(await args().exists()).toBe(false);

      enabled = true;
      jobs.currentHead = async () => headSha;
      expect(await (await send()).json()).toEqual({ threadId: "a", delivery: "queued" });
      const message = await Bun.file(join(path, "message")).text();
      expect(message).toBe(t3Prompt({ repo: "org/repo", url: "https://github.com/org/repo/pull/7", number: 7, headSha },
        [{ key: "review:0", reviewId: "review", reviewer: "A", finding, headSha }], "Fix", instructions));
      const start = new Request(APP_ORIGIN + route, post({ ...input, newThread: true, threadId: null }));
      expect(await (await forward(start, url)).json()).toEqual({ threadId: "new", delivery: "started" });
      expect(await args().text()).toContain("thread send a - --json");
      expect(await args().text()).toContain(`thread start ${path} - --worktree ${headSha}`);
      await script(`${fake}\necho '{}'`);
      expect(await (await send()).text()).toContain("unconfirmed");
      expect((await args().text()).trim().split("\n")).toHaveLength(3);
    } finally {
      server.stop(true);
    }
  });
});
