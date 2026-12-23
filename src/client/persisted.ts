/**
 * View state kept between launches: which list is open, its filter and sort,
 * the pull request tab you last read. Each value has its own localStorage key
 * and a parser, so a value saved by an older version (or edited by hand) falls
 * back to the default instead of breaking the page.
 */

/** Turns what's stored into a value, or undefined if it isn't one. */
export type Parse<T> = (raw: unknown) => T | undefined;

/** The value under a key: the stored JSON if it parses, otherwise the fallback. */
export function readPersisted<T>(raw: string | null, parse: Parse<T>, fallback: T): T {
  if (raw === null) return fallback;
  try {
    return parse(JSON.parse(raw)) ?? fallback;
  } catch {
    return fallback;
  }
}

/** One of a fixed set of strings. */
export function oneOf<T extends string>(...values: readonly T[]): Parse<T> {
  return (raw) => (typeof raw === "string" && (values as readonly string[]).includes(raw) ? (raw as T) : undefined);
}

export const anyString: Parse<string> = (raw) => (typeof raw === "string" ? raw : undefined);

export const KEYS = {
  tab: "easy-review.view.tab.v1",
  query: "easy-review.view.query.v1",
  mineQuery: "easy-review.view.mine-query.v1",
  historyQuery: "easy-review.view.history-query.v1",
  sort: "easy-review.view.sort.v1",
  verdict: "easy-review.view.verdict.v1",
  previewTab: "easy-review.view.preview-tab.v1",
  compareMode: "easy-review.view.compare-mode.v1",
} as const;
