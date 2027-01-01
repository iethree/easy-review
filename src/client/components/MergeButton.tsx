import { Button, Group, Popover, SegmentedControl, Stack, Text, Tooltip } from "@mantine/core";
import { IconGitMerge } from "@tabler/icons-react";
import { useState } from "react";
import { canMerge, MERGE_LABEL, type Mergeability, type MergeMethod, methodToUse } from "../../shared/merge.ts";
import type { PullRequest, ReviewEvent } from "../../shared/types.ts";
import { useDrafts } from "../drafts.ts";
import { useMergeability } from "../hooks/useMergeability.ts";
import { PR_STATE } from "../reviewMeta.ts";

interface Props {
  pr: PullRequest;
  /** Your review of it this session: approving can be what makes it mergeable. */
  reviewed: ReviewEvent | undefined;
  /** Rejects, having said why, when it couldn't be merged. */
  onMerge: (pr: PullRequest, method: MergeMethod) => Promise<void>;
}

/** Merge, on a pull request that meets every requirement; nothing at all on one that doesn't. */
export function MergeButton({ pr, reviewed, onMerge }: Props) {
  const { mergeability, recheck } = useMergeability(pr, reviewed);
  if (!canMerge(mergeability, pr.headSha)) return null;
  return <MergeConfirm pr={pr} mergeability={mergeability} onMerge={onMerge} onFailed={() => void recheck()} />;
}

/** Two steps, like approving: Merge opens the box, and the box's own button merges. */
export function MergeConfirm({
  pr,
  mergeability,
  onMerge,
  onFailed,
}: {
  pr: PullRequest;
  mergeability: Mergeability;
  onMerge: Props["onMerge"];
  onFailed: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<MergeMethod | null>(null);
  const drafts = useDrafts(pr.id).length;
  const { methods, checksUnfinished } = mergeability;
  const method = methodToUse(methods, picked);

  const merge = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onMerge(pr, method);
      setOpen(false);
    } catch {
      // onMerge has said why.
      onFailed();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popover opened={open} onChange={setOpen} width={340} position="bottom-end" shadow="md" trapFocus>
      <Popover.Target>
        <Tooltip label="All merge requirements are met">
          <Button
            size="compact-sm"
            variant="light"
            color={PR_STATE.MERGED.color}
            leftSection={<IconGitMerge size={14} stroke={2.4} />}
            onClick={() => {
              // Back to squash each time: another choice is for one merge, not a setting that sticks.
              setPicked(null);
              setOpen(!open);
            }}
            aria-expanded={open}
            aria-label={`Merge ${pr.repo}#${pr.number} (asks to confirm)`}
          >
            Merge
          </Button>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
          // A held Enter must not both open this and confirm it.
          if (e.key === "Enter" && e.repeat) e.preventDefault();
          e.stopPropagation();
        }}
      >
        <Stack gap="xs">
          <Text size="sm" fw={600}>
            Merge {pr.repo}#{pr.number} into {pr.baseRef}?
          </Text>
          {methods.length > 1 && (
            <SegmentedControl
              size="xs"
              fullWidth
              value={method}
              onChange={(value) => setPicked(value as MergeMethod)}
              data={methods.map((value) => ({ value, label: MERGE_LABEL[value].short }))}
              disabled={busy}
              aria-label="How to merge"
            />
          )}
          {checksUnfinished && (
            <Text size="xs" c="yellow.7">
              Some checks haven't passed. None of them are required.
            </Text>
          )}
          {drafts > 0 && (
            <Text size="xs" c="yellow.7">
              You have {drafts} comment{drafts === 1 ? "" : "s"} on the code that you haven't posted.
            </Text>
          )}
          <Group justify="flex-end">
            <Button
              data-autofocus
              size="compact-sm"
              color={PR_STATE.MERGED.color}
              loading={busy}
              onClick={() => void merge()}
            >
              {MERGE_LABEL[method].action}
            </Button>
          </Group>
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}
