import { Badge, Button, Group, Text } from "@mantine/core";
import {
  IconArrowBarDown,
  IconArrowBarUp,
  IconArrowsVertical,
  IconChevronDown,
  IconChevronRight,
  IconChevronsDown,
  IconChevronsUp,
  IconPlus,
} from "@tabler/icons-react";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  DiffFile,
  DiffLine,
  DiffSide,
  ParsedDiff,
  PullRequest,
} from "../../shared/types.ts";
import { addFinding, useAdded } from "../assembly.ts";
import { anchorForLine, anchorThreads, threadKey } from "../comments.ts";
import { addDraft, draftsOnLines, type DraftComment } from "../drafts.ts";
import {
  EXPAND_STEP,
  type Gap,
  gapSize,
  gapsOf,
  hiddenCount,
  NOTHING_SHOWN,
  reveal,
  type Shown,
  shownLines,
} from "../expand.ts";
import { highlightLines, languageForPath, tokenizeFile, type Token } from "../highlight.ts";
import { type FileEntry, type FileSource, requestFile, useFile } from "../hooks/fileStore.ts";
import type { InlineFinding } from "../findingsOnDiff.ts";
import { DiffFinding } from "./DiffFinding.tsx";
import { DiffThread, type DiffThreadItem } from "./DiffThread.tsx";
import { fileTree } from "../fileTree.ts";
import { DraftCard, LineCommentForm } from "./DraftComments.tsx";
import { FileTree } from "./FileTree.tsx";

/** Rendering every line of a huge file locks the main thread; cap and offer more. */
const PER_FILE_LINE_CAP = 600;

const KIND_SYMBOL: Record<DiffLine["kind"], string> = {
  add: "+",
  del: "−",
  context: " ",
  meta: " ",
};

function fileLineCount(file: DiffFile): number {
  let n = 0;
  for (const hunk of file.hunks) n += hunk.lines.length;
  return n;
}

const KIND_LABEL = {
  added: { text: "added", color: "teal" },
  deleted: { text: "deleted", color: "red" },
  renamed: { text: "renamed", color: "violet" },
  modified: { text: "", color: "gray" },
} as const;

