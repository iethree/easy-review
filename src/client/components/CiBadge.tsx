import { Anchor, Button, Group, HoverCard, Loader, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { type Icon, IconAlertTriangle, IconCheck, IconMinus, IconPointFilled, IconRefresh, IconX } from "@tabler/icons-react";
import { useContext, useRef, useState } from "react";
import { failedRuns } from "../../shared/checks.ts";
import { fetchChecks } from "../api.ts";
import { UpdateCiContext } from "../ciUpdates.ts";
import { rerunAndRefresh } from "../rerunChecks.ts";
import { DotMatrixEq } from "./Loading.tsx";
import type { CheckContext, CheckState, PullRequest } from "../../shared/types.ts";

// Bare, bold marks with nothing round them, plain at a glance: so checks
// never look like a review's verdict, which is a solid disc with a mark in it.
const VISUALS: Record<CheckState, { color: string; Icon: Icon; label: string }> = {
  SUCCESS: { color: "teal", Icon: IconCheck, label: "All checks passed" },
  FAILURE: { color: "red", Icon: IconX, label: "Checks failed" },
  ERROR: { color: "orange", Icon: IconAlertTriangle, label: "Checks errored" },
  PENDING: { color: "yellow", Icon: IconPointFilled, label: "Checks running" },
  EXPECTED: { color: "yellow", Icon: IconPointFilled, label: "Checks expected" },
  NONE: { color: "gray", Icon: IconMinus, label: "No checks" },
};

interface CheckNames {
  contexts: CheckContext[];
  complete: boolean;
}

/**
 * Check names are not in the queue payload — fetching them for every pull
 * request costs seconds. They load when someone opens this card, and again
 * each time it's opened, since checks finish and are rerun; what was there
 * before shows meanwhile.
 */
function useCheckNames(pr: PullRequest) {
  const [names, setNames] = useState<CheckNames | null>(null);
  const [loading, setLoading] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const updateCi = useContext(UpdateCiContext);
  // Only the latest answer counts: names read before a rerun can land after it.
  const requestId = useRef(0);

  const load = async () => {
    if (loading || rerunning || pr.ci.namesComplete) return;
    const id = ++requestId.current;
    setLoading(true);
    try {
      const next = await fetchChecks(pr);
      if (id === requestId.current) setNames(next);
    } catch {
      /* Asked again the next time it's opened. */
    } finally {
      setLoading(false);
    }
  };

  const rerun = async (runIds: number[]) => {
    if (rerunning) return;
    requestId.current++;
    setRerunning(true);
    try {
      const { refreshed, problem } = await rerunAndRefresh(pr, runIds);
      if (refreshed) {
        setNames({ contexts: refreshed.contexts, complete: refreshed.complete });
        updateCi(pr, refreshed.ci);
      }
      if (problem) {
        notifications.show({ color: "yellow", title: "Some checks weren't rerun", message: problem, autoClose: 7000 });
      }
    } catch (err) {
      notifications.show({
        color: "red",
        title: "Couldn't rerun the checks",
        message: err instanceof Error ? err.message : "Unknown error",
        autoClose: 7000,
      });
    } finally {
      setRerunning(false);
    }
  };

  return { contexts: names?.contexts ?? null, complete: names?.complete ?? true, loading, load, rerunning, rerun };
}

/** Keyed by commit: its names, and a rerun under way, are never another pull request's or commit's. */
export function CiBadge({ pr }: { pr: PullRequest }) {
  return <CommitCiBadge key={`${pr.id}:${pr.headSha}`} pr={pr} />;
}

function CommitCiBadge({ pr }: { pr: PullRequest }) {
  const ci = pr.ci;
  const names = useCheckNames(pr);
  const visual = VISUALS[ci.state] ?? VISUALS.NONE;
  const { Icon } = visual;

  // Just a number by the icon, which says what it counts: whatever needs
  // attention first, and a green run its size. In words for screen readers.
  const [count, words] =
    ci.total === 0
      ? [null, "No checks"]
      : ci.failed > 0
        ? [ci.failed, `${ci.failed} failing`]
        : ci.pending > 0
          ? [ci.pending, `${ci.pending} running`]
          : [ci.passed, `${ci.passed} passed`];

  return (
    <HoverCard
      width={330}
      shadow="md"
      openDelay={180}
      closeDelay={80}
      position="bottom-start"
      onOpen={() => void names.load()}
      withinPortal
    >
      <HoverCard.Target>
        <Group gap={3} wrap="nowrap" style={{ cursor: "default" }} aria-label={`Checks: ${words}`} role="img">
          {ci.state === "PENDING" || ci.state === "EXPECTED" ? (
            // Checks still running bounce, like a review in progress.
            <span className="er-ci-running">
              <DotMatrixEq bars={5} height={14} pitch={3} color={`var(--mantine-color-${visual.color}-6)`} />
            </span>
          ) : (
            <Icon size={18} stroke={3} color={`var(--mantine-color-${visual.color}-6)`} />
          )}
          {count !== null && (
            <Text size="xs" c={ci.failed > 0 ? "red.6" : "dimmed"} fw={ci.failed > 0 ? 600 : 400}>
              {count}
            </Text>
          )}
        </Group>
      </HoverCard.Target>

      <HoverCard.Dropdown>
        <Stack gap={6}>
          <Group justify="space-between" wrap="nowrap">
            <Text size="sm" fw={600}>
              {visual.label}
            </Text>
            <Text size="xs" c="dimmed">
              {ci.total} check{ci.total === 1 ? "" : "s"}
            </Text>
          </Group>

          <Group gap={10} wrap="wrap">
            <Count value={ci.passed} label="passed" color="teal" />
            <Count value={ci.failed} label="failed" color="red" />
            <Count value={ci.pending} label="running" color="yellow" />
            <Count value={ci.skipped} label="skipped" color="gray" />
          </Group>

          {ci.total === 0 ? (
            <Text size="xs" c="dimmed">
              This pull request has no status checks.
            </Text>
          ) : ci.failed === 0 && ci.pending === 0 ? (
            <Text size="xs" c="dimmed">
              Nothing needs your attention.
            </Text>
          ) : names.loading && !names.contexts ? (
            <Group gap={6}>
              <Loader size={12} />
              <Text size="xs" c="dimmed">
                Loading check names…
              </Text>
            </Group>
          ) : names.contexts && names.contexts.length > 0 ? (
            names.contexts.map((ctx, i) => {
              const v = VISUALS[ctx.state] ?? VISUALS.NONE;
              const CtxIcon = v.Icon;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: check names can repeat; the index tells them apart
                <Group key={`${ctx.name}:${i}`} gap={6} wrap="nowrap">
                  <CtxIcon size={13} color={`var(--mantine-color-${v.color}-6)`} stroke={2.2} />
                  {ctx.url ? (
                    <Anchor href={ctx.url} target="_blank" size="xs" lineClamp={1}>
                      {ctx.name}
                    </Anchor>
                  ) : (
                    <Text size="xs" lineClamp={1}>
                      {ctx.name}
                    </Text>
                  )}
                </Group>
              );
            })
          ) : (
            <Text size="xs" c="dimmed">
              {ci.failed > 0
                ? `${ci.failed} check${ci.failed === 1 ? "" : "s"} failing.`
                : `${ci.pending} check${ci.pending === 1 ? "" : "s"} still running.`}
            </Text>
          )}

          {names.contexts && !names.complete && (
            <Text size="10px" c="dimmed" fs="italic">
              Showing the first {names.contexts.length}.
            </Text>
          )}

          {names.contexts && ci.failed > 0 && (
            <RerunFailed pr={pr} checks={names.contexts} rerunning={names.rerunning} onRerun={names.rerun} />
          )}
        </Stack>
      </HoverCard.Dropdown>
    </HoverCard>
  );
}

