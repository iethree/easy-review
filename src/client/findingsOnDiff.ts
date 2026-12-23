/**
 * Reviewers' findings on the lines of the diff they are about, the way
 * GitHub's inline threads sit under theirs (comments.ts).
 */

import { placeFinding, type Finding } from "../shared/findings.ts";
import type { ParsedDiff } from "../shared/types.ts";
import { findingKey } from "./assembly.ts";
import { threadKey } from "./comments.ts";

/** One finished review's findings, and whose they are. */
export interface ReviewFindings {
  review: { id: string; headSha: string };
  reviewerId: string;
  reviewerName: string;
  findings: Finding[];
}

/** A finding placed on a line: enough to show it, and to add it to your review. */
export interface InlineFinding {
  /** findingKey(review.id, index): what your review knows it by once added. */
  key: string;
  index: number;
  finding: Finding;
  review: { id: string; headSha: string };
  reviewerId: string;
  reviewerName: string;
}

/**
 * The findings that can sit on a line of this diff, by threadKey of that line.
 *
 * Placed exactly as adding one to your review would place it (placeFinding):
 * a finding goes under its last line, on its side, in the file the diff calls
 * it by. One with no path or line, about a line the diff doesn't show, or
 * from a review of an older commit than `headSha` — whose line numbers may
 * now point at different code — stays in the findings list alone.
 *
 * Reviewers come in the order given, and each one's findings in its order.
 */
export function findingsOnLines(
  reviews: readonly ReviewFindings[],
  diff: ParsedDiff,
  headSha: string,
): Map<string, InlineFinding[]> {
  const map = new Map<string, InlineFinding[]>();
  for (const { review, reviewerId, reviewerName, findings } of reviews) {
    findings.forEach((finding, index) => {
      const place = placeFinding(finding, diff, review.headSha, headSha);
      if (place.kind !== "line") return;
      const key = threadKey(place.path, place.side, place.line);
      const item: InlineFinding = { key: findingKey(review.id, index), index, finding, review, reviewerId, reviewerName };
      const existing = map.get(key);
      if (existing) existing.push(item);
      else map.set(key, [item]);
    });
  }
  return map;
}