const FileBlock = memo(function FileBlock({
  file,
  index,
  open,
  onToggle,
  pr,
  threads,
  drafts,
  findings,
  added,
  onAddFinding,
  source,
}: {
  file: DiffFile;
  index: number;
  open: boolean;
  onToggle: (index: number) => void;
  /** Null when commenting isn't possible — a pull request that can't be reviewed. */
  pr: PullRequest | null;
  threads: Map<string, DiffThreadItem[]>;
  /** Your pending comments, by line. */
  drafts: Map<string, DraftComment[]>;
  /** Reviewers' findings, by line (findingsOnDiff.ts). */
  findings: Map<string, InlineFinding[]>;
  /** The keys of the findings already in your review. */
  added: Set<string>;
  /** Null when there's no review to add a finding to. */
  onAddFinding: ((item: InlineFinding) => void) | null;
  /** Where to read the file to show more of it; null when that isn't possible. */
  source: FileSource | null;
}) {
  const [showAll, setShowAll] = useState(false);
  /** Which line has a comment box open. The box owns the text it holds, so
   *  typing re-renders the box alone rather than every line of the file. */
  const [composing, setComposing] = useState<{ side: DiffSide; line: number } | null>(null);

  const total = useMemo(() => fileLineCount(file), [file]);
  // Only pay for highlighting a file someone has actually opened.
  const tokens = useMemo(() => (open ? tokenizeFile(file) : null), [file, open]);
  const capped = !showAll && total > PER_FILE_LINE_CAP;

  // The unchanged lines left out around the hunks, and how many of each gap
  // you've asked to see. The file is only fetched once you ask.
  const gaps = useMemo(() => (source ? gapsOf(file) : []), [file, source]);
  const [shown, setShown] = useState<Record<number, Shown>>({});
  const fileEntry = useFile(gaps.length > 0 ? source : null, file.path);
  const fileLines = fileEntry?.status === "ready" ? fileEntry.lines : null;
  const fileTokens = useMemo(
    () => (open && fileLines ? highlightLines(languageForPath(file.path), fileLines) : null),
    [open, fileLines, file.path],
  );
  const expand = (gap: Gap, direction: "down" | "up" | "all") => {
    if (source) requestFile(source, file.path);
    setShown((prev) => ({
      ...prev,
      [gap.index]: reveal(prev[gap.index] ?? NOTHING_SHOWN, direction, gapSize(gap, fileLines?.length ?? null)),
    }));
  };
  /** The gap's shown lines and, while some are left out, the bar that shows more. */
  const gapParts = (gap: Gap | undefined) => {
    if (!gap) return null;
    const want = shown[gap.index] ?? NOTHING_SHOWN;
    const { top, bottom } = fileLines ? shownLines(gap, want, fileLines) : { top: [], bottom: [] };
    const hidden = hiddenCount(gap, want, fileLines?.length ?? null);
    return { top, bottom, hidden, size: gapSize(gap, fileLines?.length ?? null) };
  };
  const extraLine = (line: DiffLine) => (
    <div key={`x${line.newNumber}`} className="er-diff-line" data-kind="context">
      <span className="er-gutter">{line.oldNumber ?? ""}</span>
      <span className="er-gutter">{line.newNumber ?? ""}</span>
      <span className="er-code">
        {KIND_SYMBOL.context}
        <Code line={line} tokens={line.newNumber ? (fileTokens?.[line.newNumber - 1] ?? null) : null} />
      </span>
    </div>
  );

  const label = KIND_LABEL[file.kind];

  let rendered = 0;

  return (
    <div className="er-diff-file" data-file-index={index}>
      {/* biome-ignore lint/a11y/useSemanticElements: a header row with its own keyboard handling; a <button> can't hold its layout */}
      <div
        className="er-diff-filehead"
        onClick={() => onToggle(index)}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle(index);
          }
        }}
      >
        {open ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}
        <Text
          span
          ff="monospace"
          fz={12}
          fw={550}
          style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {file.kind === "renamed" && file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
        </Text>

        {label.text && (
          <Badge size="xs" variant="light" color={label.color}>
            {label.text}
          </Badge>
        )}
        {file.isBinary && (
          <Badge size="xs" variant="light" color="gray">
            binary
          </Badge>
        )}
        <Text span ff="monospace" fz={11} c="teal.6" fw={600}>
          +{file.additions}
        </Text>
        <Text span ff="monospace" fz={11} c="red.6" fw={600}>
          −{file.deletions}
        </Text>
      </div>

      {open && (
        <div className="er-diff-body">
          {file.isBinary && file.hunks.length === 0 ? (
            <Text size="xs" c="dimmed" p="xs" ff="monospace">
              Binary file not shown
            </Text>
          ) : (
            <div className="er-diff-lines">
              {
            file.hunks.map((hunk, hi) => {
              if (capped && rendered >= PER_FILE_LINE_CAP) return null;
              const remaining = PER_FILE_LINE_CAP - rendered;
              const lines = capped ? hunk.lines.slice(0, remaining) : hunk.lines;
              rendered += lines.length;
              const gap = gaps[hi];
              const before = gapParts(gap);
              const header = `@@ ${hunk.header || `hunk ${hi + 1}`}`;

              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: hunks never reorder; their position is their identity
                <div key={hi}>
                  {before?.top.map(extraLine)}
                  {gap && before && before.hidden !== 0 ? (
                    <GapBar gap={gap} hidden={before.hidden} entry={fileEntry} header={header} onExpand={expand} />
                  ) : (
                    // Once the whole gap is shown, the code runs on unbroken.
                    !(before && before.size !== null && before.size > 0) && <div className="er-diff-hunk">{header}</div>
                  )}
                  {before?.bottom.map(extraLine)}
                  {lines.map((line, li) => {
                    const anchor = anchorForLine(line);
                    const here =
                      anchor && composing?.side === anchor.side && composing.line === anchor.line;
                    const key = anchor ? threadKey(file.path, anchor.side, anchor.line) : null;
                    const existing = key ? threads.get(key) : undefined;
                    const pending = key ? drafts.get(key) : undefined;
                    const noted = key ? findings.get(key) : undefined;

                    return (
                      // A fragment, not a wrapper element: a diff this size
                      // shouldn't carry a spare DOM node for every line.
                      // biome-ignore lint/suspicious/noArrayIndexKey: lines never reorder
                      <Fragment key={li}>
                        <div className="er-diff-line" data-kind={line.kind}>
                          <span className="er-gutter">{line.oldNumber ?? ""}</span>
                          <span className="er-gutter">{line.newNumber ?? ""}</span>
                          <span className="er-code">
                            {KIND_SYMBOL[line.kind]}
                            <Code line={line} tokens={tokens?.[hi]?.[li] ?? null} />
                          </span>
                          {pr && anchor && (
                            // A plain title rather than a Mantine Tooltip: one
                            // tooltip instance per line is hundreds per file.
                            <button
                              type="button"
                              className="er-line-comment"
                              title="Comment on this line"
                              aria-label={`Comment on ${file.path} line ${anchor.line}`}
                              onClick={() => setComposing(here ? null : anchor)}
                            >
                              <IconPlus size={12} stroke={3} />
                            </button>
                          )}
                        </div>

                        {existing?.map((thread) => (
                          <DiffThread key={thread.id} thread={thread} />
                        ))}

                        {noted?.map((item) => (
                          <DiffFinding
                            key={item.key}
                            item={item}
                            added={added.has(item.key)}
                            onAdd={onAddFinding ? () => onAddFinding(item) : undefined}
                          />
                        ))}

                        {pr &&
                          pending?.map((draft) => (
                            <DraftCard key={draft.id} prId={pr.id} draft={draft} posted={!pr.target} />
                          ))}

                        {pr && anchor && here && (
                          <LineCommentForm
                            where={{ path: file.path, side: anchor.side, line: anchor.line }}
                            saveLabel="Add to review"
                            posted={!pr.target}
                            onSave={(body) =>
                              addDraft(pr.id, {
                                path: file.path,
                                side: anchor.side,
                                line: anchor.line,
                                body,
                                // Anchored to the diff you were reading when you wrote it.
                                commitId: pr.headSha,
                              })
                            }
                            onClose={() => setComposing(null)}
                          />
                        )}
                      </Fragment>
                    );
                  })}
                </div>
              );
              })}
              {!capped &&
                (() => {
                  const gap = gaps[file.hunks.length];
                  const after = gapParts(gap);
                  if (!gap || !after) return null;
                  return (
                    <>
                      {after.top.map(extraLine)}
                      {after.hidden !== 0 && (
                        <GapBar gap={gap} hidden={after.hidden} entry={fileEntry} header={null} onExpand={expand} />
                      )}
                    </>
                  );
                })()}
            </div>
          )}

          {capped && (
            <Group justify="center" p={6}>
              <Button size="compact-xs" variant="subtle" onClick={() => setShowAll(true)}>
                Show all {total.toLocaleString()} lines
              </Button>
            </Group>
          )}
        </div>
      )}
    </div>
  );
});

