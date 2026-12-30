import { Button, Checkbox, Group, Select, Stack, Text, Textarea } from "@mantine/core";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { notifications } from "@mantine/notifications";
import type { AiReviewSummary } from "../../shared/aiReview.ts";
import { SEVERITIES, type Finding } from "../../shared/findings.ts";
import type { PullRequest } from "../../shared/types.ts";
import { historyFor, recordSend, sentTo, type SentBatch } from "../t3History.ts";
import { T3History, ThreadReference } from "./T3History.tsx";
import { T3Destination } from "./T3Destination.tsx";
import { findingKey } from "../assembly.ts";
import { copyPrompt, currentSelection, selectItems, t3Prompt, type SelectedFinding, type T3Action } from "../../shared/t3Prompt.ts";

interface Picker {
  history: SentBatch[];
  sending: boolean;
  reviews: readonly AiReviewSummary[];
  selected: SelectedFinding[];
  add: (items: SelectedFinding[]) => void;
  remove: (key: string) => void;
}

const Selection = createContext<Picker | null>(null);

export function T3Review({ pr, reviews, jobs, rerun, children }: {
  pr: PullRequest;
  reviews: readonly AiReviewSummary[];
  jobs: readonly AiReviewSummary[];
  rerun: (ids: string[]) => Promise<void>;
  children: ReactNode;
}) {
  const [history, setHistory] = useState(() => historyFor(pr));
  const [sending, setSending] = useState(false);
  const [items, setItems] = useState<SelectedFinding[]>([]);
  const current = reviews.filter((r) => r.status === "done" && r.headSha === pr.headSha);
  const selected = currentSelection(items, pr.headSha, current);
  const picker: Picker = {
    history,
    sending,
    reviews: current,
    selected,
    add: (more) => setItems(selectItems(selected, more)),
    remove: (key) => setItems(selected.filter((item) => item.key !== key)),
  };
  return (
    <Selection.Provider value={picker}>
      {children}
      {selected.length > 0 ? (
        <PromptBar
          pr={pr} selected={selected} sending={sending} setSending={setSending} clear={() => setItems([])}
          record={(id) => setHistory(recordSend(pr, id, selected, reviews, history))}
        />
      ) : (
        <T3History history={history} head={pr.headSha} reviews={reviews} jobs={jobs} rerun={rerun} />
      )}
    </Selection.Provider>
  );
}

export function SentMarker({ headSha, itemKey }: { headSha: string; itemKey: string }) {
  const picker = useContext(Selection);
  const batch = picker && sentTo(picker.history, headSha, itemKey);
  return batch ? <ThreadReference batch={batch} badge /> : null;
}

export function useT3Picker(id: string, findings: Finding[]) {
  const picker = useContext(Selection);
  const review = picker?.reviews.find((r) => r.id === id);
  if (!picker || !review) return null;

  const item = (finding: Finding, index: number): SelectedFinding => ({
    key: findingKey(id, index), reviewId: id, reviewer: review.reviewerName, headSha: review.headSha, finding,
  });

  return {
    bulk: (
      <Group gap={4}>
        <Text size="xs" c="dimmed">Select for T3</Text>
        {(["all", "blocking", "suggestion"] as const).map((severity) => {
          const batch = findings.map(item).filter((i) => severity === "all" || i.finding.severity === severity);
          return (
            <Button key={severity} size="compact-xs" variant="subtle" disabled={picker.sending || !batch.length} onClick={() => picker.add(batch)}>
              {{ all: "All", blocking: "Blocking", suggestion: "Suggestions" }[severity]}
            </Button>
          );
        })}
      </Group>
    ),
    checkbox(finding: Finding, index: number) {
      const entry = item(finding, index);
      const checked = picker.selected.some((s) => s.key === entry.key);
      return (
        <Checkbox
          size="xs"
          aria-label={`Select for T3: ${finding.title}`}
          disabled={picker.sending}
          checked={checked}
          onChange={() => checked ? picker.remove(entry.key) : picker.add([entry])}
        />
      );
    },
  };
}

function PromptBar({ pr, selected, clear, sending, setSending, record }: {
  pr: PullRequest;
  selected: SelectedFinding[];
  record: (threadId: string) => void;
  clear: () => void;
  sending: boolean;
  setSending: (busy: boolean) => void;
}) {
  const sendButton = useRef<HTMLButtonElement>(null);
  const [choosing, setChoosing] = useState(false);
  const [action, setAction] = useState<T3Action>("Fix");
  const [instructions, setInstructions] = useState("");
  const [copy, setCopy] = useState<{ prompt: string; status: string } | null>(null);
  const prompt = t3Prompt(pr, selected, action, instructions);
  const counts = SEVERITIES.map((severity) => {
    const n = selected.filter((s) => s.finding.severity === severity).length;
    return n && `${n} ${severity}${n > 1 && severity !== "blocking" ? "s" : ""}`;
  }).filter(Boolean);

  return (
    <Stack p="xs" gap={6}
      onKeyDown={(e) => {
        if (!(e.metaKey || e.ctrlKey) || e.key !== "Enter" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat && !sending) sendButton.current?.click();
      }}
      style={{ borderTop: "1px solid var(--er-row-border)", maxHeight: "45%", overflow: "auto" }}>
      <Group gap="xs" justify="space-between">
        <Text size="xs" fw={600}>T3 Code · {selected.length} selected · {counts.join(" · ")}</Text>
        <Button size="compact-xs" color="gray" variant="subtle" disabled={sending} onClick={clear}>Clear</Button>
      </Group>
      <Group gap="xs">
        <Select disabled={sending} size="xs" w={135} aria-label="T3 action" allowDeselect={false}
          data={["Fix", "Investigate", "Fix and push"]} value={action} onChange={(v) => setAction(v as T3Action)} />
        <Textarea disabled={sending} size="xs" autosize minRows={1} maxRows={4} style={{ flex: "1 1 160px" }}
          placeholder="Optional instructions" aria-label="Optional instructions"
          value={instructions} onChange={(e) => setInstructions(e.currentTarget.value)} />
        <Button variant="light" size="xs" onClick={async () => {
          setCopy({ prompt, status: await copyPrompt(prompt) });
        }}>
          {copy?.prompt === prompt ? copy.status : "Copy prompt"}
        </Button>
        <Button size="xs" variant="default" disabled={sending} onClick={() => setChoosing(!choosing)}>
          {choosing ? "Hide destination" : "Choose destination"}
        </Button>
      </Group>
      {choosing && (
        <T3Destination
          pr={pr} selected={selected} action={action} instructions={instructions} sendButton={sendButton}
          sending={sending} setSending={setSending}
          onSent={(receipt) => {
            record(receipt.threadId);
            notifications.show({ color: "teal", message: receipt.delivery === "queued" ? "Queued in T3 Code" : "Sent to T3 Code" });
            clear();
          }}
        />
      )}
    </Stack>
  );
}
