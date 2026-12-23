import { Badge, Group, Text } from "@mantine/core";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { useState } from "react";
import type { InlineFinding } from "../findingsOnDiff.ts";
import { SEVERITY } from "./Findings.tsx";
import { Markdown } from "./Markdown.tsx";
import { AddButton } from "./ProseReview.tsx";
import { ReviewerIcon } from "./ReviewerIcon.tsx";

/**
 * A reviewer's finding, under the line it is about. Not a comment on the pull
 * request — nobody else sees it until you add it to your review — so it is
 * drawn as the reviewer's, apart from GitHub's threads (DiffThread.tsx).
 */
export function DiffFinding({
  item,
  added,
  onAdd,
}: {
  item: InlineFinding;
  /** Already in your review: its draft comment sits just below, so this folds. */
  added: boolean;
  /** Absent when there's no review to add it to. */
  onAdd?: () => void;
}) {
  const { finding } = item;
  const [open, setOpen] = useState(!added);
  const severity = SEVERITY[finding.severity];
  const lines = finding.startLine ? `Lines ${finding.startLine}–${finding.line}` : null;

  return (
    <section className="er-diff-finding" data-added={added} aria-label={`${item.reviewerName}: ${finding.title}`}>
      <Group gap={6} wrap="nowrap">
        <Group
          gap={6}
          wrap="nowrap"
          className="er-diff-finding-head"
          style={{ flex: 1, minWidth: 0 }}
          onClick={() => setOpen((o) => !o)}
          role="button"
          aria-expanded={open}
        >
          {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
          <ReviewerIcon id={item.reviewerId} size={14} fallback="var(--mantine-color-grape-6)" />
          <Text size="xs" fw={600} c="dimmed" style={{ flex: "none" }}>
            {item.reviewerName}
          </Text>
          <Badge size="xs" variant="light" color={severity.color} style={{ flex: "none" }}>
            {severity.label}
          </Badge>
          <Text size="xs" fw={600} truncate>
            {finding.title}
          </Text>
        </Group>
        {onAdd && <AddButton done={added} label="Add to review" onAdd={onAdd} />}
      </Group>

      {open && (
        <div className="er-diff-finding-body">
          {lines && (
            <Text size="xs" c="dimmed" mb={4}>
              {lines}
            </Text>
          )}
          {finding.body && <Markdown>{finding.body}</Markdown>}
          {finding.suggestion !== undefined && (
            <div className="er-finding-suggestion">
              <Text size="10px" fw={700} tt="uppercase" c="dimmed" mb={4} style={{ letterSpacing: 0.4 }}>
                Suggested change
              </Text>
              <pre>{finding.suggestion || " "}</pre>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
