import { MantineProvider } from "@mantine/core";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AiReviewSummary } from "../../shared/aiReview.ts";
import type { PullRequest } from "../../shared/types.ts";
import { T3Review, useT3Picker } from "./T3Review.tsx";

function Card() {
  const finding = { title: "Check", body: "", severity: "nit" as const };
  const picker = useT3Picker("id", [finding]);
  return <>{picker?.bulk}{picker?.checkbox(finding, 0)}</>;
}

test("disabled and stale reviews have no T3 controls", () => {
  const render = (headSha: string | null) => renderToStaticMarkup(
    <MantineProvider>
      {headSha === null ? <Card /> : (
        <T3Review jobs={[]} rerun={async () => {}} pr={{ headSha: "current" } as PullRequest}
          reviews={[{ id: "id", headSha, status: "done" } as AiReviewSummary]}>
          <Card />
        </T3Review>
      )}
    </MantineProvider>,
  );
  expect(render(null)).not.toContain("Select for T3");
  expect(render("old")).not.toContain("Select for T3");
  expect(render("current")).toContain("Select for T3: Check");
});