/**
 * Between two hunks, or at either end of a file: buttons that show 20 more of
 * the unchanged lines left out, under the hunk above or over the hunk below,
 * or all of them when that's 20 or fewer. Also the next hunk's @@ header.
 */
function GapBar({
  gap,
  hidden,
  entry,
  header,
  onExpand,
}: {
  gap: Gap;
  /** Lines still left out; null at the end of a file not fetched yet. */
  hidden: number | null;
  entry: FileEntry | undefined;
  /** The next hunk's header; null after the last hunk. */
  header: string | null;
  onExpand: (gap: Gap, direction: "down" | "up" | "all") => void;
}) {
  const loading = entry?.status === "loading";
  const button = (direction: "down" | "up" | "all", label: string, title: string, Icon: typeof IconArrowBarUp) => (
    <Button
      size="compact-xs"
      variant="subtle"
      color="gray"
      leftSection={<Icon size={12} />}
      loading={loading}
      title={title}
      onClick={() => onExpand(gap, direction)}
    >
      {label}
    </Button>
  );
  const first = gap.index === 0;
  const last = header === null;
  return (
    <div className="er-diff-hunk er-diff-gap">
      <Group gap={2} wrap="nowrap" style={{ flex: "none" }}>
        {hidden !== null && hidden <= EXPAND_STEP
          ? button("all", `Show ${hidden} line${hidden === 1 ? "" : "s"}`, "Show the unchanged lines here", IconArrowsVertical)
          : [
              !first &&
                button(
                  "down",
                  `${EXPAND_STEP} more`,
                  last ? "Show more of the file after the last change" : "Show more lines under the change above",
                  IconArrowBarDown,
                ),
              !last && button("up", `${EXPAND_STEP} more`, "Show more lines over the change below", IconArrowBarUp),
            ]}
      </Group>
      {entry?.status === "error" ? (
        <span className="er-diff-gap-error">Couldn't load more lines: {entry.message}</span>
      ) : (
        header && <span>{header}</span>
      )}
    </div>
  );
}

