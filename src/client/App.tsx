import {
  ActionIcon,
  Badge,
  Group,
  Indicator,
  Tabs,
  Text,
  Title,
  Tooltip,
  useMantineColorScheme,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import {
  IconActivity,
  IconArchive,
  IconGitPullRequest,
  IconHistory,
  IconInbox,
  IconClipboardText,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconPlus,
  IconSettings,
  IconUser,
} from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { describeTarget, isActive, prKey, reviewKey, type AiReviewSummary } from "../shared/aiReview.ts";
import { inReviewerOrder } from "../shared/reviewerOrder.ts";
import { leadingEmoji, startsWithPositiveEmoji } from "../shared/approval.ts";
import { matchesQuery, parseQuery, upsertToken } from "../shared/filter.ts";
import { MERGE_LABEL, type MergeMethod } from "../shared/merge.ts";
import type { PullRequest, ReviewEvent, ReviewVerdict } from "../shared/types.ts";
import { EVENT_LABEL, mergePullRequest, submitReview } from "./api.ts";
import { type UpdateCi, UpdateCiContext } from "./ciUpdates.ts";
import { notifyDesktop, useDesktopCommands, useNotificationClicks } from "./desktop.ts";
import { getDrafts, removeDrafts, reviewCommit } from "./drafts.ts";
import { ListFilter, type SortKey } from "./components/ListFilter.tsx";
import { NewReviewDialog } from "./components/NewReviewDialog.tsx";
import { PreviewPane, type AiControls, type PreviewTab } from "./components/PreviewPane.tsx";
import { QueueList } from "./components/QueueList.tsx";
import { ReviewerLooksContext } from "./components/ReviewerIcon.tsx";
import { ChatPane, type ChatRequest } from "./components/ChatPane.tsx";
import { InFlightPage } from "./components/InFlightPage.tsx";
import { ReviewPane } from "./components/ReviewPane.tsx";
import { ReviewedList } from "./components/ReviewedList.tsx";
import { SettingsPage, type SettingsSection } from "./components/SettingsPage.tsx";
import { ReviewPaneHandle, SplitView, type SplitMode } from "./components/SplitView.tsx";
import { requestDiff } from "./hooks/diffStore.ts";
import { useAskedPulls } from "./hooks/useAskedPulls.ts";
import { useLocalReviews } from "./hooks/useLocalReviews.ts";
import { useReviewed } from "./hooks/useReviewed.ts";
import { useMine } from "./hooks/useMine.ts";
import { useReviewers } from "./hooks/useReviewers.ts";
import { useReviews } from "./hooks/useReviews.ts";
import { useSettings } from "./hooks/useSettings.ts";
import { useHidden } from "./hooks/useHidden.ts";
import { usePersistentState } from "./hooks/usePersistentState.ts";
import { invalidateConversation } from "./hooks/useConversation.ts";
import { isHidden, neighbourAfterRemoving, splitHidden } from "./hidden.ts";
import { actionForKey, type Pane } from "./keymap.ts";
import { anyString, KEYS, oneOf } from "./persisted.ts";
import { parsePreviewTab, resolveTab, reviewTab, tabOrder } from "./previewTabs.ts";
import { isReviewed, PR_STATE } from "./reviewMeta.ts";
import { rowKey, rowName, targetRows } from "./reviewRows.ts";
import { clearReRequested, EVENT_COLOR, locksReview, reviewEvents, type SessionReviews } from "./sessionReviews.ts";

type Tab = "queue" | "reviewed" | "hidden" | "mine";
type VerdictFilter = ReviewVerdict | "all";

const parseTab = oneOf<Tab>("queue", "reviewed", "hidden", "mine");
const parseSort = oneOf<SortKey>("quickest", "newest", "oldest");
const parseVerdict = oneOf<VerdictFilter>(
  "all",
  "APPROVED",
  "CHANGES_REQUESTED",
  "COMMENTED",
  "DISMISSED",
  "PENDING",
);

/** Sort key that puts the quickest wins first. */
function reviewCost(pr: PullRequest): number {
  return pr.additions + pr.deletions + pr.changedFiles * 12;
}

/** The queue's filter and sort, for any list of open pull requests. */
function filterAndSort(
  prs: PullRequest[],
  parsed: ReturnType<typeof parseQuery>,
  sort: SortKey,
  reviewed: Record<string, ReviewEvent>,
  aiReviewed: ReadonlySet<string>,
): PullRequest[] {
  const filtered = prs.filter((pr) =>
    matchesQuery(
      {
        title: pr.title,
        repo: pr.repo,
        author: pr.author,
        number: pr.number,
        isDraft: pr.isDraft,
        ciFailed: pr.ci.failed,
        reviewedByMe: reviewed[pr.id] === "APPROVE",
        aiReviewed: aiReviewed.has(rowKey(pr)),
      },
      parsed,
    ),
  );
  const sorted = [...filtered];
  if (sort === "quickest") sorted.sort((a, b) => reviewCost(a) - reviewCost(b));
  else if (sort === "newest") sorted.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  else sorted.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  return sorted;
}

export function App() {
  // The list, its filter and sort, and the tab over a pull request are kept
  // between launches; the selection and the open panes start afresh.
  const [tab, setTab] = usePersistentState<Tab>(KEYS.tab, "queue", parseTab);
  const { settings, update, reset } = useSettings();
  const { data, kept, loading, error, refresh, updateCi: updateQueueCi } = useReviews(settings);
  // The history hook only fetches once its tab has been opened.
  const history = useReviewed(tab === "reviewed");
  const mine = useMine(tab === "mine");
  const { toggleColorScheme } = useMantineColorScheme();
  const narrow = useMediaQuery("(max-width: 900px)");
  const { hidden, setHiddenFor, unhideAskedAgain } = useHidden();

  const [query, setQuery] = usePersistentState(KEYS.query, "", anyString);
  const [mineQuery, setMineQuery] = usePersistentState(KEYS.mineQuery, "", anyString);
  const [sort, setSort] = usePersistentState<SortKey>(KEYS.sort, "quickest", parseSort);
  const [historyQuery, setHistoryQuery] = usePersistentState(KEYS.historyQuery, "", anyString);
  const [verdict, setVerdict] = usePersistentState<VerdictFilter>(KEYS.verdict, "all", parseVerdict);

  // Selection is tracked by id, per tab, so filtering or re-sorting never
  // swaps out the pull request you are reading.
  const [queueSelected, setQueueSelected] = useState<string | null>(null);
  const [historySelected, setHistorySelected] = useState<string | null>(null);
  const [hiddenSelected, setHiddenSelected] = useState<string | null>(null);
  const [mineSelected, setMineSelected] = useState<string | null>(null);

  /** Focus mode: the list is hidden and the preview takes the full width. */
  const [expanded, setExpanded] = useState(false);
  // Description first, as on GitHub; whichever tab you pick sticks as you move.
  const [previewTab, setPreviewTab] = usePersistentState<PreviewTab>(KEYS.previewTab, "description", parsePreviewTab);
  // Which pull request each box is open for. "Open" is derived from the
  // selection below, so moving to another PR closes them.
  const [changesFor, setChangesFor] = useState<string | null>(null);
  const [approveFor, setApproveFor] = useState<string | null>(null);
  /** Which pane has the keyboard: `a` and `d` move it. */
  const [focusedPane, setFocusedPane] = useState<Pane>("list");
  /** Settings, or the reviews in progress, as a page in place of the lists; and Settings' section. */
  const [page, setPage] = useState<"settings" | "inFlight" | null>(null);
  /** New review: any pull request, diff or repository, for Claude to review. */
  const [newReviewOpen, setNewReviewOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("queue");
  const openSettings = useCallback((section?: SettingsSection) => {
    if (section) setSettingsSection(section);
    setPage("settings");
  }, []);
  /**
   * The third pane: the review you're putting together, or a chat with
   * Claude about one of its reviews — one at a time.
   */
  const [side, setSide] = useState<"review" | ChatRequest | null>(null);
  const reviewPaneOpen = side === "review";
  const asks = useRef(0);
  /** The pull request whose reviewers are being chosen. */
  const [pickFor, setPickFor] = useState<PullRequest | null>(null);
  const [sessionReviews, setSessionReviews] = useState<SessionReviews>({});
  const reviewed = useMemo(() => reviewEvents(sessionReviews), [sessionReviews]);
  /** Merged from here: their rows stay until a refresh, with nothing left to do on them. */
  const [merged, setMerged] = useState<ReadonlySet<string>>(new Set());
  // A pull request back in a queue fetched after your review was re-requested: unlock it.
  useEffect(() => {
    if (data) setSessionReviews((prev) => clearReRequested(prev, data));
  }, [data]);

  const searchRef = useRef<HTMLInputElement>(null);
  const previewScrollRef = useRef<HTMLDivElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  // Read inside handleSubmit without making it unstable (rows are memoised).
  const historyRef = useRef(history);
  historyRef.current = history;

  /* ---------------------------------------------------------------------- */
  /* Local Claude reviews                                                    */
  /* ---------------------------------------------------------------------- */

  // Read from the notification's Open button, which outlives this render.
  /** Shows a review's pull request on its Claude tab; false if that PR isn't loaded. */
  const openRef = useRef<(job: AiReviewSummary) => boolean>(() => false);

  const ai = useLocalReviews((job) => {
    const ok = job.status === "done";
    const title = ok
      ? `${job.reviewerName} finished reviewing ${describeTarget(job)}`
      : `${job.reviewerName}'s review of ${describeTarget(job)} ${job.status === "failed" ? "failed" : "stopped"}`;
    // In the background, macOS says so too. Not for a review you cancelled.
    if (job.status !== "cancelled") notifyDesktop({ id: job.id, title, body: job.title });
    notifications.show({
      color: ok ? "teal" : job.status === "failed" ? "red" : "gray",
      title,
      message: (
        <Text
          size="xs"
          c="dimmed"
          td="underline"
          style={{ cursor: "pointer" }}
          onClick={() => openRef.current(job)}
        >
          {job.title} — open
        </Text>
      ),
      autoClose: ok ? 8000 : 10000,
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Lists                                                                  */
  /* ---------------------------------------------------------------------- */

  // The queue is everything GitHub says needs you, the pull requests you asked
  // Claude to review by number, and then the diffs and repositories you asked
  // it to review — a list of reviews, not only of review requests — minus what
  // you've archived.
  // A background fetch leaves rows that left GitHub's queue in place until you
  // refresh (`kept`), so the one you're reading doesn't vanish.
  const requested = useMemo(() => [...(data?.pullRequests ?? []), ...kept], [data, kept]);
  const requestedKeys = useMemo(() => new Set(requested.map(prKey)), [requested]);
  const { pullRequests: askedPulls, updateCi: updateAskedCi } = useAskedPulls(ai.jobs, requestedKeys);
  const updateCi = useCallback<UpdateCi>(
    (pr, ci) => {
      updateQueueCi(pr, ci);
      updateAskedCi(pr, ci);
      mine.updateCi(pr, ci);
    },
    [updateQueueCi, updateAskedCi, mine.updateCi],
  );
  const allPrs = useMemo(() => [...requested, ...askedPulls], [requested, askedPulls]);
  const targets = useMemo(() => targetRows(ai.jobs), [ai.jobs]);
  const { shown: prs, hidden: hiddenPrs } = useMemo(
    () => splitHidden(targets.length > 0 ? [...allPrs, ...targets] : allPrs, hidden),
    [allPrs, targets, hidden],
  );
  // Something you archived that's asked about again since — a pull request
  // whose review was requested again, a diff Claude is reviewing again: back in Review.
  useEffect(() => {
    if (data || targets.length > 0) unhideAskedAgain([...(data?.pullRequests ?? []), ...targets]);
  }, [data, targets, unhideAskedAgain]);
  const parsed = useMemo(() => parseQuery(query), [query]);
  /** Rows a Claude review has finished for, by rowKey: what `is:ai-reviewed` keeps. */
  const aiReviewed = useMemo(
    () => new Set(ai.jobs.filter((job) => job.status === "done").map(reviewKey)),
    [ai.jobs],
  );

  const hideDrafts = settings.hideDrafts;
  /** Review's rows, less drafts while the list's toggle hides them. */
  const queuePrs = useMemo(() => (hideDrafts ? prs.filter((pr) => !pr.isDraft) : prs), [prs, hideDrafts]);
  const visible = useMemo(
    () => filterAndSort(queuePrs, parsed, sort, reviewed, aiReviewed),
    [queuePrs, parsed, sort, reviewed, aiReviewed],
  );
  const visibleMine = useMemo(
    () => filterAndSort(mine.pullRequests, parseQuery(mineQuery), sort, reviewed, aiReviewed),
    [mine.pullRequests, mineQuery, sort, reviewed, aiReviewed],
  );
  const visibleHistory = useMemo(() => {
    const parsedHistory = parseQuery(historyQuery);
    return history.pullRequests.filter((pr) => {
      if (verdict !== "all" && pr.verdict !== verdict) return false;
      return matchesQuery(
        {
          title: pr.title,
          repo: pr.repo,
          author: pr.author,
          number: pr.number,
          isDraft: pr.isDraft,
          ciFailed: pr.ci.failed,
            reviewedByMe: true,
          aiReviewed: aiReviewed.has(rowKey(pr)),
        },
        parsedHistory,
      );
    });
  }, [history.pullRequests, historyQuery, verdict, aiReviewed]);

  const verdictCounts = useMemo(() => {
    const tally = new Map<ReviewVerdict, number>();
    for (const pr of history.pullRequests) tally.set(pr.verdict, (tally.get(pr.verdict) ?? 0) + 1);
    return tally;
  }, [history.pullRequests]);

  /* ---------------------------------------------------------------------- */
  /* Selection                                                              */
  /* ---------------------------------------------------------------------- */

  const list: PullRequest[] =
    tab === "queue" ? visible : tab === "hidden" ? hiddenPrs : tab === "mine" ? visibleMine : visibleHistory;
  const selectedId = {
    queue: queueSelected,
    reviewed: historySelected,
    hidden: hiddenSelected,
    mine: mineSelected,
  }[tab];
  const setSelectedId = {
    queue: setQueueSelected,
    reviewed: setHistorySelected,
    hidden: setHiddenSelected,
    mine: setMineSelected,
  }[tab];

  // Who you are: either list says. Your own pull requests can't be approved.
  const viewer = data?.viewer ?? mine.data?.viewer ?? null;
  const isOwn = useCallback(
    (pr: PullRequest) => viewer !== null && pr.author.toLowerCase() === viewer.toLowerCase(),
    [viewer],
  );

  // Fall back to the top of the list when nothing is selected yet, or when the
  // selection has been filtered out — clearing the filter brings it back.
  const foundIndex = list.findIndex((pr) => pr.id === selectedId);
  const index = foundIndex >= 0 ? foundIndex : list.length > 0 ? 0 : -1;
  const selected = index >= 0 ? (list[index] ?? null) : null;
  const selectedKey = selected?.id ?? null;

  // A pull request that has been merged or closed can't be reviewed again.
  // A diff or a repository has no pull request to approve, comment on or hide.
  const canReviewSelected =
    selected !== null &&
    !selected.target &&
    !merged.has(selected.id) &&
    (!isReviewed(selected) || selected.state === "OPEN");

  const changesOpen = changesFor !== null && changesFor === selectedKey;
  const approveOpen = approveFor !== null && approveFor === selectedKey;
  const setChangesOpen = useCallback(
    (open: boolean) => setChangesFor(open ? selectedKey : null),
    [selectedKey],
  );
  const setApproveOpen = useCallback(
    (open: boolean) => setApproveFor(open ? selectedKey : null),
    [selectedKey],
  );

  const select = useCallback(
    (pr: PullRequest) => {
      setSelectedId(pr.id);
      // On a narrow screen the list and preview can't share the width.
      if (narrow) setExpanded(true);
    },
    [setSelectedId, narrow],
  );

  /** Step one of approving: select the PR and open its confirmation. */
  const askApprove = useCallback(
    (pr: PullRequest) => {
      setSelectedId(pr.id);
      setChangesFor(null);
      setApproveFor(pr.id);
      if (narrow) setExpanded(true);
    },
    [setSelectedId, narrow],
  );

  /** Whether a row may be approved: an open pull request, not yours, not approved or changed already. */
  const canApprove = useCallback(
    (pr: PullRequest) =>
      !pr.target &&
      !merged.has(pr.id) &&
      (!isReviewed(pr) || pr.state === "OPEN") &&
      !locksReview(reviewed[pr.id]) &&
      !isOwn(pr),
    [reviewed, merged, isOwn],
  );
  const listApprove = useMemo(() => ({ can: canApprove, ask: askApprove }), [canApprove, askApprove]);

  /**
   * Archive a row out of Review — a pull request, or Claude's reviews of a diff
   * or a repository — or bring it back from Archive. The
   * selection moves to its neighbour first, so you keep your place — and the
   * notification can put everything back.
   */
  const toggleHidden = useCallback(
    (pr: PullRequest) => {
      const willHide = !isHidden(hidden, pr);
      const reselect = setSelectedId;
      if (pr.id === selectedKey) reselect(neighbourAfterRemoving(list, pr.id));
      setHiddenFor(pr, willHide);

      const id = `hide:${pr.id}`;
      notifications.show({
        id,
        color: "gray",
        title: `${willHide ? "Archived" : "Back in Review"} · ${rowName(pr)}`,
        message: (
          <Text
            size="xs"
            c="dimmed"
            td="underline"
            style={{ cursor: "pointer" }}
            onClick={() => {
              setHiddenFor(pr, !willHide);
              reselect(pr.id);
              notifications.hide(id);
            }}
          >
            Undo
          </Text>
        ),
        autoClose: 5000,
      });
    },
    [hidden, list, selectedKey, setSelectedId, setHiddenFor],
  );

  /** The review the chat is about — only while its pull request is the one on screen. */
  const chatJob =
    side !== null && typeof side === "object" && selected
      ? ai.jobs.find((job) => job.id === side.jobId && reviewKey(job) === rowKey(selected))
      : undefined;
  // Moving on to another pull request, or deleting the review, closes it.
  const chatOrphaned = side !== null && typeof side === "object" && !chatJob;
  useEffect(() => {
    if (chatOrphaned) setSide(null);
  }, [chatOrphaned]);

  const openAiReview = useCallback(
    (pr: PullRequest, reviewerId: string) => {
      select(pr);
      setPreviewTab(reviewTab(reviewerId));
    },
    [select, setPreviewTab],
  );

  // Clicking a macOS notification opens the review it was about — once the
  // reviews have loaded, if the click is what reopened the window.
  const [openOnLoad, setOpenOnLoad] = useState<string | null>(null);
  useNotificationClicks(setOpenOnLoad);
  // Tried again as each list arrives: the review can land before its PR.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the lists are what openRef searches
  useEffect(() => {
    const job = openOnLoad ? ai.jobs.find((j) => j.id === openOnLoad) : undefined;
    if (job && openRef.current(job)) setOpenOnLoad(null);
  }, [openOnLoad, ai.jobs, prs, mine.data, history.pullRequests]);

  const reviewers = useReviewers(ai.supported);

  const reviewerIds = useMemo(() => new Set(reviewers.reviewers.map((r) => r.id)), [reviewers.reviewers]);
  // Each pull request's reviews — its tabs, the badges on its row — in your
  // order of reviewers, as set in Settings.
  const reviewsByPr = useMemo(() => {
    const order = reviewers.reviewers.map((r) => r.id);
    const sorted = new Map<string, AiReviewSummary[]>();
    for (const [key, list] of ai.reviewsByPr) {
      sorted.set(key, inReviewerOrder(list, order, (j) => ({ id: j.reviewerId, name: j.reviewerName })));
    }
    return sorted;
  }, [ai.reviewsByPr, reviewers.reviewers]);

  /**
   * Starts reviewers on a row: a pull request; one asked for by number, which
   * stays a row of its own; or a diff or a repository, of the same commits.
   */
  const startOn = useCallback(
    async (pr: PullRequest, reviewers: string[]): Promise<void> => {
      const repo = { owner: pr.owner, name: pr.name, reviewers };
      if (pr.target?.kind === "diff") {
        await ai.startTarget({ ...repo, kind: "diff", base: pr.target.baseSha ?? "", head: pr.headSha });
      } else if (pr.target?.kind === "repo") {
        await ai.startTarget({ ...repo, kind: "repo", head: pr.headSha });
      } else if (askedPulls.some((asked) => asked.id === pr.id)) {
        await ai.startTarget({ ...repo, kind: "pr", number: pr.number, adhoc: true });
      } else {
        await ai.start(pr, reviewers);
      }
    },
    [ai.start, ai.startTarget, askedPulls],
  );

  const runAiReview = useCallback(
    (pr: PullRequest, reviewerId: string) => {
      setPickFor(null);
      openAiReview(pr, reviewerId);
      startOn(pr, [reviewerId]).catch((err: unknown) =>
        notifications.show({
          color: "red",
          title: "Couldn't start the review",
          message: err instanceof Error ? err.message : String(err),
          autoClose: 8000,
        }),
      );
    },
    [openAiReview, startOn],
  );

  /** With no reviewer named: open the + over the pull request, to choose one. */
  const startAiReview = useCallback(
    (pr: PullRequest, reviewerId?: string) => {
      if (reviewerId !== undefined) {
        runAiReview(pr, reviewerId);
        return;
      }
      select(pr);
      setPickFor(pr);
      // The files may have been edited elsewhere since they were read.
      void reviewers.refresh().catch(() => {});
    },
    [runAiReview, select, reviewers.refresh],
  );

  // Wherever its row is: the lists hold every review, of a pull request or not.
  openRef.current = (job) => openInLists(job);

  /** The list a pull request's review is in, and its row there; undefined when none has it. */
  const findInLists = (job: AiReviewSummary): { where: Tab; target: PullRequest } | undefined => {
    const key = reviewKey(job);
    const inQueue = prs.find((pr) => rowKey(pr) === key);
    const inHidden = hiddenPrs.find((pr) => rowKey(pr) === key);
    const inHistory = history.pullRequests.find((pr) => rowKey(pr) === key);
    const inMine = mine.pullRequests.find((pr) => rowKey(pr) === key);
    const target = inQueue ?? inHidden ?? inMine ?? inHistory;
    if (!target) return undefined;
    return { where: inQueue ? "queue" : inHidden ? "hidden" : inMine ? "mine" : "reviewed", target };
  };

  const openInLists = (job: AiReviewSummary) => {
    const found = findInLists(job);
    if (!found) return false;
    const { where, target } = found;
    setTab(where);
    ({
      queue: setQueueSelected,
      reviewed: setHistorySelected,
      hidden: setHiddenSelected,
      mine: setMineSelected,
    })[where](
      target.id,
    );
    setPreviewTab(reviewTab(job.reviewerId));
    setExpanded(narrow);
    setPage(null);
    return true;
  };

  const inFlightCount = useMemo(() => ai.jobs.filter((j) => isActive(j.status)).length, [ai.jobs]);

  /** From a card on the in-progress page: its pull request, open on that review — or GitHub, if no list has it. */
  const openInFlight = (job: AiReviewSummary) => {
    if (!openRef.current(job)) {
      window.open(`https://github.com/${job.owner}/${job.name}/pull/${job.number}`, "_blank", "noreferrer");
      return;
    }
    setPage(null);
  };

  const aiControls = useMemo<AiControls>(
    () => ({
      available: ai.available,
      t3Enabled: ai.t3Enabled,
      jobs: ai.jobs,
      followUp: async (pr, ids) => {
        await ai.start(pr, ids, { t3Head: pr.headSha, adhoc: askedPulls.some((asked) => asked.id === pr.id) });
      },
      reviewsByPr,
      reviewerIds,
      start: startAiReview,
      cancel: (id) => void ai.cancel(id).catch(() => {}),
      remove: (id) => void ai.remove(id).catch(() => {}),
      findingAdded: () => setSide("review"),
      ask: (job, quote) => setSide({ jobId: job.id, quote: quote ?? null, n: ++asks.current }),
      question: ai.question,
      pickingFor: pickFor?.id ?? null,
      reviewers: reviewers.reviewers,
      cancelPick: () => setPickFor(null),
      manageReviewers: () => {
        setPickFor(null);
        openSettings("reviewers");
      },
    }),
    [ai.available, ai.t3Enabled, ai.jobs, ai.start, askedPulls, reviewsByPr, reviewerIds, startAiReview, ai.cancel, ai.remove, ai.question, pickFor, reviewers.reviewers, openSettings],
  );

  /** From a row's context menu: start it where it is, without opening it. */
  const quickStart = useCallback(
    (pr: PullRequest, reviewerId: string) => {
      startOn(pr, [reviewerId]).catch((err: unknown) =>
        notifications.show({
          color: "red",
          title: "Couldn't start the review",
          message: err instanceof Error ? err.message : String(err),
          autoClose: 8000,
        }),
      );
    },
    [startOn],
  );

  const queueAi = useMemo(
    () =>
      ai.available
        ? { byPr: ai.byPr, reviewsByPr, reviewers: reviewers.reviewers, start: quickStart }
        : undefined,
    [ai.available, ai.byPr, reviewsByPr, reviewers.reviewers, quickStart],
  );

  // Fetch the open pull request's diff, and only that one. Again after a
  // refresh, which brings a new object and may have dropped the old diff;
  // a diff already here or on its way isn't fetched twice.
  useEffect(() => {
    if (selected) requestDiff(selected);
  }, [selected]);

  // Moving to another pull request closes its boxes for good, rather than
  // leaving them to reappear when you come back to it.
  useEffect(() => {
    setChangesFor((id) => (id === selectedKey ? id : null));
    setApproveFor((id) => (id === selectedKey ? id : null));
    setPickFor((pr) => (pr?.id === selectedKey ? pr : null));
  }, [selectedKey]);

  // Keep DOM focus in the focused pane, so the browser's own scrolling keys
  // (Space, Page Up/Down, Home/End) work there. Only steps in when focus has
  // been lost or sits in the other pane — it never pulls focus out of a box.
  // The extra dependencies are the layout changes that can strand focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run on layout changes, not just on reads
  useEffect(() => {
    const el = focusedPane === "list" ? listScrollRef.current : previewScrollRef.current;
    const other = focusedPane === "list" ? previewScrollRef.current : listScrollRef.current;
    const active = document.activeElement;
    const lost = !active || active === document.body;
    if (el && (lost || (other?.contains(active) ?? false))) el.focus({ preventScroll: true });
  }, [focusedPane, expanded, narrow, approveOpen, changesOpen, page]);

  // Keep the selected row visible when moving by keyboard — and after the
  // list is swapped (tab) or shown again (expanded).
  // biome-ignore lint/correctness/useExhaustiveDependencies: tab and expanded re-show the list
  useEffect(() => {
    if (!selectedKey) return;
    document
      .querySelector<HTMLElement>(`[data-row-id="${CSS.escape(selectedKey)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedKey, tab, expanded]);

  const filterByAuthor = useCallback(
    (login: string) => {
      const apply = (q: string) => upsertToken(q, "author", login.toLowerCase());
      if (tab === "reviewed") setHistoryQuery(apply);
      else if (tab === "mine") setMineQuery(apply);
      else {
        setQuery(apply);
        // Hidden has no filter bar; show that author's pull requests in the queue.
        if (tab === "hidden") setTab("queue");
      }
    },
    [tab, setHistoryQuery, setMineQuery, setQuery, setTab],
  );

  /** Refresh whatever list is showing. Archive is made from the queue. */
  const refreshTab = useCallback(() => {
    if (tab === "reviewed") history.refresh();
    else if (tab === "mine") void mine.refresh();
    else void refresh();
  }, [tab, history.refresh, mine.refresh, refresh]);

  /* ---------------------------------------------------------------------- */
  /* Review submission — shared by the buttons and the keyboard shortcuts    */
  /* ---------------------------------------------------------------------- */

  const handleSubmit = useCallback(async (pr: PullRequest, event: ReviewEvent, body?: string) => {
    // Your comments on the code go up inside this review, all together.
    const drafts = getDrafts(pr.id);
    try {
      const { commitId, error } = reviewCommit(drafts);
      if (error) throw new Error(error);
      const result = await submitReview({
        owner: pr.owner,
        name: pr.name,
        number: pr.number,
        event,
        body,
        ...(commitId && drafts.length > 0
          ? {
              commitId,
              comments: drafts.map((d) => ({
                path: d.path,
                line: d.line,
                ...(d.startLine !== undefined ? { startLine: d.startLine } : {}),
                side: d.side,
                body: d.body,
              })),
            }
          : {}),
      });
      // Only the ones that went up: a comment added while this was posting stays a draft.
      if (drafts.length > 0) removeDrafts(pr.id, drafts.map((d) => d.id));
      setSessionReviews((prev) => ({ ...prev, [pr.id]: { event, at: Date.now() } }));
      // Your review is now part of the conversation; fetch it fresh.
      invalidateConversation(pr.id);
      // If the history tab has been opened, it now has a new first entry.
      if (historyRef.current.pullRequests.length > 0) historyRef.current.refresh();
      notifications.show({
        color: EVENT_COLOR[event],
        title: `${event === "APPROVE" && startsWithPositiveEmoji(body) ? `${leadingEmoji(body)} ` : ""}${EVENT_LABEL[event]} · ${pr.repo}#${pr.number}${
          drafts.length > 0 ? ` · ${drafts.length} comment${drafts.length === 1 ? "" : "s"}` : ""
        }`,
        message: (
          <Text
            component="a"
            href={result.url || pr.url}
            target="_blank"
            size="xs"
            c="dimmed"
            td="underline"
          >
            View on GitHub
          </Text>
        ),
        autoClose: 4000,
      });
    } catch (err) {
      notifications.show({
        color: "red",
        title: "Review failed",
        message: err instanceof Error ? err.message : "Unknown error",
        autoClose: 7000,
      });
      throw err;
    }
  }, []);

  const handleMerge = useCallback(async (pr: PullRequest, method: MergeMethod) => {
    try {
      await mergePullRequest({ owner: pr.owner, name: pr.name, number: pr.number, method, headSha: pr.headSha });
    } catch (err) {
      notifications.show({
        color: "red",
        title: "Merge failed",
        message: err instanceof Error ? err.message : "Unknown error",
        autoClose: 7000,
      });
      throw err;
    }
    setMerged((prev) => new Set(prev).add(pr.id));
    if (historyRef.current.pullRequests.length > 0) historyRef.current.refresh();
    notifications.show({
      color: PR_STATE.MERGED.color,
      title: `Merged · ${pr.repo}#${pr.number}`,
      message: (
        <Text component="a" href={pr.url} target="_blank" size="xs" c="dimmed" td="underline">
          {MERGE_LABEL[method].short} into {pr.baseRef} — view on GitHub
        </Text>
      ),
      autoClose: 4000,
    });
  }, []);

  /* ---------------------------------------------------------------------- */
  /* Keyboard                                                               */
  /* ---------------------------------------------------------------------- */

  useEffect(() => {
    function move(delta: number) {
      if (list.length === 0) return;
      // Derive from the previous selection, not from `index` in this closure:
      // key repeats can arrive before React re-subscribes this handler, and
      // every one of them would then read the same stale index and the list
      // would move one row instead of twelve.
      setSelectedId((prevId) => {
        const found = list.findIndex((pr) => pr.id === prevId);
        const from = Math.max(found, 0);
        const next = list[Math.min(Math.max(from + delta, 0), list.length - 1)];
        return next?.id ?? prevId;
      });
    }

    function onKeyDown(e: KeyboardEvent) {
      // The pages have keys of their own.
      if (page) return;
      const target = e.target as HTMLElement | null;
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable === true;
      // Enter on a focused button or link should press it, not approve.
      const onControl = target?.closest("button, a[href]") != null;

      if (e.key === "Escape") {
        if (typing) {
          target?.blur();
          return;
        }
        if (changesOpen || approveOpen) {
          setChangesFor(null);
          setApproveFor(null);
          return;
        }
        if (expanded) setExpanded(false);
        return;
      }

      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      // While a box or dialog is up, let it own the keyboard.
      if (changesOpen || approveOpen) return;

      const action = actionForKey(e.key, e.repeat);
      if (!action || (action.type === "approve" && onControl)) return;
      e.preventDefault();

      switch (action.type) {
        case "move":
          move(action.delta);
          return;
        case "focusPane":
          // The list is hidden in focus mode and in a narrow screen's detail
          // view, so focusing it means showing it — and the reverse.
          if (action.pane === "list") setExpanded(false);
          else if (narrow) setExpanded(true);
          setFocusedPane(action.pane);
          return;
        case "scrollPreview":
          previewScrollRef.current?.scrollBy({ top: action.direction * 80 });
          return;
        case "cycleTab": {
          const reviews = (ai.available && selected && reviewsByPr.get(rowKey(selected))) || [];
          // A whole repository has no diff.
          const tabs = tabOrder(reviews).filter((t) => t !== "diff" || !selected?.target || selected.target.baseSha);
          setPreviewTab((t) => {
            const i = Math.max(tabs.indexOf(resolveTab(t, reviews).tab), 0);
            return tabs[(i + action.direction + tabs.length) % tabs.length] ?? "diff";
          });
          return;
        }
        case "approve":
          // Step one only: this opens the confirmation. Confirming is a
          // second, separate Enter (or click) in the box it opens.
          if (selected && canReviewSelected && !locksReview(reviewed[selected.id]) && !isOwn(selected)) askApprove(selected);
          return;
        case "requestChanges":
          if (selected && canReviewSelected && !locksReview(reviewed[selected.id])) {
            // The comment box lives in the preview, so it has to be showing.
            if (narrow) setExpanded(true);
            setApproveFor(null);
            setChangesFor(selected.id);
          }
          return;
        case "claude": {
          // Flip between Claude's review and the diff — or, with none yet,
          // choose a reviewer from the +.
          if (!ai.available || !selected) return;
          const job = ai.byPr.get(rowKey(selected));
          if (!job) startAiReview(selected);
          else {
            const back = selected.target && !selected.target.baseSha ? "description" : "diff";
            setPreviewTab((t) => (t.startsWith("review:") ? back : reviewTab(job.reviewerId)));
          }
          if (narrow) setExpanded(true);
          return;
        }
        case "toggleFocusMode":
          if (selected) setExpanded((x) => !x);
          return;
        case "openGitHub":
          if (selected) window.open(selected.url, "_blank", "noreferrer");
          return;
        case "switchList":
          setTab(action.tab);
          return;
        case "search":
          if (expanded) setExpanded(false);
          searchRef.current?.focus();
          return;
        case "settings":
          setPage("settings");
          return;
        case "theme":
          toggleColorScheme();
          return;
        case "refresh":
          refreshTab();
          return;
        case "toggleHidden":
          // Only Review and Archive hold rows to archive or bring back.
          if (selected && (tab === "queue" || tab === "hidden")) toggleHidden(selected);
          return;
        case "help":
          openSettings("shortcuts");
          return;
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    list,
    selected,
    setSelectedId,
    tab,
    canReviewSelected,
    narrow,
    expanded,
    changesOpen,
    approveOpen,
    page,
    reviewed,
    refreshTab,
    isOwn,
    toggleColorScheme,
    ai.available,
    ai.byPr,
    reviewsByPr,
    startAiReview,
    askApprove,
    toggleHidden,
    openSettings,
    setPreviewTab,
    setTab,
  ]);

  // The desktop app's menus: the same actions as ",", Shift+R and "?".
  useDesktopCommands((name) => {
    switch (name) {
      case "settings":
        setPage("settings");
        return;
      case "refresh":
        refreshTab();
        return;
      case "help":
        openSettings("shortcuts");
        return;
      case "reviewers":
        if (ai.supported) openSettings("reviewers");
        return;
    }
  });

  /* ---------------------------------------------------------------------- */

  const mode: SplitMode = expanded ? "preview" : narrow ? "list" : "split";

  // Archive is made from the queue, so its tab refreshes that.
  const listRefresh = {
    onRefresh: refreshTab,
    loading: tab === "reviewed" ? history.loading : tab === "mine" ? mine.loading : loading,
  };

  const listFilter =
    tab === "hidden" ? (
      <ListFilter
        query=""
        onQueryChange={() => {}}
        placeholder=""
        inputRef={searchRef}
        refresh={listRefresh}
        note="Archived pull requests and reviews stay out of Review until you bring them back — ⇧H, or the button on a row."
      />
    ) : tab === "reviewed" ? (
      <ListFilter
        query={historyQuery}
        onQueryChange={setHistoryQuery}
        placeholder="Search your reviews"
        inputRef={searchRef}
        refresh={listRefresh}
        aiFilter={ai.available}
        segments={{
          value: verdict,
          onChange: (v) => setVerdict(v as VerdictFilter),
          data: [
            { label: `All ${history.pullRequests.length}`, value: "all" },
            { label: `Approved ${verdictCounts.get("APPROVED") ?? 0}`, value: "APPROVED" },
            { label: `Changes ${verdictCounts.get("CHANGES_REQUESTED") ?? 0}`, value: "CHANGES_REQUESTED" },
            { label: `Comment ${verdictCounts.get("COMMENTED") ?? 0}`, value: "COMMENTED" },
          ],
        }}
      />
    ) : tab === "mine" ? (
      <ListFilter
        query={mineQuery}
        onQueryChange={setMineQuery}
        placeholder="Search your pull requests"
        inputRef={searchRef}
        refresh={listRefresh}
        aiFilter={ai.available}
        sort={sort}
        onSortChange={setSort}
      />
    ) : (
      <ListFilter
        query={query}
        onQueryChange={setQuery}
        placeholder="Search title, repo, author, number…"
        inputRef={searchRef}
        refresh={listRefresh}
        aiFilter={ai.available}
        drafts={
          tab === "queue"
            ? { hidden: hideDrafts, onToggle: () => update({ ...settings, hideDrafts: !hideDrafts }) }
            : undefined
        }
        sort={sort}
        onSortChange={setSort}
      />
    );

  const listPane = tab === "mine" ? (
    <QueueList
      variant="mine"
      rows={visibleMine}
      total={mine.pullRequests.length}
      loaded={mine.data !== null}
      loading={mine.loading}
      error={mine.error}
      fetchedAt={mine.data?.fetchedAt ?? null}
      selectedId={selectedKey}
      reviewed={reviewed}
      merged={merged}
      onSelect={select}
      onFilterAuthor={filterByAuthor}
      onClearFilter={() => setMineQuery("")}
      onRetry={() => void mine.refresh()}
      approve={listApprove}
      ai={queueAi}
    />
  ) : tab !== "reviewed" ? (
    <QueueList
      variant={tab === "hidden" ? "hidden" : "queue"}
      rows={tab === "hidden" ? hiddenPrs : visible}
      total={tab === "hidden" ? hiddenPrs.length : queuePrs.length}
      loaded={data !== null}
      loading={loading}
      error={error}
      fetchedAt={data?.fetchedAt ?? null}
      selectedId={selectedKey}
      reviewed={reviewed}
      merged={merged}
      onSelect={select}
      onFilterAuthor={filterByAuthor}
      onClearFilter={() => setQuery("")}
      onRetry={() => void refresh()}
      onToggleHidden={toggleHidden}
      approve={listApprove}
      ai={queueAi}
    />
  ) : (
    <ReviewedList
      rows={visibleHistory}
      fetched={history.pullRequests.length}
      total={history.total}
      loading={history.loading}
      loadingMore={history.loadingMore}
      hasMore={history.hasMore}
      error={history.error}
      selectedId={selectedKey}
      onSelect={select}
      onFilterAuthor={filterByAuthor}
      onLoadMore={history.loadMore}
      onClearFilter={() => {
        setHistoryQuery("");
        setVerdict("all");
      }}
      onRetry={history.refresh}
    />
  );

  const shell = (
    <div className="er-shell">
      <header className="er-topbar">
        <Group gap="lg" wrap="nowrap" style={{ minWidth: 0 }}>
          {/* The list, like a sidebar: the same as `o`, and the same focus mode. */}
          <Tooltip label={expanded ? "Show the list (o)" : "Hide the list (o)"}>
            <ActionIcon
              variant="subtle"
              color="gray"
              onClick={() => setExpanded((x) => !x)}
              disabled={!selected && !expanded}
              aria-label={expanded ? "Show the list" : "Hide the list"}
              aria-pressed={!expanded}
              style={page ? { visibility: "hidden" } : undefined}
            >
              {expanded ? <IconLayoutSidebarLeftExpand size={18} /> : <IconLayoutSidebarLeftCollapse size={18} />}
            </ActionIcon>
          </Tooltip>
          <Group gap="xs" wrap="nowrap" className="er-brand">
            <IconGitPullRequest size={22} color="var(--mantine-color-indigo-5)" />
            <Title order={1}>easy&#8288;-&#8288;review</Title>
            {data && (
              <Text size="xs" c="dimmed" visibleFrom="sm">
                {data.viewer}
              </Text>
            )}
          </Group>

          {/* The Reviewers page has its own way back; it isn't left by accident. */}
          <Tabs
            className="er-main-tabs"
            style={page ? { visibility: "hidden" } : undefined}
            value={tab}
            onChange={(v) => setTab((v as Tab) ?? "queue")}
            variant="pills"
            radius="md"
          >
            <Tabs.List>
              <Tabs.Tab value="queue" leftSection={<IconInbox size={14} />}>
                <Group gap={6} wrap="nowrap">
                  Review
                  <Badge size="xs" variant="light" color={queuePrs.length > 0 ? "indigo" : "gray"}>
                    {queuePrs.length}
                  </Badge>
                </Group>
              </Tabs.Tab>
              <Tabs.Tab value="mine" leftSection={<IconUser size={14} />}>
                <Group gap={6} wrap="nowrap">
                  Mine
                  {mine.data && mine.pullRequests.length > 0 && (
                    <Badge size="xs" variant="light" color="gray">
                      {mine.pullRequests.length}
                    </Badge>
                  )}
                </Group>
              </Tabs.Tab>
              <Tabs.Tab value="reviewed" leftSection={<IconHistory size={14} />}>
                <Group gap={6} wrap="nowrap">
                  Reviewed
                  {history.total > 0 && (
                    <Badge size="xs" variant="light" color="gray">
                      {history.total.toLocaleString()}
                    </Badge>
                  )}
                </Group>
              </Tabs.Tab>
              <Tabs.Tab value="hidden" leftSection={<IconArchive size={14} />}>
                <Group gap={6} wrap="nowrap">
                  Archive
                  {hiddenPrs.length > 0 && (
                    <Badge size="xs" variant="light" color="gray">
                      {hiddenPrs.length}
                    </Badge>
                  )}
                </Group>
              </Tabs.Tab>
            </Tabs.List>
          </Tabs>
        </Group>

        <Group gap={6} wrap="nowrap">
          {ai.available && (
            <>
              <Tooltip label="New review: any pull request, diff or repository">
                <ActionIcon variant="subtle" color="gray" onClick={() => setNewReviewOpen(true)} aria-label="New review">
                  <IconPlus size={17} />
                </ActionIcon>
              </Tooltip>
              <Tooltip label="Reviews in progress">
                <Indicator
                  label={inFlightCount}
                  disabled={inFlightCount === 0}
                  size={14}
                  offset={4}
                  color="indigo"
                  className="er-inflight-indicator"
                >
                  <ActionIcon
                    variant={page === "inFlight" ? "light" : "subtle"}
                    color="gray"
                    onClick={() => setPage((p) => (p === "inFlight" ? null : "inFlight"))}
                    aria-label={`Reviews in progress: ${inFlightCount}`}
                    aria-pressed={page === "inFlight"}
                  >
                    <IconActivity size={17} />
                  </ActionIcon>
                </Indicator>
              </Tooltip>
            </>
          )}
          <Tooltip label={reviewPaneOpen ? "Hide your review" : "Your review: summary, comments, submit"}>
            <ActionIcon
              variant={reviewPaneOpen ? "light" : "subtle"}
              color="gray"
              onClick={() => setSide((x) => (x === "review" ? null : "review"))}
              aria-label="Your review"
              aria-pressed={reviewPaneOpen}
              style={page ? { visibility: "hidden" } : undefined}
            >
              <IconClipboardText size={17} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Settings (,)">
            <ActionIcon
              variant={page === "settings" ? "light" : "subtle"}
              color="gray"
              onClick={() => setPage("settings")}
              aria-label="Settings"
            >
              <IconSettings size={17} />
            </ActionIcon>
          </Tooltip>
        </Group>
      </header>

      {ai.available && (
        <NewReviewDialog
          opened={newReviewOpen}
          onClose={() => setNewReviewOpen(false)}
          reviewers={reviewers.reviewers}
          onStart={ai.startTarget}
          onStarted={(started) => {
            // Its row may not be here yet: a pull request asked for by number is fetched first.
            const first = started[0];
            if (first && !openRef.current(first)) setOpenOnLoad(first.id);
          }}
        />
      )}

      {page === "settings" && (
        <SettingsPage
          onClose={() => setPage(null)}
          section={settingsSection}
          onSectionChange={setSettingsSection}
          reviewers={reviewers}
          settings={settings}
          onChange={update}
          onReset={reset}
          local={{ supported: ai.supported, status: ai.status }}
        />
      )}

      {page === "inFlight" && (
        <InFlightPage
          jobs={ai.jobs}
          onOpen={openInFlight}
          onCancel={(id) => void ai.cancel(id).catch(() => {})}
          onClose={() => setPage(null)}
        />
      )}

      {!page && (
        <div className="er-workspace">
          <SplitView
            mode={mode}
            left={
              // biome-ignore lint/a11y: onFocus tracks which pane has focus; it isn't an action
              <div
                className="er-pane"
                data-focused={focusedPane === "list"}
                onFocus={() => setFocusedPane("list")}
              >
                {listFilter}
                <div className="er-pane-scroll" ref={listScrollRef} tabIndex={-1}>
                  {listPane}
                </div>
              </div>
            }
            right={
              <PreviewPane
                pr={selected}
                reviewed={selected ? reviewed[selected.id] : undefined}
                onSubmit={handleSubmit}
                merged={selected !== null && merged.has(selected.id)}
                onMerge={handleMerge}
                changesOpen={changesOpen}
                onChangesOpenChange={setChangesOpen}
                approveOpen={approveOpen}
                onApproveOpenChange={setApproveOpen}
                expanded={expanded}
                onToggleExpand={() => setExpanded((x) => !x)}
                narrow={narrow}
                scrollRef={previewScrollRef}
                focused={focusedPane === "preview"}
                onFocusPane={() => setFocusedPane("preview")}
                ai={aiControls}
                tab={previewTab}
                onTabChange={setPreviewTab}
                viewer={viewer}
                hideState={
                  selected && (tab === "queue" || tab === "hidden")
                    ? { hidden: isHidden(hidden, selected), toggle: () => toggleHidden(selected) }
                    : undefined
                }
              />
            }
          />
          {side && <ReviewPaneHandle />}
          {reviewPaneOpen && (
            <ReviewPane
              key={selected?.id ?? "none"}
              pr={selected}
              jobs={ai.jobs}
              t3Enabled={ai.t3Enabled}
              kbanEnabled={ai.kbanEnabled}
              ownPr={selected !== null && isOwn(selected)}
              reviewed={selected ? reviewed[selected.id] : undefined}
              onSubmit={handleSubmit}
              onClose={() => setSide(null)}
            />
          )}
          {chatJob && selected && side !== null && typeof side === "object" && (
            <ChatPane
              key={chatJob.id}
              pr={selected}
              job={chatJob}
              request={side}
              onAsk={ai.ask}
              onStop={(id) => void ai.stopChat(id).catch(() => {})}
              onClose={() => setSide(null)}
            />
          )}
        </div>
      )}

    </div>
  );

  // Every reviewer's icon and colour, for wherever a reviewer is drawn.
  return (
    <ReviewerLooksContext value={settings.reviewerLooks}>
      <UpdateCiContext value={updateCi}>{shell}</UpdateCiContext>
    </ReviewerLooksContext>
  );
}
