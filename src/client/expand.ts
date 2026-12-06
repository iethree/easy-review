/**
 * The unchanged lines a diff leaves out, around and between its hunks, and
 * how many of them are shown. A diff shows a few lines of context; these let
 * you read more of the file, 20 lines at a time.
 *
 * Unchanged lines are the same in the old file and the new one, so they're
 * read from the new file, at the diff's head commit.
 */

import type { DiffFile, DiffHunk, DiffLine } from "../shared/types.ts";

/** Lines shown by one press of a button. */
export const EXPAND_STEP = 20;

/**
 * Lines left out before hunk `index`, or after the last hunk when `index` is
 * the number of hunks. Line numbers are the new file's, inclusive. The gap
 * after the last hunk runs to the end of the file, which only the file knows:
 * its `end` is null.
 */
export interface Gap {
  index: number;
  start: number;
  end: number | null;
  /** The old file's line number is the new file's minus this. */
  delta: number;
}

/** How much of a gap is shown: lines under the hunk above it, and lines over the hunk below it. */
export interface Shown {
  down: number;
  up: number;
}

export const NOTHING_SHOWN: Shown = { down: 0, up: 0 };

/** The last line of a hunk in each file: one before its start when it has none there. */
function hunkEnd(hunk: DiffHunk): { old: number; new: number } {
  let olds = 0;
  let news = 0;
  for (const line of hunk.lines) {
    if (line.kind !== "add" && line.kind !== "meta") olds++;
    if (line.kind !== "del" && line.kind !== "meta") news++;
  }
  return { old: hunk.oldStart + olds - 1, new: hunk.newStart + news - 1 };
}

/**
 * The gaps of a file, one before each hunk and one after the last. None for
 * a file added or deleted whole, whose diff is all of it.
 */
export function gapsOf(file: DiffFile): Gap[] {
  if (file.kind === "added" || file.kind === "deleted" || file.isBinary || file.hunks.length === 0) return [];
  const gaps: Gap[] = [];
  let after = 0;
  for (const [index, hunk] of file.hunks.entries()) {
    gaps.push({ index, start: after + 1, end: hunk.newStart - 1, delta: hunk.newStart - hunk.oldStart });
    after = hunkEnd(hunk).new;
  }
  const last = hunkEnd(file.hunks[file.hunks.length - 1] as DiffHunk);
  gaps.push({ index: file.hunks.length, start: last.new + 1, end: null, delta: last.new - last.old });
  return gaps;
}

/** How many lines a gap holds: null for the last one until the file is here. */
export function gapSize(gap: Gap, fileLines: number | null): number | null {
  const end = gap.end ?? fileLines;
  return end === null ? null : Math.max(0, end - gap.start + 1);
}

/**
 * Shows `EXPAND_STEP` more lines: under the hunk above ("down"), or over the
 * hunk below ("up"); or the whole gap ("all"). Once the two meet, the whole
 * gap is shown, as lines under the hunk above.
 */
export function reveal(shown: Shown, direction: "down" | "up" | "all", size: number | null): Shown {
  if (direction === "all" && size !== null) return { down: size, up: 0 };
  const next =
    direction === "up" ? { down: shown.down, up: shown.up + EXPAND_STEP } : { down: shown.down + EXPAND_STEP, up: shown.up };
  if (size !== null && next.down + next.up >= size) return { down: size, up: 0 };
  return next;
}

/** Lines of the gap still left out, once the file is here. */
export function hiddenCount(gap: Gap, shown: Shown, fileLines: number | null): number | null {
  const size = gapSize(gap, fileLines);
  return size === null ? null : Math.max(0, size - shown.down - shown.up);
}

/**
 * The lines of a gap that are shown, as unchanged lines of the diff: those
 * under the hunk above, and those over the hunk below. Lines the file doesn't
 * have (it changed under us) are left out.
 */
export function shownLines(gap: Gap, shown: Shown, file: readonly string[]): { top: DiffLine[]; bottom: DiffLine[] } {
  const size = gapSize(gap, file.length) ?? 0;
  const down = Math.min(shown.down, size);
  const up = Math.min(shown.up, size - down);
  const end = gap.start + size - 1;
  return {
    top: linesBetween(gap, gap.start, gap.start + down - 1, file),
    bottom: linesBetween(gap, end - up + 1, end, file),
  };
}

function linesBetween(gap: Gap, from: number, to: number, file: readonly string[]): DiffLine[] {
  const lines: DiffLine[] = [];
  for (let n = Math.max(from, 1); n <= to && n <= file.length; n++) {
    lines.push({ kind: "context", content: file[n - 1] ?? "", oldNumber: n - gap.delta, newNumber: n });
  }
  return lines;
}
