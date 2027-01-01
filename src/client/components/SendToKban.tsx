import { Anchor, Button, Tooltip } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconLayoutKanban } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { prKey, type AiReviewSummary } from "../../shared/aiReview.ts";
import type { PullRequest } from "../../shared/types.ts";
import { reviewToSend, sourceReview, type Assembly } from "../assembly.ts";
import type { DraftComment } from "../drafts.ts";
import { call } from "../hooks/useLocalReviews.ts";
import { StaleNote } from "./T3Review.tsx";

/** The card each thing sent went to, so that closing the pane or tab doesn't invite a second send. */
const cards = new Map<string, string>();

/** The linked board, asked for again whenever `trigger` changes; with none, it isn't asked for. */
function useKbanProject(path: string, trigger: string | undefined) {
  const [project, setProject] = useState<string | null>(null);
  useEffect(() => {
    if (!trigger) return;
    const controller = new AbortController();
    call<{ project: string | null }>(path, { signal: controller.signal })
      .then((result) => setProject(result.project))
      .catch(() => {});
    return () => controller.abort();
  }, [path, trigger]);
  return project;
}

/** Every finding of a diff's or a repository's review. */
export function SendToKban({ reviewId, count }: { reviewId: string; count: number }) {
  const path = `/api/local/reviews/${reviewId}/kban`;
  const project = useKbanProject(path, reviewId);
  if (!project) return null;
  return (
    <KbanButton
      size="compact-xs" path={path} body={JSON.stringify({ project })} sentKey={reviewId}
      label={`Create one card with ${count === 1 ? "this finding" : `all ${count} findings`} on the linked board`}
    />
  );
}

/** What Send to kban posts for a pull request: the draft as it stands, with where its comments came from. */
export function kbanDraft(pr: PullRequest, assembly: Assembly, drafts: readonly DraftComment[]) {
  const { draft, stale, blocked } = reviewToSend(pr, assembly, drafts);
  const comments = draft.comments.map(({ id, createdAt, ...comment }) => ({ ...comment, reviewId: sourceReview(assembly, id) }));
  return { draft: { ...draft, comments }, stale, blocked };
}

/** Your draft review of a pull request: what Send to T3 Code would send. */
export function SendReviewToKban({ pr, jobs, assembly, drafts, disabled, noteStale }: {
  pr: PullRequest;
  /** Newest first. */
  jobs: readonly AiReviewSummary[];
  assembly: Assembly;
  drafts: readonly DraftComment[];
  disabled: boolean;
  noteStale: boolean;
}) {
  const { owner, name, number } = pr;
  const repo = `${owner}/${name}`.toLowerCase();
  // The server finds the board through a finished review of the repository.
  const newest = jobs.find((j) => j.status === "done" && `${j.owner}/${j.name}`.toLowerCase() === repo)?.id;
  const project = useKbanProject(`/api/local/kban?${new URLSearchParams({ owner, name })}`, newest);
  if (!project) return null;
  const { draft, stale, blocked } = kbanDraft(pr, assembly, drafts);
  return (
    <>
      <KbanButton
        size="xs" path="/api/local/kban" body={JSON.stringify({ owner, name, number, project, draft })}
        sentKey={`${prKey(pr)} ${JSON.stringify(draft)}`} disabled={disabled || blocked}
        label="Create one card with your summary and comments on the linked board"
      />
      {noteStale && stale && <StaleNote />}
    </>
  );
}

function KbanButton({ size, path, body, sentKey, label, disabled = false }: {
  size: "xs" | "compact-xs";
  path: string;
  body: string;
  /** What is being sent: once it has been, the button links to its card until this changes. */
  sentKey: string;
  label: string;
  disabled?: boolean;
}) {
  const [sending, setSending] = useState(false);
  const look = { size, variant: "light", leftSection: <IconLayoutKanban size={size === "xs" ? 14 : 13} /> } as const;
  const card = cards.get(sentKey);
  if (card) {
    return <Button {...look} component="a" href={card} target="_blank" rel="noreferrer">View kban card ↗</Button>;
  }

  async function send() {
    setSending(true);
    try {
      const { url } = await call<{ url: string }>(path, { method: "POST", body });
      cards.set(sentKey, url);
      notifications.show({
        color: "teal",
        message: <Anchor size="sm" href={url} target="_blank" rel="noreferrer">Open new kban card ↗</Anchor>,
      });
    } catch (error) {
      notifications.show({ color: "red", title: "Couldn’t send to kban", message: (error as Error).message });
    } finally {
      setSending(false);
    }
  }

  return (
    <Tooltip label={label}>
      <Button {...look} onClick={send} loading={sending} disabled={disabled}>Send to kban</Button>
    </Tooltip>
  );
}