/** Starts the listed failures again. Nothing when none are listed; says so when some aren't GitHub Actions jobs. */
export function RerunFailed({
  pr,
  checks,
  rerunning,
  onRerun,
}: {
  pr: Pick<PullRequest, "owner" | "name">;
  checks: readonly CheckContext[];
  rerunning: boolean;
  onRerun: (runIds: number[]) => Promise<void>;
}) {
  const { runIds, elsewhere } = failedRuns(checks, pr.owner, pr.name);
  return (
    <>
      {runIds.length > 0 && (
        <Button
          size="compact-xs"
          variant="light"
          leftSection={<IconRefresh size={13} />}
          loading={rerunning}
          onClick={(e) => {
            // The card is inside the row, and a click on the row selects it.
            e.stopPropagation();
            void onRerun(runIds);
          }}
          style={{ alignSelf: "flex-start" }}
        >
          Rerun failed
        </Button>
      )}
      {elsewhere > 0 && (
        <Text size="10px" c="dimmed" fs="italic">
          {elsewhere} failed check{elsewhere === 1 ? " isn't a GitHub Actions job" : "s aren't GitHub Actions jobs"}, so
          can't be rerun here.
        </Text>
      )}
    </>
  );
}

function Count({ value, label, color }: { value: number; label: string; color: string }) {
  if (value === 0) return null;
  return (
    <Text size="xs" c={color === "gray" ? "dimmed" : `${color}.6`}>
      <Text span fw={700} fz="inherit" c="inherit">
        {value}
      </Text>{" "}
      {label}
    </Text>
  );
}
