import { Anchor, Button, Tooltip } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconLayoutKanban } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import type { AiReviewSummary } from "../../shared/aiReview.ts";
import type { PullRequest } from "../../shared/types.ts";
import { reviewToSend, sourceReview, type Assembly } from "../assembly.ts";
import type { DraftComment } from "../drafts.ts";
import { call } from "../hooks/useLocalReviews.ts";
import { rowKey } from "../reviewRows.ts";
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

/** What Send to kban posts: the draft as it stands, with where its comments came from. */
export function kbanDraft(pr: PullRequest, assembly: Assembly, drafts: readonly DraftComment[]) {
  const { draft, stale, blocked } = reviewToSend(pr, assembly, drafts);
  const comments = draft.comments.map(({ id, createdAt, ...comment }) => ({ ...comment, reviewId: sourceReview(assembly, id) }));
  return { draft: { ...draft, comments }, stale, blocked };
}

/** Your draft review: what Send to T3 Code would send. */
export function SendReviewToKban({ pr, jobs, assembly, drafts, disabled, noteStale }: {
  pr: PullRequest;
  /** Newest first. */
  jobs: readonly AiReviewSummary[];
  assembly: Assembly;
  drafts: readonly DraftComment[];
  disabled: boolean;
  noteStale: boolean;
}) {
  const { owner, name, number, target } = pr;
  const repo = `${owner}/${name}`.toLowerCase();
  // The server finds the board through a finished review of the repository.
  const newest = jobs.find((j) => j.status === "done" && `${j.owner}/${j.name}`.toLowerCase() === repo)?.id;
  const project = useKbanProject(`/api/local/kban?${new URLSearchParams({ owner, name })}`, newest);
  if (!project) return null;
  const { draft, stale, blocked } = kbanDraft(pr, assembly, drafts);
  return (
    <>
      <KbanButton
        path="/api/local/kban" body={JSON.stringify({ owner, name, number, target, project, draft })}
        sentKey={`${rowKey(pr)} ${JSON.stringify(draft)}`} disabled={disabled || blocked}
        label="Create one card with your summary and comments on the linked board"
      />
      {noteStale && stale && <StaleNote />}
    </>
  );
}

function KbanButton({ path, body, sentKey, label, disabled }: {
  path: string;
  body: string;
  /** What is being sent: once it has been, the button links to its card until this changes. */
  sentKey: string;
  label: string;
  disabled: boolean;
}) {
  const [sending, setSending] = useState(false);
  const look = { size: "xs", variant: "light", leftSection: <IconLayoutKanban size={14} /> } as const;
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
