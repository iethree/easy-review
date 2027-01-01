import {
  ActionIcon,
  Anchor,
  Badge,
  Box,
  Center,
  Group,
  Kbd,
  Stack,
  Tabs,
  Text,
  Tooltip,
} from "@mantine/core";
import {
  IconArrowLeft,
  IconArrowsMaximize,
  IconArrowsMinimize,
  IconExternalLink,
  IconArchive,
  IconArchiveOff,
  IconFileDiff,
  IconFileText,
} from "@tabler/icons-react";
import { useCallback, useDeferredValue, useMemo, type RefObject } from "react";
import type { AiReviewSummary, Reviewer } from "../../shared/aiReview.ts";
import { rowKey } from "../reviewRows.ts";
import type { MergeMethod } from "../../shared/merge.ts";
import type { PullRequest, ReviewEvent } from "../../shared/types.ts";
import { useDiff } from "../hooks/diffStore.ts";
import type { FileSource } from "../hooks/fileStore.ts";
import { useConversation } from "../hooks/useConversation.ts";
import { useReviewFindings } from "../hooks/useLocalReviews.ts";
import { findingsOnLines, type InlineFinding } from "../findingsOnDiff.ts";
import { type DraftComment, useDrafts } from "../drafts.ts";
import { isReviewed, PR_STATE, VERDICT } from "../reviewMeta.ts";
import { relativeTime } from "../time.ts";
import { type PreviewTab, resolveTab, reviewTab } from "../previewTabs.ts";
import { AiReviewPanel, StatusIcon } from "./AiReviewPanel.tsx";
import { ReviewerMenu } from "./ReviewerMenu.tsx";
import { DIFF_MESSAGES, LoadingScene } from "./Loading.tsx";
import { CiBadge } from "./CiBadge.tsx";
import type { DiffThreadItem } from "./DiffThread.tsx";
import { DiffView } from "./DiffView.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { FindBar } from "./FindBar.tsx";
import { Markdown } from "./Markdown.tsx";
import { MergeButton } from "./MergeButton.tsx";
import { PrDescription } from "./PrDescription.tsx";
import { ReviewActions } from "./ReviewActions.tsx";
import { T3Review } from "./T3Review.tsx";
import { TabVerdict } from "./Verdict.tsx";

interface Props {
  pr: PullRequest | null;
  /** Set once this pull request has been reviewed in this session. */
  reviewed: ReviewEvent | undefined;
  onSubmit: (pr: PullRequest, event: ReviewEvent, body?: string) => Promise<void>;
  /** Merged from here this session: nothing left to review or merge. */
  merged: boolean;
  onMerge: (pr: PullRequest, method: MergeMethod) => Promise<void>;
  changesOpen: boolean;
  onChangesOpenChange: (open: boolean) => void;
  approveOpen: boolean;
  onApproveOpenChange: (open: boolean) => void;
  /** This pane has the keyboard (a / d move it). */
  focused: boolean;
  onFocusPane: () => void;
  /** Focus mode: the list is hidden and this pane takes the full width. */
  expanded: boolean;
  onToggleExpand: () => void;
  /** On narrow screens the pane is a detail view with a back button. */
  narrow: boolean;
  /** The scrolling element, so the keyboard can page through the diff. */
  scrollRef: RefObject<HTMLDivElement | null>;
  ai: AiControls;
  tab: PreviewTab;
  onTabChange: (tab: PreviewTab) => void;
  /** Absent where hiding doesn't apply (the Reviewed tab). */
  hideState?: { hidden: boolean; toggle: () => void };
  /** Your login, so your own comments sit on the right. */
  viewer: string | null;
}

export type { PreviewTab };

/** Stable empty list, so the diff's memoised file blocks stay memoised. */
const NO_THREADS: DiffThreadItem[] = [];
const NO_DRAFTS: DraftComment[] = [];
const NO_REVIEWS: AiReviewSummary[] = [];
const NO_FINDINGS = new Map<string, InlineFinding[]>();

