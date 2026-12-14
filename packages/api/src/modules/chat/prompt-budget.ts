/**
 * Prompt token budget for public chat (widget, hosted): the documented
 * 4,096-token ceiling (docs/QUALITY_GATES.md) covers the system prompt, the
 * retrieved context, stored history and the new visitor message together.
 */
export const PUBLIC_PROMPT_TOKEN_BUDGET = 4096;

/** Role / framing tokens a chat message (system included) costs on top of its text. */
const MESSAGE_OVERHEAD_TOKENS = 4;
/** Tokens that prime the assistant reply. */
const REPLY_PRIMING_TOKENS = 3;

/** Core Arabic letters (not diacritics, digits or presentation forms). */
function isArabicLetter(cp: number): boolean {
  return (cp >= 0x0621 && cp <= 0x064a) || (cp >= 0x0671 && cp <= 0x06d3);
}

/** UTF-8 length of one code point. */
function utf8Bytes(cp: number): number {
  if (cp < 0x80) return 1;
  if (cp < 0x800) return 2;
  if (cp < 0x10000) return 3;
  return 4;
}

/**
 * High token estimate without a tokenizer dependency. Byte-level BPE
 * tokenizers (gpt-4o family) never emit a token shorter than one UTF-8
 * byte, so every character outside ASCII and the core Arabic letters is
 * charged its UTF-8 length: a hard upper bound for emoji, rare scripts and
 * diacritics. ASCII (3 characters a token) and core Arabic letters (2) are
 * calibrated: those tokenizers average ~4 and ~3. An exact count needs the
 * model's tokenizer (follow-up).
 */
export function estimatePromptTokens(text: string): number {
  let ascii = 0;
  let arabic = 0;
  let bounded = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 0x80) ascii++;
    else if (isArabicLetter(cp)) arabic++;
    else bounded += utf8Bytes(cp);
  }
  return Math.ceil(ascii / 3) + Math.ceil(arabic / 2) + bounded;
}

/** Estimated tokens of a whole prompt: system text plus each message. */
export function estimateChatPromptTokens(
  system: string,
  messages: ReadonlyArray<{ content: string }>,
): number {
  return messages.reduce(
    (sum, m) => sum + estimatePromptTokens(m.content) + MESSAGE_OVERHEAD_TOKENS,
    estimatePromptTokens(system) +
      MESSAGE_OVERHEAD_TOKENS +
      REPLY_PRIMING_TOKENS,
  );
}

/**
 * Trims a chat prompt to `budget`, strictly in order: all history, oldest
 * first, then the contact's memory (issue #603), oldest first, then
 * retrieved chunks, lowest rank first. The new message is never dropped.
 * Returns null when the system prompt and the new message alone exceed the
 * budget.
 *
 * `chunks` are in rank order (best first), `memory` newest first, `history`
 * oldest first.
 */
export function fitPromptBudget<
  Chunk,
  Message extends { content: string },
  Memory = never,
>(input: {
  budget: number;
  buildSystem: (chunks: Chunk[], memory: Memory[]) => string;
  chunks: Chunk[];
  memory?: Memory[];
  history: Message[];
  newMessage: string;
}): {
  system: string;
  chunks: Chunk[];
  memory: Memory[];
  history: Message[];
} | null {
  let chunks = input.chunks;
  let memory = input.memory ?? [];
  let history = input.history;
  const steps = [
    () => history.length > 0 && (history = history.slice(1)),
    () => memory.length > 0 && (memory = memory.slice(0, -1)),
    () => chunks.length > 0 && (chunks = chunks.slice(0, -1)),
  ];
  for (;;) {
    const system = input.buildSystem(chunks, memory);
    const tokens = estimateChatPromptTokens(system, [
      ...history,
      { content: input.newMessage },
    ]);
    if (tokens <= input.budget) return { system, chunks, memory, history };
    if (!steps.some((step) => step())) return null;
  }
}
