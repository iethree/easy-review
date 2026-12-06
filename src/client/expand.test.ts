import { expect, test } from "bun:test";
import { parseDiff } from "../shared/diff.ts";
import { EXPAND_STEP, gapSize, gapsOf, hiddenCount, NOTHING_SHOWN, reveal, shownLines } from "./expand.ts";

// A 100-line file: line 30 changed, line 61 deleted, and one line added after line 80.
const DIFF = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -27,7 +27,7 @@ function top()
 line 27
 line 28
 line 29
-line 30
+line 30 changed
 line 31
 line 32
 line 33
@@ -58,7 +58,6 @@
 line 58
 line 59
 line 60
-line 61
 line 62
 line 63
 line 64
@@ -80,0 +80,1 @@
+new line
`;

// The new file: line 61 gone, "new line" after old line 80.
const NEW_FILE = [
  ...Array.from({ length: 60 }, (_, i) => (i === 29 ? "line 30 changed" : `line ${i + 1}`)),
  ...Array.from({ length: 19 }, (_, i) => `line ${i + 62}`),
  "new line",
  ...Array.from({ length: 20 }, (_, i) => `line ${i + 81}`),
];

const file = parseDiff(DIFF).files[0]!;

test("a hunk knows where it starts on each side, even with no lines on one", () => {
  expect(file.hunks.map((h) => [h.oldStart, h.newStart])).toEqual([
    [27, 27],
    [58, 58],
    // "-80,0" is git for "after line 80".
    [81, 80],
  ]);
});

test("the gaps are before each hunk and after the last, in the new file's numbers", () => {
  expect(gapsOf(file)).toEqual([
    { index: 0, start: 1, end: 26, delta: 0 },
    { index: 1, start: 34, end: 57, delta: 0 },
    { index: 2, start: 64, end: 79, delta: -1 },
    // A line deleted and one added: even again.
    { index: 3, start: 81, end: null, delta: 0 },
  ]);
  expect(NEW_FILE).toHaveLength(100);
});

test("the shown lines are the file's, numbered on both sides", () => {
  const [, between, afterDeletion, after] = gapsOf(file);
  const { top, bottom } = shownLines(between!, { down: 2, up: 1 }, NEW_FILE);
  expect(top.map((l) => [l.oldNumber, l.newNumber, l.content])).toEqual([
    [34, 34, "line 34"],
    [35, 35, "line 35"],
  ]);
  expect(bottom.map((l) => [l.oldNumber, l.newNumber, l.content])).toEqual([[57, 57, "line 57"]]);
  // After a deletion, the old file is a line ahead.
  const moved = shownLines(afterDeletion!, { down: 1, up: 0 }, NEW_FILE).top;
  expect(moved.map((l) => [l.oldNumber, l.newNumber, l.content])).toEqual([[65, 64, "line 65"]]);
  const tail = shownLines(after!, { down: 2, up: 0 }, NEW_FILE).top;
  expect(tail.map((l) => [l.oldNumber, l.newNumber, l.content])).toEqual([
    [81, 81, "line 81"],
    [82, 82, "line 82"],
  ]);
  expect(tail.every((l) => l.kind === "context")).toBe(true);
});

test("20 lines a press, from either end, until the two ends meet", () => {
  const gap = gapsOf(file)[0]!; // 26 lines
  let shown = reveal(NOTHING_SHOWN, "up", gapSize(gap, null));
  expect(shown).toEqual({ down: 0, up: EXPAND_STEP });
  expect(hiddenCount(gap, shown, null)).toBe(6);
  shown = reveal(shown, "up", gapSize(gap, null));
  expect(shown).toEqual({ down: 26, up: 0 });
  expect(hiddenCount(gap, shown, null)).toBe(0);
  expect(reveal(NOTHING_SHOWN, "all", 26)).toEqual({ down: 26, up: 0 });
});

test("the end of the file is only known once the file is here", () => {
  const after = gapsOf(file)[3]!;
  expect(gapSize(after, null)).toBeNull();
  expect(gapSize(after, NEW_FILE.length)).toBe(20);
  // Asked before the file came: clamped once it's here.
  const shown = reveal(NOTHING_SHOWN, "down", null);
  expect(shownLines(after, { ...shown, down: 50 }, NEW_FILE).top).toHaveLength(20);
  expect(hiddenCount(after, shown, NEW_FILE.length)).toBe(0);
});

test("a file added or deleted whole has no gaps", () => {
  const added = parseDiff(`diff --git a/n.ts b/n.ts
new file mode 100644
--- /dev/null
+++ b/n.ts
@@ -0,0 +1,2 @@
+one
+two
`).files[0]!;
  expect(gapsOf(added)).toEqual([]);
});