/** Local Claude reviews; `available` is false when the claude CLI isn't installed. */
export interface AiControls {
  available: boolean;
  t3Enabled: boolean;
  kbanEnabled: boolean;
  jobs: readonly AiReviewSummary[];
  followUp: (pr: PullRequest, ids: string[]) => Promise<void>;
  /** The latest review by each reviewer. */
  reviewsByPr: Map<string, AiReviewSummary[]>;
  reviewerIds: ReadonlySet<string>;
  /** No reviewer: open the + to choose one. */
  start: (pr: PullRequest, reviewerId?: string) => void;
  cancel: (id: string) => void;
  remove: (id: string) => void;
  /** One of Claude's findings went into your review. */
  findingAdded: () => void;
  /** Open the chat about a review: about one part of it, if quoted. */
  ask: (job: AiReviewSummary, quote?: string) => void;
  /** Send a question to a review while it runs; rejects with why it couldn't be. */
  question: (id: string, text: string) => Promise<void>;
  /** The pull request whose + is open, if any. */
  pickingFor: string | null;
  reviewers: Reviewer[];
  cancelPick: () => void;
  manageReviewers: () => void;
}

export function PreviewPane(props: Props) {
  const { pr } = props;

  // The header follows the selection immediately; the diff underneath is
  // rendered from a deferred copy. Holding `j` therefore moves the list and
  // header at full speed while React renders only the diff you stop on.
  const deferred = useDeferredValue(pr);

  const { scrollRef, focused, onFocusPane } = props;
  // The scroller is re-created for every PR and tab. If this pane has the
  // keyboard, hand focus to the new one so the scrolling keys keep working.
  const setScrollEl = useCallback(
    (el: HTMLDivElement | null) => {
      scrollRef.current = el;
      const active = document.activeElement;
      if (el && focused && (!active || active === document.body)) el.focus({ preventScroll: true });
    },
    [scrollRef, focused],
  );
  const pending = useDrafts(pr?.id).length;

  if (!pr) {
    return (
      // biome-ignore lint/a11y: onFocus tracks which pane has focus; it isn't an action
      <div className="er-pane" data-focused={focused} onFocus={onFocusPane}>
        <Center h="100%" p="xl">
          <Stack align="center" gap="xs">
            <IconFileDiff size={36} color="var(--mantine-color-gray-5)" />
            <Text fw={600}>Nothing selected</Text>
            <Text size="sm" c="dimmed" ta="center">
              Pick a pull request on the left, or press <Kbd size="xs">j</Kbd> /{" "}
              <Kbd size="xs">k</Kbd>.
            </Text>
          </Stack>
        </Center>
      </div>
    );
  }

  const stale = deferred !== null && deferred.id !== pr.id;
  const { ai } = props;
  const reviews = (ai.available && ai.reviewsByPr.get(rowKey(pr))) || NO_REVIEWS;
  // The diff is of the deferred pull request: its reviewers' findings go on it.
  const deferredReviews = (deferred && ai.available && ai.reviewsByPr.get(rowKey(deferred))) || NO_REVIEWS;
  const resolved = resolveTab(props.tab, reviews);
  const { review } = resolved;
  // A whole repository has no diff: its description stands in.
  const tab = pr.target && !pr.target.baseSha && resolved.tab === "diff" ? "description" : resolved.tab;

  const body = (
    <div className="er-pane-body">
      <FindBar scrollRef={scrollRef} />
      {deferred && (
        <div
          // Keyed so every pull request (and tab) starts at the top, with its
          // own fresh expand/collapse state.
          key={`${deferred.id}:${tab}`}
          className="er-pane-scroll"
          ref={setScrollEl}
          tabIndex={-1}
          data-stale={stale}
        >
          <Box p="sm">
            <ErrorBoundary>
              {review ? (
                <AiReviewPanel
                  key={review.id}
                  // A diff or a repository has no pull request for its points to go into.
                  pr={deferred.target ? null : deferred}
                  job={review}
                  // A pull request's review goes to kban from the review pane.
                  kbanEnabled={ai.kbanEnabled && Boolean(deferred.target)}
                  // Re-run by the same reviewer; one deleted since, or a review
                  // from before there were reviewers, asks instead.
                  onStart={() =>
                    ai.start(deferred, ai.reviewerIds.has(review.reviewerId) ? review.reviewerId : undefined)
                  }
                  onCancel={ai.cancel}
                  onRemove={ai.remove}
                  onFindingAdded={ai.findingAdded}
                  onAsk={(quote) => ai.ask(review, quote)}
                  onQuestion={(text) => ai.question(review.id, text)}
                />
              ) : deferred.target ? (
                tab === "diff" && deferred.target.baseSha ? (
                  <TargetDiff pr={deferred} reviews={deferredReviews} />
                ) : (
                  <Markdown>{deferred.body}</Markdown>
                )
              ) : tab === "description" ? (
                <PrDescription
                  pr={deferred}
                  viewer={props.viewer}
                  claude={reviews}
                  onOpenReview={(job) => props.onTabChange(reviewTab(job.reviewerId))}
                />
              ) : (
                <Body pr={deferred} reviews={deferredReviews} />
              )}
            </ErrorBoundary>
          </Box>
        </div>
      )}
    </div>
  );

  return (
    // biome-ignore lint/a11y: onFocus tracks which pane has focus; it isn't an action
    <div className="er-pane" data-focused={focused} onFocus={onFocusPane}>
      <Header {...props} pr={pr} />
      <Tabs
        value={tab}
        onChange={(v) => props.onTabChange((v as PreviewTab) ?? "description")}
        className="er-pane-tabs"
      >
        <Tabs.List>
          <Tabs.Tab value="description" leftSection={<IconFileText size={14} />}>
            Description
          </Tabs.Tab>
          {!(pr.target && !pr.target.baseSha) && (
          <Tabs.Tab
            value="diff"
            leftSection={<IconFileDiff size={14} />}
            rightSection={
              pending > 0 ? (
                <Tooltip label={`${pending} pending comment${pending === 1 ? "" : "s"}, posted with your review`}>
                  <Badge size="xs" variant="light" color="yellow" circle>
                    {pending}
                  </Badge>
                </Tooltip>
              ) : undefined
            }
          >
            Diff
          </Tabs.Tab>
          )}
          {reviews.map((r) => (
            <Tabs.Tab
              key={r.id}
              value={reviewTab(r.reviewerId)}
              leftSection={<StatusIcon job={r} />}
              rightSection={<TabVerdict job={r} headSha={pr.headSha} />}
            >
              {r.reviewerName}
            </Tabs.Tab>
          ))}
          {ai.available && (
            <ReviewerMenu
              reviewers={ai.reviewers}
              reviews={reviews}
              opened={ai.pickingFor === pr.id}
              onOpenChange={(open) => (open ? ai.start(pr) : ai.cancelPick())}
              onStart={(id) => ai.start(pr, id)}
              onShow={(id) => {
                ai.cancelPick();
                props.onTabChange(reviewTab(id));
              }}
              onManage={ai.manageReviewers}
            />
          )}
        </Tabs.List>
      </Tabs>
      {ai.t3Enabled && !pr.target && pr.headSha ? (
        <T3Review key={`${pr.id}:${pr.headSha}`} pr={pr} reviews={reviews} jobs={ai.jobs}
          rerun={(ids) => ai.followUp(pr, ids)}>
          {body}
        </T3Review>
      ) : body}
    </div>
  );
}

