import { Button, CopyButton, Divider, Group, Modal, Stack, Text } from "@mantine/core";
import { useState } from "react";
import type { AiReviewSummary } from "../../shared/aiReview.ts";
import { splitReview } from "../../shared/findings.ts";
import { findingKey } from "../assembly.ts";
import { useReviewDetail } from "../hooks/useLocalReviews.ts";
import { describeBatch, followUp, type SentBatch } from "../t3History.ts";
import { Markdown, ReviewScreenshots } from "./Markdown.tsx";

export function ThreadReference({ batch, badge = false }: { batch: SentBatch; badge?: boolean }) {
  return (
    <CopyButton value={batch.threadId}>
      {({ copied, copy }) => (
        <Button size="compact-xs" variant="light" color="teal" onClick={copy}
          title={`Copy thread ID · ${batch.threadId} · ${new Date(batch.sentAt).toLocaleString()}`}>
          {copied ? "Thread ID copied" : badge ? "Sent to T3" : "Copy thread ID"}
        </Button>
      )}
    </CopyButton>
  );
}

function PastReview({ job, batch }: { job: AiReviewSummary; batch: SentBatch }) {
  const [open, setOpen] = useState(false);
  const detail = useReviewDetail(open ? job : undefined);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{job.reviewerName} · Original review</summary>
      {open && (detail?.review
        ? <Original job={job} batch={batch} review={detail.review} />
        : <Text size="xs">Loading review…</Text>)}
    </details>
  );
}

function Original({ job, batch, review }: { job: AiReviewSummary; batch: SentBatch; review: string }) {
  const { prose, findings, verdict } = splitReview(review);
  return (
    <ReviewScreenshots.Provider value={job.id}>
      {verdict && <Text fw={600}>{verdict.verdict} · {verdict.summary}</Text>}
      <Markdown>{prose}</Markdown>
      {findings.map((f, i) => (
        <Stack key={findingKey(job.id, i)} gap={4}>
          <Text size="sm" fw={600}>
            {batch.keys.includes(findingKey(job.id, i)) && "Sent · "}{f.title}
          </Text>
          {f.path && <Text size="xs" ff="monospace">{f.path}{f.line && `:${f.line}`}</Text>}
          <Markdown>{f.body}</Markdown>
          {f.suggestion !== undefined && <pre>{f.suggestion}</pre>}
        </Stack>
      ))}
    </ReviewScreenshots.Provider>
  );
}

export function T3History({ history, head, reviews, jobs, rerun }: {
  history: SentBatch[];
  head: string;
  reviews: readonly AiReviewSummary[];
  jobs: readonly AiReviewSummary[];
  rerun: (ids: string[]) => Promise<void>;
}) {
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const batch = history[0];
  if (!batch) return null;
  const ids = followUp(history, head, reviews);
  const start = async () => {
    if (busy || !ids.length) return;
    setBusy(true);
    setError("");
    try {
      await rerun(ids);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start the review.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack gap={4} px="xs" py={6} style={{ borderTop: "1px solid var(--er-row-border)" }}>
      <Group gap="xs" justify="space-between">
        <Button size="compact-xs" variant="subtle" onClick={() => setOpened(true)}>
          T3 history · reviewed {batch.headSha.slice(0, 8)}
        </Button>
        {!!ids.length && (
          <Button size="compact-xs" loading={busy} variant="light" onClick={start}>
            Re-review {head.slice(0, 8)} · {ids.length} reviewer{ids.length === 1 ? "" : "s"}
          </Button>
        )}
      </Group>
      {error && <Text size="xs" c="red" role="alert">{error}</Text>}
      <Modal opened={opened} onClose={() => setOpened(false)} title="Sent to T3 Code" size="lg">
        {opened && history.map((entry) => (
          <Stack key={entry.sentAt} gap="xs" mb="md">
            <Group justify="space-between">
              <Text size="xs">{new Date(entry.sentAt).toLocaleString()} · {entry.headSha.slice(0, 10)} · {describeBatch(entry)}</Text>
              <ThreadReference batch={entry} />
            </Group>
            {[...new Set(entry.keys.map((key) => key.split(":")[0]))].map((id) => {
              const job = jobs.find((j) => j.id === id && j.headSha === entry.headSha);
              return job ? (
                <PastReview key={id} job={job} batch={entry} />
              ) : <Text key={id} size="xs" c="dimmed">Original review unavailable</Text>;
            })}
            <Divider />
          </Stack>
        ))}
      </Modal>
    </Stack>
  );
}
