import { Button, Group, Modal, Select, Stack, Text, Textarea } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconSend } from "@tabler/icons-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { AiReviewSummary } from "../../shared/aiReview.ts";
import { copyPrompt, t3Prompt, type T3Action, type T3Draft } from "../../shared/t3Prompt.ts";
import type { PullRequest } from "../../shared/types.ts";
import { stillAdded, type Assembly } from "../assembly.ts";
import type { DraftComment } from "../drafts.ts";
import { historyFor, recordSend, sentTo, subscribeToSends, type SentBatch } from "../t3History.ts";
import { T3History, ThreadReference } from "./T3History.tsx";
import { T3Destination } from "./T3Destination.tsx";

const Sent = createContext<SentBatch[]>([]);

/** The preview keeps the history visible even when the review sidebar is closed. */
export function T3Review({ pr, reviews, jobs, rerun, children }: {
  pr: PullRequest;
  reviews: readonly AiReviewSummary[];
  jobs: readonly AiReviewSummary[];
  rerun: (ids: string[]) => Promise<void>;
  children: ReactNode;
}) {
  const [history, setHistory] = useState(() => historyFor(pr));
  useEffect(() => subscribeToSends(pr, setHistory), [pr]);
  return (
    <Sent.Provider value={history}>
      {children}
      <T3History history={history} head={pr.headSha} reviews={reviews} jobs={jobs} rerun={rerun} />
    </Sent.Provider>
  );
}

export function SentMarker({ headSha, itemKey }: { headSha: string; itemKey: string }) {
  const batch = sentTo(useContext(Sent), headSha, itemKey);
  return batch ? <ThreadReference batch={batch} badge /> : null;
}

interface SendProps {
  pr: PullRequest;
  assembly: Assembly;
  drafts: DraftComment[];
  jobs: readonly AiReviewSummary[];
  disabled: boolean;
  disarmApproval: () => void;
}

export function SendReviewToT3({ pr, assembly, drafts, jobs, disabled, disarmApproval }: SendProps) {
  const [opened, setOpened] = useState(false);
  const comments = drafts.filter((d) => d.body.trim());
  const draft = { headSha: pr.headSha, summary: assembly.summary, comments };
  const stale = comments.some((d) => d.commitId !== pr.headSha);
  const empty = !assembly.summary.trim() && !comments.length;
  const blocked = disabled || empty || stale || !pr.headSha;
  return (
    <>
      <Button
        mt={6} fullWidth size="xs" variant="light" leftSection={<IconSend size={14} />}
        disabled={blocked}
        onClick={() => { disarmApproval(); setOpened(true); }}
      >
        Send to T3 Code
      </Button>
      {stale && <Text size="xs" mt={4} c="dimmed">Remove comments on older commits before sending to T3.</Text>}
      {opened && !blocked && (
        <SendDialog
          pr={pr}
          draft={draft}
          onClose={() => setOpened(false)}
          onSent={(id) => {
            recordSend(pr, id, stillAdded(assembly, comments), jobs, draft);
            setOpened(false);
          }}
        />
      )}
    </>
  );
}

function SendDialog({ pr, draft, onClose, onSent }: {
  pr: PullRequest;
  draft: T3Draft;
  onClose: () => void;
  onSent: (threadId: string) => void;
}) {
  const sendButton = useRef<HTMLButtonElement>(null);
  const [sending, setSending] = useState(false);
  const [action, setAction] = useState<T3Action>("Fix");
  const [instructions, setInstructions] = useState("");
  const [copy, setCopy] = useState<{ prompt: string; status: string } | null>(null);
  const prompt = t3Prompt(pr, draft, action, instructions);
  const count = draft.comments.length;
  const contents = [
    draft.summary.trim() && "summary",
    count && `${count} line comment${count === 1 ? "" : "s"}`,
  ].filter(Boolean).join(" and ");

  return (
    <Modal
      opened title="Send review to T3 Code" size="lg" onClose={onClose}
      withCloseButton={!sending} closeOnEscape={!sending} closeOnClickOutside={!sending}
      onKeyDown={(e) => {
        // Keep the review and navigation shortcuts behind the dialog inactive.
        e.stopPropagation();
        if (!(e.metaKey || e.ctrlKey) || e.key !== "Enter" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        if (!e.repeat && !sending) sendButton.current?.click();
      }}
    >
      <Stack gap="sm">
        <Text size="sm">
          Send your {contents} for <b>{pr.repo}#{pr.number}</b>. Your drafts stay here. This won’t submit a GitHub review.
        </Text>
        <Group align="end" gap="xs">
          <Select disabled={sending} size="xs" label="Action" allowDeselect={false}
            data={["Fix", "Investigate", "Fix and push"]} value={action} onChange={(v) => setAction(v as T3Action)} />
          <Button variant="default" size="xs" onClick={async () => {
            setCopy({ prompt, status: await copyPrompt(prompt) });
          }}>
            {copy?.prompt === prompt ? copy.status : "Copy prompt"}
          </Button>
        </Group>
        <Textarea disabled={sending} size="xs" autosize minRows={2} maxRows={5}
          label="Optional instructions" maxLength={20000}
          value={instructions} onChange={(e) => setInstructions(e.currentTarget.value)} />
        <T3Destination
          pr={pr} draft={draft} action={action} instructions={instructions} sendButton={sendButton}
          sending={sending} setSending={setSending}
          onSent={(receipt) => {
            onSent(receipt.threadId);
            notifications.show({ position: "top-center", color: "teal", message: receipt.delivery === "queued" ? "Queued in T3 Code" : "Sent to T3 Code" });
          }}
        />
      </Stack>
    </Modal>
  );
}
