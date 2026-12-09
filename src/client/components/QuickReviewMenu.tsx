import { Loader, Menu, Text } from "@mantine/core";
import { IconAlertTriangle, IconArchive, IconArchiveOff, IconCheck, IconRobot } from "@tabler/icons-react";
import { isActive, type AiReviewSummary, type Reviewer } from "../../shared/aiReview.ts";
import type { PullRequest } from "../../shared/types.ts";
import type { DesktopMenuItem } from "../desktop.ts";
import { reviewStanding } from "../reviewStanding.ts";
import { rowName } from "../reviewRows.ts";
import { ReviewerIcon } from "./ReviewerIcon.tsx";
import { VERDICT_LOOK } from "./Verdict.tsx";

/** What the menu can do to a row: each is left out when the list doesn't offer it. */
export interface RowMenuActions {
  /** Step one of approving: select the row and open its confirmation. */
  approve?: { can: (pr: PullRequest) => boolean; ask: (pr: PullRequest) => void };
  /** Archive the row, or bring it back when `archived`. */
  archive?: { archived: boolean; toggle: (pr: PullRequest) => void };
  /** Present only when local Claude reviews are available. */
  review?: {
    reviewers: Reviewer[];
    /** The pull request's reviews, the latest by each reviewer. */
    reviews: AiReviewSummary[];
    onStart: (pr: PullRequest, reviewerId: string) => void;
  };
}

interface Props extends RowMenuActions {
  /** The pull request right-clicked, and where: null when closed. */
  at: { pr: PullRequest; x: number; y: number } | null;
  onClose: () => void;
}

/** True when the menu would hold something for this row. */
export function hasRowMenu(pr: PullRequest, { approve, archive, review }: RowMenuActions): boolean {
  return (approve !== undefined && !pr.target) || archive !== undefined || review !== undefined;
}

/**
 * The same menu as QuickReviewMenu, as items for a native one in the desktop
 * app. A reviewer that has reviewed the pull request is checked, and says how
 * it went; one at it now can't be picked.
 */
export function rowMenuItems(pr: PullRequest, { approve, archive, review }: RowMenuActions): DesktopMenuItem[] {
  const items: DesktopMenuItem[] = [];
  if (approve && !pr.target) {
    items.push({ id: "approve", label: "Approve…", accelerator: "Enter", enabled: approve.can(pr) });
  }
  if (archive) {
    items.push({ id: "archive", label: archive.archived ? "Unarchive" : "Archive", accelerator: "Shift+H" });
  }
  if (review) {
    if (items.length > 0) items.push({ type: "separator" });
    const reviewers = review.reviewers.map((r): DesktopMenuItem => {
      const job = review.reviews.find((j) => j.reviewerId === r.id);
      if (!job) return { id: `review:${r.id}`, label: r.name };
      if (isActive(job.status)) return { id: `review:${r.id}`, label: `${r.name} — reviewing…`, enabled: false };
      const standing = reviewStanding(job, pr.headSha);
      const word = standing.kind === "verdict" ? VERDICT_LOOK[standing.verdict].label : standing.label;
      return {
        id: `review:${r.id}`,
        label: `${r.name} — ${word}${standing.stale ? ", of an older commit" : ""}`,
        checked: job.status === "done",
      };
    });
    items.push({
      label: "Review",
      submenu: reviewers.length > 0 ? reviewers : [{ label: "No reviewers yet — add them in Settings", enabled: false }],
    });
  }
  return items;
}

/** Do what the native menu's item `id` (from rowMenuItems) says. */
export function runRowMenuItem(id: string, pr: PullRequest, { approve, archive, review }: RowMenuActions): void {
  if (id === "approve") approve?.ask(pr);
  else if (id === "archive") archive?.toggle(pr);
  else if (id.startsWith("review:")) review?.onStart(pr, id.slice("review:".length));
}

