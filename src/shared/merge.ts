/** Merging a pull request: what GitHub says about whether it can be, and how. */

export type MergeMethod = "squash" | "merge" | "rebase";

/** Squash first: it's the default wherever the repository allows it. */
export const MERGE_METHODS: readonly MergeMethod[] = ["squash", "merge", "rebase"];

export const MERGE_LABEL: Record<MergeMethod, { short: string; action: string }> = {
  squash: { short: "Squash", action: "Squash and merge" },
  merge: { short: "Merge commit", action: "Create merge commit" },
  rebase: { short: "Rebase", action: "Rebase and merge" },
};

export interface Mergeability {
  /** The commit this is about: merging is only offered for the one on screen. */
  headSha: string;
  /** Why it can't be merged now; null when every requirement is met. */
  blocker: string | null;
  /** False while GitHub is still working it out, so `blocker` may be about to change. */
  settled: boolean;
  /** Mergeable, though checks that aren't required are failing or still running. */
  checksUnfinished: boolean;
  /** What the repository allows, the default first. */
  methods: MergeMethod[];
}

export interface MergeRequest {
  owner: string;
  name: string;
  number: number;
  method: MergeMethod;
  /** The commit you were looking at: GitHub refuses if the branch has moved on. */
  headSha: string;
}

/** Whether to offer merging the commit on screen. */
export function canMerge(m: Mergeability | null, headSha: string): m is Mergeability {
  return m !== null && m.blocker === null && m.headSha === headSha;
}

/** The method to merge with: the one picked, while it's allowed, or else the default. */
export function methodToUse(methods: readonly MergeMethod[], picked: MergeMethod | null): MergeMethod {
  return picked && methods.includes(picked) ? picked : (methods[0] ?? "squash");
}
