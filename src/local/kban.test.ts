import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_AI_CONFIG, type AiReviewJob } from "../shared/aiReview.ts";
import { FINDINGS_FENCE } from "../shared/findings.ts";
import { createLocalApi } from "./api.ts";
import { loadConfig, normalizeConfig, saveConfig } from "./config.ts";
import { git } from "./git.ts";
import { ReviewJobs } from "./jobs.ts";
import { kbanBoard, reviewCard } from "./kban.ts";

const project = "a".repeat(22);
const key = "k".repeat(16);
const link = JSON.stringify({ project: `https://kban.dev/p/repo/${project}`, key });
const findings = [
  { severity: "blocking", title: "Guard the lookup", body: "Check the result.\n\nThen proceed.",
    path: "src/a.ts", startLine: 3, line: 5, suggestion: "if (!a) return;" },
  { severity: "nit", title: "Explain the change", body: "Add a release note." },
  { severity: "question", title: "Needed?", body: "Check the deletion.", path: "b.ts", line: 8, side: "LEFT" },
];
const review = `Summary\n\n\`\`\`${FINDINGS_FENCE}\n${JSON.stringify({ findings })}\n\`\`\``;
const job = {
  id: "review", kind: "pr", owner: "org", name: "repo", number: 42, headSha: "b".repeat(40),
  reviewerName: "Reviewer", status: "done", review,
} as AiReviewJob;

