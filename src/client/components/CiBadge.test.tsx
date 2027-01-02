import { MantineProvider } from "@mantine/core";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CheckContext } from "../../shared/types.ts";
import { RerunFailed } from "./CiBadge.tsx";

const job: CheckContext = { name: "e2e", state: "FAILURE", url: "https://github.com/acme/app/actions/runs/5/job/1" };
const external: CheckContext = { name: "deploy", state: "ERROR", url: "https://ci.example.com/1" };

const render = (checks: CheckContext[], rerunning = false) =>
  renderToStaticMarkup(
    <MantineProvider>
      <RerunFailed pr={{ owner: "acme", name: "app" }} checks={checks} rerunning={rerunning} onRerun={async () => {}} />
    </MantineProvider>,
  );

test("rerunning is offered for failed GitHub Actions jobs, and says which failures it leaves out", () => {
  expect(render([job])).toContain("Rerun failed");
  expect(render([job])).not.toContain("rerun here");
  expect(render([job, external])).toContain("1 failed check isn&#x27;t a GitHub Actions job");
  expect(render([external])).not.toContain("Rerun failed");
  expect(render([{ ...job, state: "PENDING" }])).not.toContain("Rerun failed");
});

test("the button is loading, and can't be clicked again, while a rerun is under way", () => {
  expect(render([job])).not.toContain('data-loading="true"');
  expect(render([job], true)).toContain('data-loading="true"');
  expect(render([job], true)).toContain("disabled");
});