/** One line of code: highlighted spans when we have them, plain text if not. */
function Code({ line, tokens }: { line: DiffLine; tokens: Token[] | null }) {
  if (!tokens) return <>{line.content}</>;
  return (
    <>
      {tokens.map((token, i) =>
        token.className ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: tokens never reorder
          <span key={i} className={token.className}>
            {token.text}
          </span>
        ) : (
          token.text
        ),
      )}
    </>
  );
}

interface Props {
  diff: ParsedDiff;
  /** Files are auto-expanded until this many lines have been budgeted. */
  expandBudget?: number;
  /** The pull request (or diff) being read, so lines can be commented on. */
  pr?: PullRequest | null;
  /** Inline discussions already on this pull request. */
  threads?: DiffThreadItem[];
  /** Your comments waiting to go up with your review. */
  drafts?: DraftComment[];
  /** Where the diff's files can be read, to show more of them around the changes. Keep it stable. */
  source?: FileSource | null;
  /** Reviewers' findings, by the line they're about (findingsOnLines). Keep it stable. */
  findings?: Map<string, InlineFinding[]>;
}

const NO_THREADS: DiffThreadItem[] = [];
const NO_DRAFTS: DraftComment[] = [];
const NO_FINDINGS = new Map<string, InlineFinding[]>();

