import { createContext } from "react";
import type { CiStatus, PullRequest } from "../shared/types.ts";

/** Puts newly read checks on a pull request's row, in every list that has it. */
export type UpdateCi = (pr: PullRequest, ci: CiStatus) => void;

/** From context, so the badge can be anywhere without each list passing it down. */
export const UpdateCiContext = createContext<UpdateCi>(() => {});

/** The rows with `ci` on this pull request's, if it's there at the same commit; otherwise the same array. */
export function withCi(rows: PullRequest[], pr: Pick<PullRequest, "id" | "headSha">, ci: CiStatus): PullRequest[] {
  const matches = (row: PullRequest) => row.id === pr.id && row.headSha === pr.headSha;
  return rows.some(matches) ? rows.map((row) => (matches(row) ? { ...row, ci } : row)) : rows;
}