function Header({
  pr,
  reviewed,
  onSubmit,
  merged,
  onMerge,
  changesOpen,
  onChangesOpenChange,
  approveOpen,
  onApproveOpenChange,
  expanded,
  onToggleExpand,
  narrow,
  hideState,
  viewer,
}: Props & { pr: PullRequest }) {
  const history = isReviewed(pr) ? pr : null;
  const verdict = history ? VERDICT[history.verdict] : null;
  const state = history ? PR_STATE[merged ? "MERGED" : history.state] : null;
  const StateIcon = state?.Icon;
  // Re-reviewing makes sense while the pull request is still open; a diff or a repository has nothing to review on GitHub.
  const canReview = !pr.target && !merged && (!history || history.state === "OPEN");

  return (
    <div className="er-pane-head">
      <Group justify="space-between" wrap="nowrap" align="flex-start" gap="sm">
        <Group gap={8} wrap="nowrap" align="flex-start" style={{ minWidth: 0 }}>
          {narrow && (
            <Tooltip label="Back to the list (Esc)">
              <ActionIcon
                variant="subtle"
                color="gray"
                onClick={onToggleExpand}
                mt={1}
                aria-label="Back to the list"
              >
                <IconArrowLeft size={16} />
              </ActionIcon>
            </Tooltip>
          )}
          {verdict && (
            <Box w={78} style={{ flex: "none" }} mt={2}>
              <Badge
                color={verdict.color}
                variant="light"
                fullWidth
                style={{ textTransform: "none" }}
              >
                {verdict.label}
              </Badge>
            </Box>
          )}
          <Text fw={650} size="md" lh={1.3} lineClamp={2} style={{ minWidth: 0 }}>
            {pr.title}
          </Text>
        </Group>

        <Group gap={6} wrap="nowrap" style={{ flex: "none" }}>
          {canReview && (
            <ReviewActions
              // Keyed so a half-written comment never follows you to the next PR.
              key={pr.id}
              pr={pr}
              onSubmit={onSubmit}
              reviewed={reviewed}
              changesOpen={changesOpen}
              onChangesOpenChange={onChangesOpenChange}
              approveOpen={approveOpen}
              onApproveOpenChange={onApproveOpenChange}
              ownPr={viewer !== null && pr.author.toLowerCase() === viewer.toLowerCase()}
            />
          )}
          {canReview && <MergeButton key={`merge:${pr.id}`} pr={pr} reviewed={reviewed} onMerge={onMerge} />}
          {merged && (
            <Badge color={PR_STATE.MERGED.color} variant="light" leftSection={<PR_STATE.MERGED.Icon size={12} />}>
              {PR_STATE.MERGED.label}
            </Badge>
          )}
          <Tooltip label={history ? "Open your review on GitHub" : "Open on GitHub (g)"}>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="md"
              component="a"
              href={history?.reviewUrl ?? pr.url}
              target="_blank"
              rel="noreferrer"
              aria-label="Open on GitHub"
            >
              <IconExternalLink size={15} />
            </ActionIcon>
          </Tooltip>
          {hideState && (
            <Tooltip label={hideState.hidden ? "Back to Review (⇧H)" : "Archive (⇧H)"}>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="md"
                onClick={hideState.toggle}
                aria-label={`${hideState.hidden ? "Bring back" : "Archive"} this ${pr.target ? "review" : "pull request"}`}
              >
                {hideState.hidden ? <IconArchiveOff size={15} /> : <IconArchive size={15} />}
              </ActionIcon>
            </Tooltip>
          )}
          {!narrow && (
            <Tooltip label={expanded ? "Show the list (Esc)" : "Focus on the code (o)"}>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="md"
                onClick={onToggleExpand}
                aria-label={expanded ? "Show the list" : "Focus on the code"}
              >
                {expanded ? <IconArrowsMinimize size={15} /> : <IconArrowsMaximize size={15} />}
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </Group>

      {pr.target ? (
        <Group gap={10} wrap="wrap" mt={6} pl={narrow ? 36 : 0} style={{ rowGap: 4 }}>
          <Badge size="xs" variant="light" color="gray">
            {pr.target.kind === "diff" ? "Diff" : "Repository"}
          </Badge>
          <Anchor href={pr.url} target="_blank" size="xs" c="dimmed">
            <Group gap={4} wrap="nowrap">
              {pr.repo} · {pr.baseRef}
              <IconExternalLink size={11} />
            </Group>
          </Anchor>
          <Text size="xs" c="dimmed">
            reviewed {relativeTime(pr.updatedAt)}
          </Text>
        </Group>
      ) : (
      <Group
        gap={10}
        wrap="wrap"
        mt={6}
        pl={narrow ? 36 : 0}
        style={{ rowGap: 4 }}
      >
        <Anchor href={pr.url} target="_blank" size="xs" c="dimmed">
          <Group gap={4} wrap="nowrap">
            {pr.repo}#{pr.number}
            <IconExternalLink size={11} />
          </Group>
        </Anchor>
        <Text size="xs" c="dimmed">
          by {pr.author}
        </Text>
        {history && verdict && state && StateIcon ? (
          <>
            <Text size="xs" c="dimmed">
              {verdict.full.replace(/^You /, "you ")} {relativeTime(history.reviewedAt)}
            </Text>
            <Group gap={4} wrap="nowrap">
              <StateIcon size={13} color={`var(--mantine-color-${state.color}-6)`} />
              <Text size="xs" c="dimmed">
                {state.label}
              </Text>
            </Group>
          </>
        ) : (
          <Text size="xs" c="dimmed">
            into {pr.baseRef}
          </Text>
        )}
        <Badge size="xs" variant="default">
          {pr.changedFiles} file{pr.changedFiles === 1 ? "" : "s"}
        </Badge>
        <Text size="xs" ff="monospace" c="teal.6" fw={600}>
          +{pr.additions}
        </Text>
        <Text size="xs" ff="monospace" c="red.6" fw={600}>
          −{pr.deletions}
        </Text>
        {/* History is fetched without CI rollups (they time the query out). */}
        {!history && <CiBadge pr={pr} />}
      </Group>
      )}
    </div>
  );
}

/**
 * Every reviewer's findings, on the lines of the diff they're about. All of
 * them: each is labelled with its reviewer, and reviews of an older commit
 * than the one shown are left off (findingsOnLines).
 */
function useDiffFindings(
  pr: PullRequest,
  reviews: readonly AiReviewSummary[],
  entry: ReturnType<typeof useDiff>,
): Map<string, InlineFinding[]> {
  const reviewFindings = useReviewFindings(reviews);
  const diff = entry?.status === "ready" ? entry.data.diff : null;
  return useMemo(
    () => (diff && reviewFindings.length > 0 ? findingsOnLines(reviewFindings, diff, pr.headSha) : NO_FINDINGS),
    [diff, reviewFindings, pr.headSha],
  );
}

/** A diff's changes, to read beside its reviews: no conversation, and nothing to comment with. */
function TargetDiff({ pr, reviews }: { pr: PullRequest; reviews: readonly AiReviewSummary[] }) {
  const entry = useDiff(pr);
  const source = useFileSource(pr);
  const findings = useDiffFindings(pr, reviews, entry);
  if (!entry || entry.status === "loading") return <LoadingScene messages={DIFF_MESSAGES} />;
  if (entry.status === "error") {
    return (
      <Center h={260}>
        <Stack align="center" gap="xs" maw={460}>
          <Text size="sm" c="dimmed" ta="center">
            {entry.message}
          </Text>
          <Anchor href={pr.url} target="_blank" size="sm">
            <Group gap={4}>
              Compare on GitHub
              <IconExternalLink size={13} />
            </Group>
          </Anchor>
        </Stack>
      </Center>
    );
  }
  return (
    <DiffView
      diff={entry.data.diff}
      expandBudget={1200}
      pr={null}
      threads={NO_THREADS}
      drafts={NO_DRAFTS}
      source={source}
      findings={findings}
    />
  );
}

/** Where to read a diff's files, to show more of them: its repository at its head commit. */
function useFileSource(pr: PullRequest): FileSource | null {
  const { owner, name, headSha: sha } = pr;
  return useMemo(() => (owner && name && /^[0-9a-f]{40}$/.test(sha) ? { owner, name, sha } : null), [owner, name, sha]);
}

function Body({ pr, reviews }: { pr: PullRequest; reviews: readonly AiReviewSummary[] }) {
  const entry = useDiff(pr);
  const source = useFileSource(pr);
  const findings = useDiffFindings(pr, reviews, entry);
  const drafts = useDrafts(pr.id);
  // Nothing to submit comments with on a pull request that's merged or closed.
  const canComment = !isReviewed(pr) || pr.state === "OPEN";
  // The Description tab fetches these anyway, and sharing them means an inline
  // comment you just left shows up against its own line.
  const { entry: conversation } = useConversation(pr);
  const threads = useMemo(
    () =>
      conversation?.status === "ready"
        ? conversation.data.items.filter((item): item is DiffThreadItem => item.kind === "thread")
        : NO_THREADS,
    [conversation],
  );

  if (!entry || entry.status === "loading") return <LoadingScene messages={DIFF_MESSAGES} />;

  if (entry.status === "error") {
    return (
      <Center h={260}>
        <Stack align="center" gap="xs" maw={460}>
          <Text size="sm" c="dimmed" ta="center">
            {entry.message}
          </Text>
          <Anchor href={pr.url} target="_blank" size="sm">
            <Group gap={4}>
              Open {pr.repo}#{pr.number} on GitHub
              <IconExternalLink size={13} />
            </Group>
          </Anchor>
        </Stack>
      </Center>
    );
  }

  return (
    <DiffView
      diff={entry.data.diff}
      expandBudget={1200}
      pr={canComment ? pr : null}
      threads={threads}
      drafts={drafts}
      source={source}
      findings={findings}
    />
  );
}
