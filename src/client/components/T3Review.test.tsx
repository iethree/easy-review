import { MantineProvider } from "@mantine/core";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PullRequest } from "../../shared/types.ts";
import { SendReviewToT3 } from "./T3Review.tsx";
import { ReviewPane } from "./ReviewPane.tsx";
import { kbanDraft } from "./SendToKban.tsx";

const pr = { id: "sidebar-pr", headSha: "current", number: 42 } as PullRequest;

function sidebar(enabled: boolean, ownPr = false) {
  return renderToStaticMarkup(
    <MantineProvider>
      <ReviewPane pr={pr} t3Jobs={enabled ? [] : null} kbanJobs={null} ownPr={ownPr} reviewed={undefined}
        onSubmit={async () => {}} onClose={() => {}} />
    </MantineProvider>,
  );
}

test("the optional sidebar action works alongside GitHub actions, including on an own PR with no AI jobs", () => {
  expect(sidebar(false)).not.toContain("Send to T3 Code");
  const html = sidebar(true);
  for (const label of ["Comment", "Request changes", "Approve", "Send to T3 Code"]) expect(html).toContain(label);
  const mine = sidebar(true, true);
  expect(mine).not.toContain("Request changes");
  expect(mine).toContain("Send to T3 Code");
});

test("a draft needs content and current line locations", () => {
  const blocked = (summary: string, commitId?: string) => {
    const html = renderToStaticMarkup(
      <MantineProvider>
        <SendReviewToT3
          pr={pr}
          assembly={{ summary, added: {} }}
          jobs={[]}
          disabled={false}
          disarmApproval={() => {}}
          drafts={commitId ? [{
            id: "comment", createdAt: "", path: "file.ts", line: 2, side: "RIGHT", body: "Check this", commitId,
          }] : []}
        />
      </MantineProvider>,
    );
    const label = html.indexOf("Send to T3 Code");
    expect(label).toBeGreaterThan(0);
    return html.slice(html.lastIndexOf("<button", label), label).includes("disabled");
  };
  expect(blocked("  ")).toBe(true);
  expect(blocked("My summary")).toBe(false);
  expect(blocked("", "current")).toBe(false);
  expect(blocked("My summary", "old")).toBe(true);
});

test("kban gets the draft as edited, with the review each comment came from", () => {
  const comment = (id: string, body: string, commitId = "current") =>
    ({ id, createdAt: "", path: "file.ts", line: 2, side: "RIGHT" as const, body, commitId });
  const assembly = { summary: "Mine", added: { "review-1:0": { draft: "picked" }, "review-1:1": { draft: "removed" } } };
  const at = { path: "file.ts", line: 2, side: "RIGHT" as const, commitId: "current" };

  expect(kbanDraft(pr, assembly, [comment("picked", "Edited"), comment("own", "Handwritten"), comment("blank", " ")])).toEqual({
    draft: {
      headSha: "current", summary: "Mine",
      comments: [{ ...at, body: "Edited", reviewId: "review-1" }, { ...at, body: "Handwritten", reviewId: undefined }],
    },
    stale: false, blocked: false,
  });
  expect(kbanDraft(pr, { summary: " ", added: {} }, []).blocked).toBe(true);
  expect(kbanDraft(pr, assembly, [comment("old", "Old", "older")])).toMatchObject({ stale: true, blocked: true });
});
