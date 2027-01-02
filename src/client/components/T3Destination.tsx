import { Button, Group, Select, Stack, Switch, Text, TextInput } from "@mantine/core";
import { useEffect, useRef, useState, type RefObject } from "react";
import { matchThread, type Destination, type T3Project, type T3Receipt } from "../../shared/t3.ts";
import type { PullRequest } from "../../shared/types.ts";
import type { T3Action, T3Draft } from "../../shared/t3Prompt.ts";
import { call } from "../hooks/useLocalReviews.ts";
import { readPersisted } from "../persisted.ts";
import { rowKey } from "../reviewRows.ts";

function parseDestination(value: unknown): Destination | undefined {
  const saved = value as Partial<Destination> | null;
  if (typeof saved?.path === "string" && typeof saved.threadId === "string") {
    return { path: saved.path, threadId: saved.threadId };
  }
}

/** Discover threads only when the sidebar dialog opens. */
export function T3Destination({ pr, draft, action, instructions, sendButton, sending, setSending, onSent }: {
  pr: PullRequest;
  draft: T3Draft;
  action: T3Action;
  instructions: string;
  sendButton: RefObject<HTMLButtonElement | null>;
  sending: boolean;
  setSending: (busy: boolean) => void;
  onSent: (receipt: T3Receipt) => void;
}) {
  const { owner, name, number } = pr;
  // The row is made afresh as its reviews progress; what it's of stays the same object.
  const [target] = useState(pr.target);
  const [newThread, setNewThread] = useState(false);
  const pending = useRef(false);
  const key = `easy-review.t3.destination.v1:${rowKey(pr)}`;
  const [saved, setSaved] = useState<Destination | null>(() => {
    try {
      return readPersisted(localStorage.getItem(key), parseDestination, null);
    } catch {
      return null;
    }
  });
  // A successful send closes the dialog in this same event, before an effect can save it.
  function remember(destination: Destination | null) {
    setSaved(destination);
    try {
      if (destination) localStorage.setItem(key, JSON.stringify(destination));
      else localStorage.removeItem(key);
    } catch {
      // Storage is optional.
    }
  }
  const [path, setPath] = useState(saved?.path ?? "");
  const [lookup, setLookup] = useState({ path });
  const [project, setProject] = useState<T3Project | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setProject(null);
    call<T3Project>("/api/local/t3/threads", {
      method: "POST", body: JSON.stringify({ owner, name, number, target, path: lookup.path }), signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      setProject(result);
      setPath(result.path);
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err.message);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [owner, name, number, target, lookup]);

  const threadId = !newThread && project ? matchThread(project, saved) : null;
  const send = async () => {
    if (pending.current || !project || (!newThread && !threadId)) return;
    pending.current = true;
    setSending(true);
    setError("");
    try {
      const receipt = await call<T3Receipt>("/api/local/t3/send", {
        method: "POST",
        body: JSON.stringify({
          owner, name, number, target, draft, path: project.path, threadId, newThread, action, instructions,
        }),
      });
      if (!receipt.threadId || !["queued", "started"].includes(receipt.delivery)) throw new Error("Delivery unconfirmed.");
      remember({ path: project.path, threadId: receipt.threadId });
      onSent(receipt);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Delivery unconfirmed.";
      setError(`${message} Check T3 before retrying.`);
    } finally {
      pending.current = false;
      setSending(false);
    }
  };
  return (
    <Stack gap={6}>
      <Group gap="xs" align="end">
        <TextInput size="xs" style={{ flex: 1 }} label="Project checkout" placeholder="T3 checkout path"
          value={path} disabled={loading || sending} onChange={(e) => { setPath(e.currentTarget.value); setProject(null); }} />
        <Button size="xs" variant="light" disabled={sending} loading={loading} onClick={() => setLookup({ path })}>
          {project ? "Refresh" : "Find threads"}
        </Button>
        {saved && <Button disabled={sending} size="compact-xs" variant="subtle" onClick={() => {
          remember(null);
          setPath("");
          setLookup({ path: "" });
        }}>Forget choice</Button>}
      </Group>
      {error && <Text size="xs" c="red" role="alert">{error} You can still copy the prompt.</Text>}
      {project && !newThread && (
        <Select disabled={sending}
          label="Thread" size="xs" searchable allowDeselect={false}
          placeholder={saved ? "Saved thread unavailable. Choose a thread" : "Choose a thread"}
          nothingFoundMessage="No matching threads"
          data={project.threads.map((t) => ({
            value: t.id, label: `${t.linked ? "PR · " : ""}${t.title} · ${t.id.slice(0, 8)}`,
          }))}
          value={threadId}
          onChange={(id) => { if (id) remember({ path: project.path, threadId: id }); }}
        />
      )}
      {project && (
        <Group gap="xs" justify="space-between">
          <Switch size="xs" label="New thread" disabled={sending} checked={newThread}
            onChange={(e) => setNewThread(e.currentTarget.checked)} />
          <Text size="xs" c="dimmed">
            {newThread ? "New worktree at " : "Reviewed "}{pr.headSha.slice(0, 10)}
          </Text>
          <Button ref={sendButton} size="xs" loading={sending} disabled={!newThread && !threadId}
            title="⌘/Ctrl + Enter" onClick={send}>Send to T3 Code</Button>
        </Group>
      )}
    </Stack>
  );
}
