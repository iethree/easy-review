import { Anchor, Button, Tooltip } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconLayoutKanban } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { call } from "../hooks/useLocalReviews.ts";

export function SendToKban({ reviewId, count }: { reviewId: string; count: number }) {
  const path = `/api/local/reviews/${reviewId}/kban`;
  const [project, setProject] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [created, setCreated] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    call<{ project: string | null }>(path, { signal: controller.signal })
      .then((result) => setProject(result.project))
      .catch(() => {});
    return () => controller.abort();
  }, [path]);

  if (!project) return null;
  if (created) return <Anchor size="xs" href={created} target="_blank" rel="noreferrer">View kban card ↗</Anchor>;

  async function send() {
    setSending(true);
    try {
      const { url } = await call<{ url: string }>(path, { method: "POST", body: JSON.stringify({ project }) });
      setCreated(url);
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
    <Tooltip label={`Create one card with ${count === 1 ? "this finding" : `all ${count} findings`} on the linked board`}>
      <Button size="compact-xs" variant="light" leftSection={<IconLayoutKanban size={13} />} onClick={send} loading={sending}>
        Send to kban
      </Button>
    </Tooltip>
  );
}
