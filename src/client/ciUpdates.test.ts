import { expect, test } from "bun:test";
import type { CiStatus, PullRequest } from "../shared/types.ts";
import { withCi } from "./ciUpdates.ts";

const row = (id: string, headSha: string) => ({ id, headSha, ci: { state: "FAILURE" } }) as PullRequest;
const running = { state: "PENDING" } as CiStatus;

test("new checks go on their own pull request's row, and only at the commit they're of", () => {
  const rows = [row("a", "1"), row("b", "1")];
  const next = withCi(rows, { id: "a", headSha: "1" }, running);
  expect(next.map((pr) => pr.ci.state)).toEqual(["PENDING", "FAILURE"]);
  expect(next[1]).toBe(rows[1] as PullRequest);
  expect(withCi(rows, { id: "a", headSha: "2" }, running)).toBe(rows);
  expect(withCi(rows, { id: "c", headSha: "1" }, running)).toBe(rows);
});
