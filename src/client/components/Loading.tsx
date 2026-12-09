import { Box, Stack, Text } from "@mantine/core";
import { type CSSProperties, type HTMLAttributes, useEffect, useState } from "react";

/** Three bounce patterns, so neighbouring bars never move together. */
const PATTERNS = ["er-eq-a", "er-eq-b", "er-eq-c"] as const;

/**
 * Bar i's motion: which pattern, how fast, and where in it to start. From the
 * index alone, so a bar keeps its motion when its owner re-renders.
 */
function barStyle(i: number, bars: number, spectrum: boolean): CSSProperties {
  // Louder at the low end, as a spectrum is, with a little unevenness.
  const gain = spectrum ? 1 - 0.45 * (i / Math.max(1, bars - 1)) + (((i * 7) % 5) - 2) * 0.04 : 1;
  return {
    "--er-eq-anim": PATTERNS[(i * 2 + Math.floor(i / 3)) % PATTERNS.length],
    "--er-eq-dur": `${0.62 + ((i * 37) % 7) * 0.07}s`,
    "--er-eq-delay": `${-(((i * 53) % 11) * 0.11)}s`,
    "--er-eq-gain": gain.toFixed(2),
    "--er-eq-rest": (0.25 + ((i * 29) % 6) * 0.12).toFixed(2),
    "--er-eq-i": i,
  } as CSSProperties;
}

function Bars({ bars, spectrum = false }: { bars: number; spectrum?: boolean }) {
  return Array.from({ length: bars }, (_, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: bars never reorder; the index is their identity
    <i key={i} style={barStyle(i, bars, spectrum)} />
  ));
}

/**
 * Something under way, as a music visualizer on a dot-matrix display: bars of
 * square dots bouncing to their own beat. Idle, it is a waiting display
 * instead: one dot at the foot of each bar, lit in turn.
 */
export function DotMatrixEq({
  bars = 5,
  height = 14,
  pitch = 3,
  color,
  idle = false,
  spectrum = false,
  label,
}: {
  bars?: number;
  height?: number;
  /** From one dot to the next, in px; each dot is two thirds of it. */
  pitch?: number;
  color?: string;
  idle?: boolean;
  /** Louder at the left, like a spectrum, for big displays. */
  spectrum?: boolean;
  /** For screen readers; without one it is decoration. */
  label?: string;
}) {
  return (
    <span
      className="er-eq"
      data-idle={idle || undefined}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      style={
        {
          "--er-eq-h": `${height}px`,
          "--er-eq-pitch": `${pitch}px`,
          "--er-eq-n": bars,
          ...(color ? { "--er-eq-color": color } : {}),
        } as CSSProperties
      }
    >
      <Bars bars={bars} spectrum={spectrum} />
    </span>
  );
}

/**
 * The app's loader, used by every Mantine <Loader> (see theme.ts): the
 * visualizer, sized and coloured from Mantine's --loader-size/--loader-color.
 */
export function EqLoader({ className, ...others }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <Box component="span" className={`er-eq er-eq-loader ${className ?? ""}`} {...others}>
      <Bars bars={6} />
    </Box>
  );
}

/** A fresh order every time, so the first thing you read isn't always the same. */
function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** Cycles through `messages`, shuffled, every couple of seconds, so a wait has some company. */
function useRotating(messages: readonly string[], everyMs = 2200): string {
  const [order] = useState(() => shuffled(messages));
  const [i, setI] = useState(0);
  useEffect(() => {
    if (order.length < 2) return;
    const id = setInterval(() => setI((n) => (n + 1) % order.length), everyMs);
    return () => clearInterval(id);
  }, [order, everyMs]);
  return order[i % order.length] ?? "";
}

/** A load that fills a pane: a wide visualizer, and a message that changes as you wait. */
export function LoadingScene({ messages, py = 48 }: { messages: readonly string[]; py?: number }) {
  const message = useRotating(messages);
  return (
    <Stack align="center" gap="sm" py={py} role="status" aria-live="polite">
      <DotMatrixEq bars={32} height={40} pitch={4} spectrum color="var(--mantine-primary-color-filled)" />
      <Text key={message} size="sm" c="dimmed" className="er-loading-message">
        {message}
      </Text>
    </Stack>
  );
}

export const QUEUE_MESSAGES = [
  "Shaking the pull request tree…",
  "Herding stray branches…",
  "Bribing the CI gremlins…",
  "Waking the Octocat gently…",
  "Sorting the one-liners from the sagas…",
  "Finding out what “small refactor” means this time…",
  "Brewing a fresh pot of diffs…",
  "Untangling someone’s rebase…",
  "Folding tiny origami LGTMs…",
  "Asking the merge conflicts to see themselves out…",
  "Counting semicolons. All of them.",
  "Checking who wrote “quick fix” at 2am…",
  "Polishing the green checkmarks…",
  "Rounding up the stragglers…",
  "Reading the room, and the README…",
] as const;

export const MINE_MESSAGES = [
  "Gathering your masterpieces…",
  "Reading your commit messages back to you…",
  "Checking whether CI likes you today…",
  "Finding everything with your fingerprints on it…",
  "Nudging your reviewers, politely…",
  "Admiring your branch names…",
  "Counting the TODOs you promised to fix…",
] as const;

export const HISTORY_MESSAGES = [
  "Rewinding the tape…",
  "Dusting off old LGTMs…",
  "Revisiting your greatest approvals…",
  "Consulting the archives…",
  "Remembering who you were last Tuesday…",
  "Leafing through your verdicts…",
] as const;

export const DIFF_MESSAGES = [
  "Unfurling the hunks…",
  "Painting the pluses green and the minuses red…",
  "Lining up the before and the after…",
  "Untangling the indentation…",
  "Ironing out the whitespace…",
  "Highlighting the interesting bits…",
  "Sharpening the syntax colours…",
] as const;
