import { expect, test } from "bun:test";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
