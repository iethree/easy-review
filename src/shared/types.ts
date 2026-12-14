/** Types shared by the server and the client. */

import type { ReviewerLooks } from "./reviewerLook.ts";

export type CheckState =
  | "SUCCESS"
  | "FAILURE"
  | "PENDING"
  | "ERROR"
  | "EXPECTED"
  | "NONE";

export interface CheckContext {
  name: string;
  state: CheckState;
  url: string | null;
}

export interface CiStatus {
  state: CheckState;
  total: number;
  passed: number;
  failed: number;
  pending: number;
  /** Skipped and cancelled runs — neither passing nor a problem. */
  skipped: number;
  /** Only the interesting ones (failed/pending) are sent down, capped. */
  contexts: CheckContext[];
  /**
   * False when the PR has more checks than we page through, so `contexts` may
   * not name every failure even though the counts above are exact.
   */
  namesComplete: boolean;
}

export type ReviewDecision = "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;

export interface PullRequest {
  id: string;
  number: number;
  title: string;
  /** The author's description, as Markdown. */
  body: string;
  url: string;
  repo: string;
  owner: string;
  name: string;
  author: string;
  authorAvatar: string | null;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  /** Head commit sha — doubles as the cache key for the diff. */
  headSha: string;
  baseRef: string;
  reviewDecision: ReviewDecision;
  ci: CiStatus;
  /**
   * When your review was last asked for: of you, or of a team when the queue
   * includes team requests. Only on the queue's own rows; null when GitHub
   * has no record of the request.
   */
  reviewRequestedAt?: string | null;
  /**
   * Your latest submitted review on GitHub: when, and of which commit. Only on
   * the queue's own rows; null when you haven't reviewed it.
   */
  yourReview?: { at: string; sha: string } | null;
  /**
   * Set on a row that isn't a pull request: Claude's reviews of a diff or a
   * whole repository, listed with the pull requests. `key` is what the reviews
   * are of (see reviewKey); `number` is 0, and there is nothing to approve.
   */
  target?: { kind: "diff" | "repo"; key: string; baseSha: string | null };
}

export interface ReviewsResponse {
  viewer: string;
  pullRequests: PullRequest[];
  fetchedAt: string;
}

/** The verdict you left on a pull request. */
export type ReviewVerdict =
  | "APPROVED"
  | "CHANGES_REQUESTED"
  | "COMMENTED"
  | "DISMISSED"
  | "PENDING";

export type PullRequestState = "OPEN" | "CLOSED" | "MERGED";

/** A pull request you have already reviewed. */
export interface ReviewedPullRequest extends PullRequest {
  state: PullRequestState;
  /** Your most recent verdict on it. */
  verdict: ReviewVerdict;
  reviewedAt: string;
  reviewUrl: string;
}

export interface ReviewedResponse {
  pullRequests: ReviewedPullRequest[];
  /** How many pull requests you have ever reviewed. */
  total: number;
  /** Opaque cursor for the next page, or null when the history ends. */
  cursor: string | null;
  hasMore: boolean;
  fetchedAt: string;
}

/* -------------------------------------------------------------------------- */
/* Diff                                                                        */
/* -------------------------------------------------------------------------- */

export type DiffLineKind = "add" | "del" | "context" | "meta";

/**
 * Which half of the diff a line belongs to, in GitHub's vocabulary: RIGHT is
 * the new file (additions and context), LEFT the old one (deletions).
 */
export type DiffSide = "LEFT" | "RIGHT";

export interface DiffLine {
  kind: DiffLineKind;
  content: string;
  /** Line number in the old file, null for additions. */
  oldNumber: number | null;
  /** Line number in the new file, null for deletions. */
  newNumber: number | null;
}

