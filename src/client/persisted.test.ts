import { expect, test } from "bun:test";
import { anyString, oneOf, readPersisted } from "./persisted.ts";
import { parsePreviewTab } from "./previewTabs.ts";

const sort = oneOf("quickest", "newest", "oldest");

test("a stored value comes back", () => {
  expect(readPersisted('"newest"', sort, "quickest")).toBe("newest");
  expect(readPersisted('"author:ana is:draft"', anyString, "")).toBe("author:ana is:draft");
  expect(readPersisted('""', anyString, "x")).toBe("");
});

test("nothing stored, or something unreadable, reads as the default", () => {
  expect(readPersisted(null, sort, "quickest")).toBe("quickest");
  expect(readPersisted("not json", sort, "quickest")).toBe("quickest");
  expect(readPersisted('"fastest"', sort, "quickest")).toBe("quickest");
  expect(readPersisted("3", anyString, "")).toBe("");
  expect(readPersisted("null", anyString, "")).toBe("");
});

test("a pull request's tab is read back only if it is one", () => {
  expect(parsePreviewTab("description")).toBe("description");
  expect(parsePreviewTab("diff")).toBe("diff");
  expect(parsePreviewTab("review:tulip")).toBe("review:tulip");
  // A review from before there were reviewers.
  expect(parsePreviewTab("review:")).toBe("review:");
  expect(parsePreviewTab("files")).toBeUndefined();
  expect(parsePreviewTab(7)).toBeUndefined();
});