/**
 * A pull request's context menu in the list: approve it, archive it, or start
 * any reviewer on it from the Review submenu. There a ✓ marks those that have
 * reviewed it already (picking one runs it again), and a spinner those at it now.
 */
export function QuickReviewMenu({ at, approve, archive, review, onClose }: Props) {
  const pr = at?.pr;
  // A diff or a repository has no pull request to approve.
  const showApprove = approve !== undefined && pr !== undefined && !pr.target;
  return (
    <Menu opened={at !== null} onChange={(open) => !open && onClose()} position="bottom-start" offset={2} width={220} shadow="md" radius="md">
      <Menu.Target>
        {/* Where the pointer was: the menu hangs from here. */}
        <div style={{ position: "fixed", left: at?.x ?? 0, top: at?.y ?? 0, width: 0, height: 0 }} />
      </Menu.Target>
      <Menu.Dropdown>
        {pr && <Menu.Label>{rowName(pr)}</Menu.Label>}
        {pr && showApprove && (
          <Menu.Item
            leftSection={<IconCheck size={14} color="var(--mantine-color-teal-6)" />}
            rightSection={<Shortcut>Enter</Shortcut>}
            disabled={!approve.can(pr)}
            onClick={() => approve.ask(pr)}
          >
            Approve…
          </Menu.Item>
        )}
        {pr && archive && (
          <Menu.Item
            leftSection={archive.archived ? <IconArchiveOff size={14} /> : <IconArchive size={14} />}
            rightSection={<Shortcut>⇧H</Shortcut>}
            onClick={() => archive.toggle(pr)}
          >
            {archive.archived ? "Unarchive" : "Archive"}
          </Menu.Item>
        )}
        {pr && review && (
          <>
            {(showApprove || archive) && <Menu.Divider />}
            <Menu.Sub position="right-start" offset={4}>
              <Menu.Sub.Target>
                <Menu.Sub.Item leftSection={<IconRobot size={14} />}>Review</Menu.Sub.Item>
              </Menu.Sub.Target>
              <Menu.Sub.Dropdown miw={220}>
                {review.reviewers.length === 0 && (
                  <Text size="xs" c="dimmed" px="sm" py={6}>
                    No reviewers yet — add them in Settings.
                  </Text>
                )}
                {review.reviewers.map((r) => {
                  const job = review.reviews.find((j) => j.reviewerId === r.id);
                  const running = job !== undefined && isActive(job.status);
                  return (
                    <Menu.Item
                      key={r.id}
                      leftSection={<StatusMark id={r.id} review={job} headSha={pr.headSha} />}
                      rightSection={running ? <Shortcut>reviewing</Shortcut> : undefined}
                      disabled={running}
                      onClick={() => review.onStart(pr, r.id)}
                    >
                      {r.name}
                    </Menu.Item>
                  );
                })}
              </Menu.Sub.Dropdown>
            </Menu.Sub>
          </>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

function Shortcut({ children }: { children: string }) {
  return (
    <Text size="10px" c="dimmed">
      {children}
    </Text>
  );
}

function StatusMark({ id, review, headSha }: { id: string; review: AiReviewSummary | undefined; headSha: string }) {
  if (review && isActive(review.status)) return <Loader size={14} />;
  if (review?.status === "done") {
    // Yellow when it was of an older commit, as on the row's count.
    const stale = headSha !== "" && review.headSha !== headSha;
    // Its verdict, once it gives one, of this commit.
    if (review.verdict && !stale) {
      const look = VERDICT_LOOK[review.verdict];
      return <look.Icon size={14} color={`var(--mantine-color-${look.color}-6)`} aria-label={look.label} />;
    }
    return <IconCheck size={14} color={`var(--mantine-color-${stale ? "yellow" : "teal"}-6)`} />;
  }
  if (review?.status === "failed") return <IconAlertTriangle size={14} color="var(--mantine-color-red-6)" />;
  return <ReviewerIcon id={id} fallback="var(--mantine-color-dimmed)" />;
}
