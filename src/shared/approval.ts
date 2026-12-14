/**
 * The approval popover posts a positive emoji, optionally followed by a
 * comment. The review pane posts its summary as written, with no emoji added.
 */

export const POSITIVE_EMOJIS = [
  { emoji: "👍", name: "thumbs up" },
  { emoji: "🎉", name: "party popper" },
  { emoji: "🚀", name: "rocket" },
  { emoji: "✅", name: "check mark" },
  { emoji: "🙌", name: "raised hands" },
  { emoji: "💯", name: "hundred points" },
  { emoji: "✨", name: "sparkles" },
  { emoji: "🥳", name: "partying face" },
  { emoji: "👏", name: "clapping hands" },
  { emoji: "💚", name: "green heart" },
  { emoji: "🌟", name: "glowing star" },
  { emoji: "🏆", name: "trophy" },
  { emoji: "🔥", name: "fire" },
  { emoji: "🚢", name: "ship" },
  { emoji: "🎯", name: "direct hit" },
  { emoji: "⚡", name: "high voltage" },
  { emoji: "⭐", name: "star" },
  { emoji: "💪", name: "flexed biceps" },
  { emoji: "👌", name: "OK hand" },
  { emoji: "🤝", name: "handshake" },
  { emoji: "🙏", name: "folded hands" },
  { emoji: "🫡", name: "saluting face" },
  { emoji: "😎", name: "smiling face with sunglasses" },
  { emoji: "🤩", name: "star-struck" },
  { emoji: "😍", name: "smiling face with heart-eyes" },
  { emoji: "🫶", name: "heart hands" },
  { emoji: "🎊", name: "confetti ball" },
  { emoji: "🥇", name: "1st place medal" },
  { emoji: "💎", name: "gem stone" },
  { emoji: "🦄", name: "unicorn" },
] as const;

/** Every approval starts from this; choosing another is a per-approval act. */
export const DEFAULT_APPROVAL_EMOJI = "👍";

const POSITIVE = new Set<string>(POSITIVE_EMOJIS.map((e) => e.emoji));

export function isPositiveEmoji(value: string): boolean {
  return POSITIVE.has(value);
}

/** The first character of the body, counting an emoji as one. */
export function leadingEmoji(body: string | undefined | null): string | null {
  const first = Array.from((body ?? "").trimStart())[0];
  return first ?? null;
}

export function startsWithPositiveEmoji(body: string | undefined | null): boolean {
  const first = leadingEmoji(body);
  return first !== null && isPositiveEmoji(first);
}

/** "👍" or "👍 Nice work". Throws rather than post an approval that breaks the rule. */
export function composeApprovalBody(emoji: string, comment = ""): string {
  if (!isPositiveEmoji(emoji)) throw new Error(`${emoji} isn't one of the approval emojis`);
  const text = comment.trim();
  return text ? `${emoji} ${text}` : emoji;
}
