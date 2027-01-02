import { ActionIcon, Alert, Button, Code, CopyButton, Group, ScrollArea, Stack, Text, Tooltip } from "@mantine/core";
import { IconAlertTriangle, IconCheck, IconCopy, IconMessageCircle, IconX } from "@tabler/icons-react";
import { useState } from "react";
import type { AiReviewSummary } from "../../shared/aiReview.ts";
import { SendReviewToKban } from "./SendToKban.tsx";
import { SendReviewToT3 } from "./T3Review.tsx";
import type { PullRequest, ReviewEvent } from "../../shared/types.ts";
import { draftMarkdown } from "../../shared/reviewMarkdown.ts";
import { clearAssembly, reviewToSend, setSummary, sourceReview, useAssembly, type Assembly } from "../assembly.ts";
import { editDraft, removeDrafts, reviewCommit, useDrafts, type DraftComment } from "../drafts.ts";
import { locksReview } from "../sessionReviews.ts";
import { EmojiTextarea } from "./EmojiTextarea.tsx";

interface Props {
  pr: PullRequest | null;
  /** Newest first. */
  jobs: readonly AiReviewSummary[];
  t3Enabled: boolean;
  kbanEnabled: boolean;
  /** Your own pull request: GitHub only takes a comment on it. */
  ownPr: boolean;
  /** Already reviewed in this session. */
  reviewed: ReviewEvent | undefined;
  onSubmit: (pr: PullRequest, event: ReviewEvent, body?: string) => Promise<void>;
  onClose: () => void;
}

/**
 * The third pane: the review you're putting together for what's on screen —
 * its summary and its comments on the code, from you or picked from Claude's
 * findings — and the buttons that send it. A diff or a repository has no pull
 * request to post it to, so there it can only be copied or sent elsewhere.
 */
