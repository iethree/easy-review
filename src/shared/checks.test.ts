import { expect, test } from "bun:test";
import { failedRuns, workflowRunId } from "./checks.ts";
import type { CheckContext, CheckState } from "./types.ts";

const check = (url: string | null, state: CheckState = "FAILURE"): CheckContext => ({ name: "test", state, url });
const job = (run: number, id: number, state?: CheckState) =>
  check(`https://github.com/acme/app/actions/runs/${run}/job/${id}`, state);

test("only this repository's GitHub Actions jobs have a run to start again", () => {
  expect(workflowRunId(job(53302199911, 1), "acme", "app")).toBe(53302199911);
  expect(workflowRunId(job(5, 1), "Acme", "App")).toBe(5);
  for (const url of [
    null,
    "https://ci.example.com/acme/app/actions/runs/5/job/1",
    "https://github.com/acme/other/actions/runs/5/job/1",
    "https://github.com/acme/app/runs/5",
    "https://github.com/acme/app/actions/runs/5x",
  ]) {
    expect(workflowRunId(check(url), "acme", "app")).toBeNull();
  }
});

test("each run with a failure is listed once, and failures from elsewhere are counted", () => {
  const checks = [job(5, 1), job(5, 2, "ERROR"), job(6, 3), job(7, 4, "PENDING"), check("https://ci.example.com/1")];
  expect(failedRuns(checks, "acme", "app")).toEqual({ runIds: [5, 6], elsewhere: 1 });
});