export const DiffView = memo(function DiffView({
  diff,
  expandBudget = 800,
  pr = null,
  threads = NO_THREADS,
  drafts = NO_DRAFTS,
  source = null,
  findings = NO_FINDINGS,
}: Props) {
  // Decide up front which files start open, so scrolling never triggers work.
  const openFlags = useMemo(() => {
    let budget = expandBudget;
    return diff.files.map((file, index) => {
      // What we would actually render, not what the file contains.
      const count = Math.min(fileLineCount(file), PER_FILE_LINE_CAP);
      // Always open the first file so the modal never lands on a wall of
      // collapsed headers; after that, only what still fits the budget.
      if (index === 0) {
        budget -= count;
        return true;
      }
      if (count > budget) return false;
      budget -= count;
      return true;
    });
  }, [diff, expandBudget]);

  // One lookup shared by every file, rebuilt only when the threads change —
  // a stable reference keeps the memoised file blocks from re-rendering.
  const byLine = useMemo(() => anchorThreads(threads), [threads]);

  // Which files are open, here rather than in each file so that Expand all
  // and Collapse all, and the tree, can open them. A new diff starts over.
  const [opened, setOpened] = useState({ diff, flags: openFlags });
  const open = opened.diff === diff ? opened.flags : openFlags;
  if (opened.diff !== diff) setOpened({ diff, flags: openFlags });
  const toggle = useCallback(
    (index: number) =>
      setOpened((prev) => ({ ...prev, flags: prev.flags.map((flag, i) => (i === index ? !flag : flag)) })),
    [],
  );
  const setAll = (value: boolean) => setOpened((prev) => ({ ...prev, flags: prev.flags.map(() => value) }));
  const allOpen = open.every(Boolean);
  const allClosed = !open.some(Boolean);

  const tree = useMemo(() => fileTree(diff.files), [diff]);
  const root = useRef<HTMLDivElement>(null);
  const active = useActiveFile(root, diff);
  const [chosen, setChosen] = useState<number | null>(null);

  // From the tree: open the file, then bring its header to the top.
  const goTo = useCallback((index: number) => {
    setChosen(index);
    setOpened((prev) => ({ ...prev, flags: prev.flags.map((flag, i) => (i === index ? true : flag)) }));
    requestAnimationFrame(() => {
      root.current?.querySelector(`[data-file-index="${index}"]`)?.scrollIntoView({ block: "start" });
    });
  }, []);
  // Scrolling decides which file is current; a click on the tree, until then.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of `active` is the trigger
  useEffect(() => setChosen(null), [active]);

  const additions = useMemo(() => diff.files.reduce((n, f) => n + f.additions, 0), [diff]);
  const deletions = useMemo(() => diff.files.reduce((n, f) => n + f.deletions, 0), [diff]);
  const pendingByLine = useMemo(
    () => draftsOnLines(drafts, pr?.headSha ?? null),
    [drafts, pr?.headSha],
  );
  const added = useAdded(pr?.id);
  // Placed as the findings were: on its line when it can be, else in the summary.
  const addToReview = useMemo(
    () => (pr ? (item: InlineFinding) => addFinding(pr, item.review, item.finding, item.index, diff) : null),
    [pr, diff],
  );

  if (diff.files.length === 0) {
    return (
      <Text size="sm" c="dimmed" ta="center" py="lg">
        This pull request has no textual changes.
      </Text>
    );
  }

  return (
    <div className="er-diff-layout" ref={root}>
      <div className="er-diff-columns">
      <div className="er-diff-main">
        <div className="er-diff-toolbar">
          <Text span size="xs" c="dimmed">
            {diff.files.length} file{diff.files.length === 1 ? "" : "s"}
          </Text>
          <Text span ff="monospace" fz={11} c="teal.6" fw={600}>
            +{additions.toLocaleString()}
          </Text>
          <Text span ff="monospace" fz={11} c="red.6" fw={600}>
            −{deletions.toLocaleString()}
          </Text>
          <Group gap={4} ml="auto" wrap="nowrap">
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              leftSection={<IconChevronsDown size={13} />}
              disabled={allOpen}
              onClick={() => setAll(true)}
            >
              Expand all
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              leftSection={<IconChevronsUp size={13} />}
              disabled={allClosed}
              onClick={() => setAll(false)}
            >
              Collapse all
            </Button>
          </Group>
        </div>
        <div className="er-diff">
          {diff.files.map((file, i) => (
            <FileBlock
              // biome-ignore lint/suspicious/noArrayIndexKey: a path can appear twice (renames); the index tells them apart
              key={`${file.path}:${i}`}
              file={file}
              index={i}
              open={open[i] ?? false}
              onToggle={toggle}
              pr={pr}
              threads={byLine}
              drafts={pendingByLine}
              findings={findings}
              added={added}
              onAddFinding={addToReview}
              source={source}
            />
          ))}
          {diff.truncated && (
            <Text size="xs" c="orange.6" mt="sm" ta="center">
              Diff was very large and has been truncated — open it on GitHub to see everything.
            </Text>
          )}
        </div>
      </div>
      <aside className="er-diff-aside">
        <FileTree tree={tree} active={chosen ?? active} onSelect={goTo} />
      </aside>
      </div>
    </div>
  );
});

/** The nearest ancestor that scrolls: where the diff is read. */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/**
 * The file being read: the last one whose header has reached the top of the
 * scrolling pane (under the toolbar). Files are in order down the page, so
 * it's a binary search, once a frame at most.
 */
function useActiveFile(root: React.RefObject<HTMLDivElement | null>, diff: ParsedDiff): number | null {
  const [active, setActive] = useState<number | null>(diff.files.length > 0 ? 0 : null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new diff means new files to measure
  useEffect(() => {
    const el = root.current;
    const scroller = scrollParent(el);
    if (!el || !scroller) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const files = el.querySelectorAll<HTMLElement>("[data-file-index]");
      const toolbar = el.querySelector<HTMLElement>(".er-diff-toolbar");
      const line = scroller.getBoundingClientRect().top + (toolbar?.offsetHeight ?? 0) + 8;
      let lo = 0;
      let hi = files.length - 1;
      let found = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if ((files[mid]?.getBoundingClientRect().top ?? 0) <= line) {
          found = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      setActive(files.length > 0 ? found : null);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    measure();
    // The tree beside the diff is as tall as the pane, and scrolls itself.
    const fit = () => el.style.setProperty("--er-diff-viewport", `${scroller.clientHeight}px`);
    const resize = new ResizeObserver(fit);
    resize.observe(scroller);
    fit();
    return () => {
      resize.disconnect();
      scroller.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [root, diff]);

  return active;
}
