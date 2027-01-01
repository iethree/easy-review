import {
  Alert,
  Autocomplete,
  Button,
  Center,
  Code,
  Group,
  Loader,
  NumberInput,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Text,
  Textarea,
  ThemeIcon,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconCheck,
  IconFlame,
  IconShieldLock,
  IconUsers,
  IconX,
} from "@tabler/icons-react";
import {
  EFFORTS,
  MAX_CONCURRENT,
  defaultModel,
  PROVIDERS,
  providerName,
  type AiReviewConfig,
  type AiReviewEffort,
  type LocalStatus,
  type Reviewer,
} from "../../shared/aiReview.ts";
import { useLocalConfig } from "../hooks/useLocalReviews.ts";
import { useModels } from "../hooks/useModels.ts";
import { PRODUCT, providerLine } from "../providerStatus.ts";

const SAVE_LABEL = { idle: "", saving: "Saving…", saved: "Saved", error: "Couldn't save" } as const;

/**
 * Settings for every review, whichever CLI runs it: Claude Code or Codex.
 * Says which of them the server found, and which reviewers use each.
 */
export function ReviewSettings({
  status,
  reviewers,
  opened,
  onOpenReviewers,
}: {
  status: LocalStatus | null;
  reviewers: readonly Pick<Reviewer, "name" | "provider">[];
  opened: boolean;
  onOpenReviewers: () => void;
}) {
  const { config, update, saving } = useLocalConfig(opened);
  const { models } = useModels(opened);

  const lines = PROVIDERS.map((p) => providerLine(p, status?.[p], reviewers));
  const noneFound = status !== null && lines.every((l) => !l.detected);

  if (!config) {
    return (
      <Center py="xl">
        <Loader size="sm" />
      </Center>
    );
  }

  const set = (patch: Partial<AiReviewConfig>) => update({ ...config, ...patch });

  return (
    <Stack gap="md">
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <div>
          <Text size="sm" fw={600}>
            AI review
          </Text>
          <Text size="xs" c="dimmed">
            Reviews run in Claude Code or Codex, as each reviewer says. These settings apply to both.
          </Text>
        </div>
        <Group gap="xs" wrap="nowrap">
          <Text size="xs" c={saving === "error" ? "red" : "dimmed"}>
            {SAVE_LABEL[saving]}
          </Text>
          <Button size="xs" variant="light" leftSection={<IconUsers size={14} />} onClick={onOpenReviewers}>
            Edit reviewers
          </Button>
        </Group>
      </Group>

      <Stack gap={6}>
        <Text size="sm" fw={500}>
          Detected
        </Text>
        {lines.map((line) => (
          <Paper key={line.provider} withBorder p="xs" radius="sm">
            <Group gap="sm" wrap="nowrap" align="flex-start">
              {status === null ? (
                <Loader size={18} />
              ) : (
                <ThemeIcon size={20} radius="xl" variant="light" color={line.detected ? "green" : "gray"}>
                  {line.detected ? <IconCheck size={13} /> : <IconX size={13} />}
                </ThemeIcon>
              )}
              <div style={{ minWidth: 0 }}>
                <Text size="sm" fw={500}>
                  {PRODUCT[line.provider]}{" "}
                  <Text span size="xs" c={line.detected ? "green" : "dimmed"}>
                    {status === null ? "checking…" : line.detected ? "found" : "not found"}
                  </Text>
                </Text>
                {status !== null && (
                  <Text size="xs" c="dimmed" style={{ wordBreak: "break-all" }}>
                    {line.detail}
                  </Text>
                )}
                <Text size="xs" c="dimmed">
                  {line.usage}
                </Text>
                {line.stranded.length > 0 && (
                  <Text size="xs" c="orange">
                    Their reviews will fail until <Code>{line.provider}</Code> is installed, or they're moved to
                    another provider in Reviewers.
                  </Text>
                )}
              </div>
            </Group>
          </Paper>
        ))}
        {noneFound && (
          <Alert color="orange" variant="light" icon={<IconAlertTriangle size={16} />} p="xs">
            <Text size="xs">
              Install Claude Code or Codex, make sure <Code>claude</Code> or <Code>codex</Code> is on the PATH of
              the terminal that runs <Code>bun run dev</Code>, and restart the server.
            </Text>
          </Alert>
        )}
      </Stack>

      <Group grow align="flex-start">
        {PROVIDERS.map((provider) => {
          const listed = models?.providers.find((p) => p.provider === provider);
          return (
            <Autocomplete
              key={provider}
              size="xs"
              label={`${providerName(provider)} model`}
              placeholder={`${providerName(provider)}'s default`}
              description={`For ${providerName(provider)} reviewers left on the default: one from its list, or any name the CLI takes. Empty, or one it no longer takes, uses the CLI's own default.`}
              data={(listed?.models ?? []).map((m) => m.value)}
              value={defaultModel(provider, config)}
              onChange={(v) => set(provider === "codex" ? { codexModel: v } : { model: v })}
            />
          );
        })}
      </Group>

      <Group grow align="flex-start">
        <Select
          size="xs"
          label="Effort"
          description="How hard the model thinks before answering, in Claude and Codex alike."
          data={EFFORTS.map((e) => ({ value: e, label: e || "CLI default" }))}
          value={config.effort}
          onChange={(v) => set({ effort: (v ?? "") as AiReviewEffort })}
          allowDeselect={false}
        />
        <NumberInput
          size="xs"
          label="Give up after (minutes)"
          description="A review still running then is stopped."
          min={1}
          max={120}
          value={config.timeoutMinutes}
          onChange={(v) => typeof v === "number" && set({ timeoutMinutes: v })}
        />
        <NumberInput
          size="xs"
          label="Reviews at once, in total"
          description="Across both providers; the rest wait in line. A reviewer can have a lower limit of its own."
          min={1}
          max={MAX_CONCURRENT}
          value={config.maxConcurrent}
          onChange={(v) => typeof v === "number" && set({ maxConcurrent: v })}
        />
      </Group>

      <Stack gap={6}>
        <div>
          <Text size="sm" fw={500}>
            Mode
          </Text>
          <Text size="xs" c="dimmed">
            Applies to reviews started from now on, and to the questions you ask them, in Claude and Codex alike.
          </Text>
        </div>
        <SegmentedControl
          size="xs"
          maw={320}
          value={config.yolo ? "yolo" : "safe"}
          onChange={(v) => set({ yolo: v === "yolo" })}
          color={config.yolo ? "orange" : undefined}
          data={[
            { value: "safe", label: "Safe mode" },
            { value: "yolo", label: "YOLO mode" },
          ]}
        />
        <Text size="xs" c="dimmed">
          {config.yolo
            ? "Only for code you trust. The reviewer gets every tool and no permission checks: it runs the pull request's code, tests and scripts on this computer as you, can edit files, and use the web and your MCP servers. Claude also takes the repository's own Claude settings, hooks and MCP servers, as if you had run it there yourself. Reviewers that drive a browser or Claude itself (Tulip, the screen reviewers) need it."
            : "For any pull request, including from people you don't know. The reviewer only reads the code: it runs none of it, edits nothing, has no web or MCP tools, and ignores the repository's own settings and hooks."}
        </Text>
      </Stack>

      <Switch
        label="Enable T3 Code integration"
        description="Sending a draft review can start an agent turn in a local T3 project. Enabling this alone sends nothing. Direct sending requires the t3 CLI."
        checked={config.t3Enabled === true}
        onChange={(e) => update({ ...config, t3Enabled: e.currentTarget.checked }, true)}
      />

      <Switch
        label="Enable kban integration"
        description="Show Send to kban for projects with a local .kban file. Only clicking Send shares the review’s findings with the linked board."
        checked={config.kbanEnabled === true}
        onChange={(e) => update({ ...config, kbanEnabled: e.currentTarget.checked }, true)}
      />

      <Textarea
        size="xs"
        label="Local clones (optional)"
        description="Clones in ~/projects/<name>, ~/code/<name> and similar are found automatically, as long as a remote points at the repo. Anything else is cloned into the folder below the first time."
        placeholder={"# owner/name = path\nmetabase/metabase = ~/projects/metabase"}
        value={config.clones}
        onChange={(e) => set({ clones: e.currentTarget.value })}
        autosize
        minRows={2}
        styles={{ input: { fontFamily: "var(--mantine-font-family-monospace)", fontSize: 12 } }}
      />

      <Alert
        color={config.yolo ? "orange" : "gray"}
        variant="light"
        icon={config.yolo ? <IconFlame size={16} /> : <IconShieldLock size={16} />}
        p="xs"
      >
        {config.yolo ? (
          <Stack gap={4}>
            <Text size="xs">
              YOLO mode: each review runs in its own worktree with nothing fenced off. Whatever the pull request's
              code does runs as you, with your files, credentials and network. Switch back to safe mode before
              reviewing code you don't trust.
            </Text>
            <Text size="xs">
              <b>Claude Code:</b> <Code>--permission-mode bypassPermissions</Code>, and the pull request's{" "}
              <Code>.claude/settings.json</Code> hooks and <Code>.mcp.json</Code> servers run too.
            </Text>
            <Text size="xs">
              <b>Codex:</b> <Code>--dangerously-bypass-approvals-and-sandbox</Code>.
            </Text>
          </Stack>
        ) : (
          <Stack gap={4}>
            <Text size="xs">
              Safe mode: the code under review may be written by anyone, so each review runs in its own worktree,
              read-only. Git runs with hooks switched off. Reading isn't confined to the worktree, though: it can
              read any file you can.
            </Text>
            <Text size="xs">
              <b>Claude Code:</b> only Read, Grep and Glob (<Code>--tools</Code>), none of the pull request's
              settings or hooks (<Code>--setting-sources user</Code>), no MCP servers (
              <Code>--strict-mcp-config</Code>), and anything else refused (<Code>--permission-mode dontAsk</Code>).
            </Text>
            <Text size="xs">
              <b>Codex:</b> a read-only sandbox (<Code>--sandbox read-only</Code>) without your Codex config, so
              without its MCP servers and plugins (<Code>--ignore-user-config</Code>).
            </Text>
          </Stack>
        )}
        {status && (
          <Text size="10px" c="dimmed" mt={6}>
            Worktrees, clones and saved reviews live in {status.root}
          </Text>
        )}
      </Alert>
    </Stack>
  );
}
