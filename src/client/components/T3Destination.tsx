import { Button, Group, Select, Stack, Text, TextInput } from "@mantine/core";
import { useEffect, useState } from "react";
import { matchThread, type Destination, type T3Project } from "../../shared/t3.ts";
import type { PullRequest } from "../../shared/types.ts";
import { call } from "../hooks/useLocalReviews.ts";
import { usePersistentState } from "../hooks/usePersistentState.ts";

function parseDestination(value: unknown): Destination | undefined {
  const saved = value as Partial<Destination> | null;
  if (typeof saved?.path === "string" && typeof saved.threadId === "string") {
    return { path: saved.path, threadId: saved.threadId };
  }
}

/** Mounted on demand so selecting and copying findings never requires the CLI. */
export function T3Destination({ pr, reviewId }: { pr: PullRequest; reviewId: string }) {
  const [saved, remember] = usePersistentState<Destination | null>(
    `easy-review.t3.destination.v1:${pr.repo.toLowerCase()}#${pr.number}`, null, parseDestination,
  );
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
      method: "POST", body: JSON.stringify({ reviewId, path: lookup.path }), signal: controller.signal,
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
  }, [reviewId, lookup]);

  const threadId = project && matchThread(project, saved);
  return (
    <Stack gap={6}>
      <Group gap="xs">
        <TextInput size="xs" style={{ flex: 1 }} aria-label="T3 project checkout" placeholder="T3 checkout path"
          value={path} disabled={loading} onChange={(e) => { setPath(e.currentTarget.value); setProject(null); }} />
        <Button size="xs" variant="light" loading={loading} onClick={() => setLookup({ path })}>
          {project ? "Refresh" : "Find threads"}
        </Button>
        {saved && <Button size="compact-xs" variant="subtle" onClick={() => {
          remember(null);
          setPath("");
          setLookup({ path: "" });
        }}>Forget choice</Button>}
      </Group>
      {error && <Text size="xs" c="red" role="alert">{error} You can still copy the prompt.</Text>}
      {project && (
        <Select
          aria-label="T3 thread" size="xs" searchable allowDeselect={false}
          placeholder={saved ? "Saved thread unavailable. Choose a thread" : "Choose a thread"}
          nothingFoundMessage="No matching threads"
          data={project.threads.map((t) => ({
            value: t.id, label: `${t.linked ? "PR · " : ""}${t.title} · ${t.id.slice(0, 8)}`,
          }))}
          value={threadId}
          onChange={(id) => { if (id) remember({ path: project.path, threadId: id }); }}
        />
      )}
    </Stack>
  );
}