export interface DiffHunk {
  header: string;
  /**
   * The line number the hunk starts at in the old file and in the new one.
   * Where a side has no lines in the hunk (only additions, say), it's the
   * line the hunk comes before, not git's "the line after which".
   */
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export type FileChangeKind = "added" | "deleted" | "renamed" | "modified";

export interface DiffFile {
  /** Display path — the new path, or the old path for deletions. */
  path: string;
  oldPath: string | null;
  kind: FileChangeKind;
  additions: number;
  deletions: number;
  isBinary: boolean;
  hunks: DiffHunk[];
}

export interface ParsedDiff {
  files: DiffFile[];
  additions: number;
  deletions: number;
  /** True when GitHub's diff exceeded our size cap and was cut short. */
  truncated: boolean;
}

/** A file's lines at one commit, to show the unchanged lines around a diff's hunks. */
export interface FileResponse {
  lines: string[];
}

export interface DiffResponse {
  key: string;
  diff: ParsedDiff;
  /** Raw byte length of the diff as GitHub returned it. */
  bytes: number;
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                    */
/* -------------------------------------------------------------------------- */

export interface Settings {
  /** Include PRs requested from teams you belong to, not just you directly. */
  includeTeamRequests: boolean;
  /** Hide draft pull requests from Review: the toggle in the list's header. */
  hideDrafts: boolean;
  /** Each reviewer's icon and colour, by reviewer id. */
  reviewerLooks: ReviewerLooks;
}

export const DEFAULT_SETTINGS: Settings = {
  includeTeamRequests: true,
  hideDrafts: false,
  reviewerLooks: {},
};

/* -------------------------------------------------------------------------- */
/* Review submission                                                           */
/* -------------------------------------------------------------------------- */

export type ReviewEvent = "APPROVE" | "REQUEST_CHANGES" | "COMMENT";

/** A comment on one line of the diff, posted as part of a review. */
export interface ReviewCommentDraft {
  path: string;
  line: number;
  /** For a comment on several lines: the first of them (`line` is the last). Same side. */
  startLine?: number;
  /** RIGHT for added or unchanged lines, LEFT for deleted ones. */
  side: DiffSide;
  body: string;
}

export interface SubmitReviewRequest {
  owner: string;
  name: string;
  number: number;
  event: ReviewEvent;
  body?: string;
  /** Comments on lines of the diff, posted in the same review — all together or not at all. */
  comments?: ReviewCommentDraft[];
  /** The commit those comments were written against. Required with them. */
  commitId?: string;
}

export interface ApiError {
  error: string;
}

/* -------------------------------------------------------------------------- */
/* Conversation — the comments under a PR's description                        */
/* -------------------------------------------------------------------------- */

export interface Person {
  login: string;
  avatarUrl: string | null;
  /** GitHub Apps and friends — their comments tend to be long reports. */
  isBot: boolean;
}

export interface ConversationComment {
  id: string;
  url: string;
  author: Person;
  body: string;
  createdAt: string;
  /** Set when GitHub has collapsed it: outdated, off-topic, spam… */
  minimizedReason: string | null;
}

export type ReviewSummaryState = "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED";

export type TimelineItem =
  | ({ kind: "comment" } & ConversationComment)
  | {
      kind: "review";
      id: string;
      url: string;
      author: Person;
      /** May be empty: an approval without a message is still worth showing. */
      body: string;
      state: ReviewSummaryState;
      createdAt: string;
    }
  | {
      /** Inline comments on one line of code, with their replies. */
      kind: "thread";
      id: string;
      path: string;
      line: number | null;
      /** Which side of the diff the thread hangs off — it needs both to anchor. */
      side: DiffSide;
      resolved: boolean;
      outdated: boolean;
      /** When the first comment was made — where the thread sits in the timeline. */
      createdAt: string;
      comments: ConversationComment[];
      /** Replies beyond what was fetched. */
      more: number;
    };

/** Where a reviewer stands: asked and not yet reviewed (again), or their latest review. */
export type ReviewerState = "REQUESTED" | ReviewSummaryState;

export interface PrReviewer {
  /** A login, or a team's name. */
  name: string;
  avatarUrl: string | null;
  isTeam: boolean;
  state: ReviewerState;
}

export interface PrLabel {
  name: string;
  /** Hex, without the #, as GitHub gives it. */
  color: string;
  description: string | null;
}

/** What GitHub's sidebar shows about a pull request. */
export interface PrDetails {
  reviewers: PrReviewer[];
  assignees: Person[];
  labels: PrLabel[];
}

export interface PrCommit {
  sha: string;
  /** The first line of its message. */
  headline: string;
  /** Its author's GitHub account, or else the name in the commit. */
  author: Person;
  committedAt: string;
  url: string;
}

/** A submitted review on GitHub, and the commit it was of. */
export interface CommitReview {
  id: string;
  url: string;
  author: Person;
  state: ReviewSummaryState;
  at: string;
  /** Null when GitHub no longer knows the commit. */
  sha: string | null;
}

/** A pull request's commits and its reviews, for the commit timeline. */
export interface CommitHistory {
  /** Oldest first, as GitHub gives them: the latest 100. */
  commits: PrCommit[];
  reviews: CommitReview[];
  /** How many older commits there are than the ones fetched. */
  earlier: number;
}

export interface Conversation {
  /** Oldest first, as GitHub shows it. */
  items: TimelineItem[];
  /** True when GitHub had more than we fetched. */
  truncated: boolean;
  details: PrDetails;
  history: CommitHistory;
}