export function ReviewPane({ pr, jobs, t3Enabled, kbanEnabled, ownPr, reviewed, onSubmit, onClose }: Props) {
  const assembly = useAssembly(pr?.id);
  const { summary } = assembly;
  const drafts = useDrafts(pr?.id);
  const [busy, setBusy] = useState<ReviewEvent | null>(null);
  // Approving takes two clicks, as everywhere else: the first only arms it.
  // (The pane is keyed by pull request, so moving on disarms it.)
  const [armed, setArmed] = useState(false);

  const commitProblem = reviewCommit(drafts).error;
  const hasContent = summary.trim() !== "" || drafts.length > 0;

  const send = async (event: ReviewEvent) => {
    if (!pr) return;
    setBusy(event);
    try {
      // Sent as written: an approval from here gets no emoji put in front.
      await onSubmit(pr, event, summary);
      clearAssembly(pr.id);
    } catch {
      // onSubmit has said why; what was written stays, to retry.
    } finally {
      setBusy(null);
      setArmed(false);
    }
  };

  return (
    <aside className="er-pane er-review-pane" aria-label="Your review">
      <div className="er-pane-head">
        <Group justify="space-between" wrap="nowrap">
          <Text size="sm" fw={700} truncate>
            {pr ? `Your review of ${pr.target ? pr.baseRef : `#${pr.number}`}` : "Your review"}
          </Text>
          <Tooltip label="Close the review pane">
            <ActionIcon variant="subtle" color="gray" size="sm" onClick={onClose} aria-label="Close the review pane">
              <IconX size={14} />
            </ActionIcon>
          </Tooltip>
        </Group>
      </div>

      {!pr ? (
        <Text size="sm" c="dimmed" p="md">
          Pick something to review.
        </Text>
      ) : (
        <>
          <ScrollArea style={{ flex: 1 }} type="auto">
            <Stack gap="sm" p="sm">
              <EmojiTextarea
                label="Summary"
                placeholder={ownPr ? "Notes for reviewers, or for yourself" : "What you think overall"}
                autosize
                minRows={5}
                value={summary}
                onValueChange={(text) => setSummary(pr.id, text)}
                styles={{ input: { fontSize: 13 } }}
              />

              <Text size="xs" fw={600}>
                Comments on the code · {drafts.length}
              </Text>
              {drafts.length === 0 ? (
                <Text size="xs" c="dimmed">
                  {pr.target?.kind === "repo" ? "Add" : "Comment on a line in the diff, or add"} findings from a
                  reviewer — they collect here{pr.target ? " to copy or send" : " and go up"} together.
                </Text>
              ) : (
                drafts.map((draft) => (
                  <div key={draft.id} className="er-review-pane-comment">
                    <Group justify="space-between" wrap="nowrap" gap={6}>
                      <Code fz={11} style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                        {draft.path}:{draft.startLine ? `${draft.startLine}–` : ""}
                        {draft.line}
                      </Code>
                      <ActionIcon
                        size="xs"
                        variant="subtle"
                        color="gray"
                        onClick={() => removeDrafts(pr.id, [draft.id])}
                        aria-label={`Remove the comment on ${draft.path}:${draft.line}`}
                      >
                        <IconX size={12} />
                      </ActionIcon>
                    </Group>
                    <EmojiTextarea
                      mt={6}
                      size="xs"
                      autosize
                      minRows={2}
                      value={draft.body}
                      onValueChange={(text) => editDraft(pr.id, draft.id, text)}
                      // GitHub won't take an empty comment: emptied, it goes.
                      onBlur={(e) => {
                        if (!e.currentTarget.value.trim()) removeDrafts(pr.id, [draft.id]);
                      }}
                      aria-label={`Comment on ${draft.path}:${draft.line}`}
                    />
                  </div>
                ))
              )}

              {commitProblem && (
                <Alert color="yellow" variant="light" icon={<IconAlertTriangle size={14} />} p="xs">
                  <Text size="xs">{commitProblem}</Text>
                </Alert>
              )}
            </Stack>
          </ScrollArea>

          <div className="er-review-pane-actions">
            {pr.target ? null : locksReview(reviewed) ? (
              <Text size="xs" c="dimmed" ta="center">
                Reviewed. If it was re-requested, refresh to review again.
              </Text>
            ) : (
              <Group gap={6} grow>
                <Button
                  size="xs"
                  variant="default"
                  leftSection={<IconMessageCircle size={14} />}
                  loading={busy === "COMMENT"}
                  disabled={!hasContent || commitProblem !== null || busy !== null}
                  onClick={() => void send("COMMENT")}
                >
                  Comment
                </Button>
                {!ownPr && (
                  <Button
                    size="xs"
                    variant="light"
                    color="orange"
                    loading={busy === "REQUEST_CHANGES"}
                    // GitHub wants words with a change request.
                    disabled={summary.trim() === "" || commitProblem !== null || busy !== null}
                    onClick={() => void send("REQUEST_CHANGES")}
                  >
                    Request changes
                  </Button>
                )}
                {!ownPr && (
                  <Button
                    size="xs"
                    color="teal"
                    variant={armed ? "filled" : "light"}
                    leftSection={<IconCheck size={14} />}
                    loading={busy === "APPROVE"}
                    disabled={commitProblem !== null || busy !== null}
                    onClick={() => (armed ? void send("APPROVE") : setArmed(true))}
                  >
                    {armed ? "Confirm" : "Approve"}
                  </Button>
                )}
              </Group>
            )}
            <div className="er-review-pane-send">
              {t3Enabled && (
                <SendReviewToT3
                  key={pr.headSha}
                  pr={pr}
                  jobs={jobs}
                  assembly={assembly}
                  drafts={drafts}
                  disabled={busy !== null}
                  disarmApproval={() => setArmed(false)}
                />
              )}
              {kbanEnabled && (
                <SendReviewToKban
                  pr={pr}
                  jobs={jobs}
                  assembly={assembly}
                  drafts={drafts}
                  disabled={busy !== null}
                  // Send to T3 Code says it already.
                  noteStale={!t3Enabled}
                />
              )}
              <CopyReview pr={pr} jobs={jobs} assembly={assembly} drafts={drafts} />
            </div>
          </div>
        </>
      )}
    </aside>
  );
}

/** Your draft as Markdown: the same as a kban card of it, and there whatever is switched on. */
export function CopyReview({ pr, jobs, assembly, drafts }: {
  pr: PullRequest;
  jobs: readonly AiReviewSummary[];
  assembly: Assembly;
  drafts: readonly DraftComment[];
}) {
  const { draft, empty } = reviewToSend(pr, assembly, drafts);
  const markdown = draftMarkdown(pr, draft, ({ id }) => {
    const source = sourceReview(assembly, id);
    return jobs.find((j) => j.id === source)?.reviewerName;
  });
  return (
    <CopyButton value={markdown}>
      {({ copied, copy }) => (
        <Tooltip label="Copy your summary and comments as Markdown">
          <Button
            size="xs" variant="light" color={copied ? "teal" : undefined} disabled={empty} onClick={copy}
            leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          >
            {copied ? "Copied" : "Copy review"}
          </Button>
        </Tooltip>
      )}
    </CopyButton>
  );
}