test("kban needs an explicit opt-in independent of T3 and persists across restarts", async () => {
  for (const kbanEnabled of [undefined, null, false, "true", 1, {}]) {
    expect(normalizeConfig({ kbanEnabled, t3Enabled: true }).kbanEnabled).toBe(false);
  }
  const home = await mkdtemp(join(tmpdir(), "er-kban-config-"));
  const previous = process.env.EASY_REVIEW_HOME;
  process.env.EASY_REVIEW_HOME = home;
  try {
    expect((await loadConfig()).kbanEnabled).toBe(false);
    await saveConfig({ kbanEnabled: true });
    expect(await loadConfig()).toMatchObject({ kbanEnabled: true, t3Enabled: false });
  } finally {
    if (previous === undefined) delete process.env.EASY_REVIEW_HOME;
    else process.env.EASY_REVIEW_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test("only completed reviews with findings can be sent, with links for each kind of review", () => {
  expect(reviewCard({ ...job, status: "reviewing" })).toBeNull();
  expect(reviewCard({ ...job, review: "Only prose" })).toBeNull();
  expect(reviewCard({ ...job, review: review.replace(JSON.stringify(findings), "[]") })).toBeNull();
  expect(reviewCard({ ...job, kind: "repo" })?.description).toContain(`/tree/${job.headSha}`);
  const baseSha = "c".repeat(40);
  expect(reviewCard({ ...job, kind: "diff", baseSha })?.description).toContain(`/compare/${baseSha}...${job.headSha}`);
});

async function fixture(run: (local: AiReviewJob, file: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "er-kban-"));
  const clonePath = join(root, "clone");
  const worktreePath = join(root, "worktree");
  try {
    await mkdir(clonePath);
    await git(["init", "-q"], { cwd: clonePath });
    await git(["remote", "add", "origin", "git@github.com:org/repo.git"], { cwd: clonePath });
    await Bun.write(join(root, ".kban"), link);
    await Bun.write(join(worktreePath, ".kban"), link);
    await run({ ...job, clonePath, worktreePath }, join(clonePath, ".kban"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("a linked clone uses only the main checkout's gitignored .kban", async () => {
  await fixture(async (local, file) => {
    const cwd = local.clonePath!;
    const linked = join(cwd, "..", "linked checkout");
    await Bun.write(join(cwd, ".gitignore"), ".kban\n");
    await Bun.write(file, link);
    await git(["add", ".gitignore"], { cwd });
    await git(["commit", "-m", "Ignore the board link"], {
      cwd, config: ["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgSign=false"],
    });
    await git(["worktree", "add", "--detach", linked, "HEAD"], { cwd });
    const linkedJob = { ...local, clonePath: linked };
    const other = join(linked, ".kban");
    expect(await Bun.file(other).exists()).toBe(false);
    expect(await kbanBoard(linkedJob)).toEqual({ id: project, key });

    await Bun.write(other, link.replace(project, "b".repeat(22)));
    expect(await kbanBoard(linkedJob)).toEqual({ id: project, key });
    await rm(file);
    expect(await kbanBoard(linkedJob)).toBeNull();
  });
});

test("no fallback to a parent, review worktree, symlink, unrelated remote or arbitrary host", async () => {
  await fixture(async (local, file) => {
    expect(await kbanBoard(local)).toBeNull();
    await symlink(join(local.worktreePath!, ".kban"), file);
    expect(await kbanBoard(local)).toBeNull();
    await rm(file);
    for (const bad of ["{", "{}", link.replace("kban.dev", "other.example"), link.replace(project, "bad")]) {
      await Bun.write(file, bad);
      expect(await kbanBoard(local)).toBeNull();
    }
    await Bun.write(file, JSON.stringify({ project }));
    expect(await kbanBoard({ ...local, name: "other" })).toBeNull();
    expect((await kbanBoard(local))?.id).toBe(project);
  });
});

test("the route sends the saved findings once and keeps the key server-side", async () => {
  await fixture(async (local, file) => {
    const jobs = new ReviewJobs(async () => undefined, { autoSweep: false });
    let enabled = false;
    jobs.get = () => local;
    jobs.getConfig = () => ({ ...DEFAULT_AI_CONFIG, kbanEnabled: enabled });
    const { handle } = createLocalApi(jobs);
    const route = "http://localhost/api/local/reviews/review/kban";
    const discover = () => handle(new Request(route));
    const send = () => handle(new Request(route, {
      method: "POST", body: JSON.stringify({ project, findings: [], description: "injected" }),
    }));
    const requests: Request[] = [];
    const original = globalThis.fetch;
    let lookup = async () => Response.json({ project: { columns: [{ id: "first" }, { id: "second" }] } });
    let write = () => Response.json({ ok: true, results: [{ id: "new-card" }] });
    globalThis.fetch = (async (url, init) => {
      const req = new Request(url, init);
      requests.push(req);
      return req.method === "GET" ? lookup() : write();
    }) as typeof fetch;
    try {
      await Bun.write(file, link);
      expect((await discover()).status).toBe(403);
      expect((await send()).status).toBe(403);
      enabled = true;
      expect(await (await discover()).json()).toEqual({ project });
      await Bun.write(file, link.replace(project, "b".repeat(22)));
      expect((await send()).status).toBe(409);
      await Bun.write(file, link);
      local.review = "";
      expect((await send()).status).toBe(400);
      local.review = review;
      expect(requests).toHaveLength(0);

      const sent = await send();
      expect(sent.status).toBe(201);
      expect(await sent.json()).toEqual({ url: `https://kban.dev/p/${project}?card=new-card` });
      expect(requests).toHaveLength(2);
      const post = requests[1]!;
      expect(post.url).toBe(`https://kban.dev/api/p/${project}/ops`);
      expect(post.redirect).toBe("error");
      expect(post.headers.get("X-Kban-Key")).toBe(key);
      const { ops } = await post.json();
      expect(ops).toHaveLength(1);
      expect(ops[0]).toMatchObject({ type: "addCard", columnId: "first" });
      const { description } = ops[0].card;
      for (const text of ["https://github.com/org/repo/pull/42", job.headSha, "src/a.ts:3–5", "if (!a) return;",
        "b.ts:8", "(before)", ...findings.flatMap((f) => [f.title, f.body])]) {
        expect(description).toContain(text);
      }
      expect(description).not.toContain("injected");

      write = () => new Response("private error", { status: 403 });
      expect(await (await send()).text()).toContain("write access");
      write = () => Response.json({ ok: true });
      expect(await (await send()).text()).toContain("before retrying");
      expect(local.review).toBe(review);

      const started = Promise.withResolvers<void>();
      const pending = Promise.withResolvers<Response>();
      lookup = () => { started.resolve(); return pending.promise; };
      const first = send();
      await started.promise;
      expect((await send()).status).toBe(409);
      enabled = false;
      pending.resolve(Response.json({ project: { columns: [{ id: "first" }] } }));
      expect(await (await first).text()).toContain("disabled");
      expect(requests.at(-1)?.method).toBe("GET");
    } finally {
      globalThis.fetch = original;
    }
  });
});
