import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activeInstructions, defaultModel, GROUND_RULES, resumeCommand } from "../shared/aiReview.ts";
import { createLocalApi } from "./api.ts";
import { normalizeConfig } from "./config.ts";
import { ReviewJobs } from "./jobs.ts";

test("reviews run in safe mode unless YOLO mode is switched on", () => {
  expect(normalizeConfig({}).yolo).toBe(false);
  expect(normalizeConfig({ yolo: true }).yolo).toBe(true);
  // Anything but a boolean is the default, not a guess.
  expect(normalizeConfig({ yolo: "yes" }).yolo).toBe(false);
  // The old read-only switch, off, doesn't turn YOLO on.
  expect(normalizeConfig({ readOnly: false }).yolo).toBe(false);
});

test("each provider has its own default model, and none means the CLI's own", () => {
  const config = normalizeConfig({ model: " opus ", codexModel: " gpt-6.2-sol " });
  expect(defaultModel("claude", config)).toBe("opus");
  expect(defaultModel("codex", config)).toBe("gpt-6.2-sol");
  // Configs from before Codex had a default leave it to the CLI.
  expect(normalizeConfig({ model: "opus" }).codexModel).toBe("");
});

test("continuing a review in a terminal keeps the mode it ran in", () => {
  const job = { worktreePath: "/wt/pr-1", sessionId: "abc" };
  const fenced = "claude --resume abc --setting-sources user --strict-mcp-config --tools Read,Grep,Glob";
  expect(resumeCommand({ ...job, yolo: false })).toEndWith(fenced);
  // Reviews from before the setting continue in safe mode.
  expect(resumeCommand(job)).toEndWith(fenced);
  expect(resumeCommand({ ...job, yolo: true })).toEndWith("claude --resume abc");
});

test("global instructions start as the ground rules, and an emptied list stays empty", () => {
  expect(normalizeConfig({}).globalInstructions).toEqual([GROUND_RULES]);
  expect(normalizeConfig({ globalInstructions: [] }).globalInstructions).toEqual([]);
});

test("each instruction set is made whole, with an id of its own", () => {
  const sets = normalizeConfig({
    globalInstructions: [
      { id: "a", name: "Java", instructions: "We're on Java 21." },
      { id: "a", name: "Again", instructions: "x", enabled: false },
      { id: "../../etc", instructions: 3 },
      "junk",
    ],
  }).globalInstructions;
  expect(sets).toHaveLength(3);
  expect(sets[0]).toEqual({ id: "a", name: "Java", instructions: "We're on Java 21.", enabled: true });
  expect(sets[1]?.id).not.toBe("a");
  expect(sets[1]?.enabled).toBe(false);
  expect(sets[2]?.id).toMatch(/^[\w-]+$/);
  expect(sets[2]?.instructions).toBe("");
});

test("a review gets the sets switched on that have something in them", () => {
  const set = { id: "x", name: " Java ", instructions: " Java 21. ", enabled: true };
  expect(
    activeInstructions([set, { ...set, id: "y", enabled: false }, { ...set, id: "z", instructions: "  " }]),
  ).toEqual([{ name: "Java", instructions: "Java 21." }]);
});

test("global instructions are saved with the config, and Settings can show what's always included", async () => {
  const home = await mkdtemp(join(tmpdir(), "er-config-"));
  process.env.EASY_REVIEW_HOME = home;
  try {
    const jobs = new ReviewJobs(async () => undefined, { autoSweep: false });
    await jobs.init();
    const { handle } = createLocalApi(jobs);
    const call = (method: string, path: string, body?: unknown) =>
      handle(new Request(`http://localhost/api/local/${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }));

    const config = (await (await call("GET", "config")).json()) as { globalInstructions: unknown[] };
    const sets = [{ id: "java", name: "Java", instructions: "We're on Java 21.", enabled: false }];
    await call("PUT", "config", { ...config, globalInstructions: sets });
    expect(jobs.getConfig().globalInstructions).toEqual(sets);
    expect(await Bun.file(join(home, "config.json")).json()).toMatchObject({ globalInstructions: sets });

    const fixed = (await (await call("GET", "config/fixed")).json()) as { text: string };
    expect(fixed.text).toContain("material under review");
    expect(fixed.text).not.toContain(GROUND_RULES.instructions);
  } finally {
    delete process.env.EASY_REVIEW_HOME;
    await rm(home, { recursive: true, force: true });
  }
});

test("only explicit opt-in enables T3, and disabling it rejects stale requests", async () => {
  for (const t3Enabled of [undefined, false, 1, "true", null, {}]) {
    expect(normalizeConfig({ yolo: true, t3Enabled }).t3Enabled).toBe(false);
  }
  const home = await mkdtemp(join(tmpdir(), "er-opt-in-"));
  const { PATH, EASY_REVIEW_HOME } = process.env;
  process.env.EASY_REVIEW_HOME = home;
  process.env.PATH = `${home}:${PATH}`;
  try {
    await Bun.write(join(home, "t3"), '#!/bin/sh\ntouch "$EASY_REVIEW_HOME/called"\n', { mode: 0o755 });
    const jobs = new ReviewJobs(async () => undefined, { autoSweep: false });
    await jobs.init();
    const { handle } = createLocalApi(jobs);
    const request = (path: string, method = "GET") => handle(new Request(`http://localhost/api/local/${path}`, { method }));
    expect(jobs.getConfig().t3Enabled).toBe(false);
    expect((await request("t3/projects")).status).toBe(403);
    await jobs.setConfig({ t3Enabled: true });
    const reopened = new ReviewJobs(async () => undefined, { autoSweep: false });
    await reopened.init();
    expect(reopened.getConfig().t3Enabled).toBe(true);
    await jobs.setConfig({ t3Enabled: false });
    expect(await (await request("reviews")).json()).toMatchObject({ t3Enabled: false });
    expect((await request("t3/send", "POST")).status).toBe(403);
    expect(await Bun.file(join(home, "called")).exists()).toBe(false);
  } finally {
    process.env.PATH = PATH;
    if (EASY_REVIEW_HOME === undefined) delete process.env.EASY_REVIEW_HOME;
    else process.env.EASY_REVIEW_HOME = EASY_REVIEW_HOME;
    await rm(home, { recursive: true, force: true });
  }
});
