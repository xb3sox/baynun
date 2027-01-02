import * as z from "zod";

import { newCallId } from "../../../../widget/src/voice";

import type { UIMessage } from "ai";

// Must match PUBLIC_MESSAGE_MAX_CHARS in packages/api chat/service.ts.
export const MAX_MESSAGE_CHARS = 4000;

const messageSourceSchema = z.object({
  id: z.string(),
  citationIndex: z.number(),
  quotedContent: z.string(),
  similarityScore: z.number(),
  sourceName: z.string().nullable(),
  pageNumber: z.number().nullable(),
});

export type CitationSource = z.infer<typeof messageSourceSchema>;

/**
 * An answer without its `[1]` markers: the buttons under it name the sources
 * and have no numbers. Code and links stay as written, and a marker that is
 * still being written never shows.
 */
export const withoutCitations = (text: string): string =>
  text.replace(
    /(`[^`]*(?:`|$))|[^\S\n]*\[\d{1,3}(?:\](?!\()|$)/g,
    (_, code: string | undefined) => code ?? "",
  );

/**
 * The accessible name of a source pill. The pill draws only the name, so the
 * index and the page, which tell two pills of one file apart, live here.
 */
export const citationLabel = (
  source: Pick<CitationSource, "citationIndex" | "sourceName" | "pageNumber">,
  formatPage: (page: number) => string,
  /** Stands in for a source without a name, in the pill as well. */
  fallbackName: string,
) =>
  [
    `[${source.citationIndex}] ${source.sourceName ?? fallbackName}`,
    source.pageNumber == null ? null : formatPage(source.pageNumber),
  ]
    .filter(Boolean)
    .join(", ");

const quickReplySchema = z.object({
  id: z.string(),
  label: z.string().min(1),
});

export type QuickReply = z.infer<typeof quickReplySchema>;

/** Only https images and links are ever rendered (issue #510). */
const httpsUrl = z
  .string()
  .regex(/^https:\/\//i)
  .optional()
  .catch(undefined);

/** An AI reply's list or product cards (issue #510). */
const interactiveSchema = z.object({
  type: z.enum(["list", "cards"]),
  items: z
    .array(
      quickReplySchema.extend({
        description: z.string().optional().catch(undefined),
        price: z.string().optional().catch(undefined),
        imageUrl: httpsUrl,
        url: httpsUrl,
      }),
    )
    .min(1),
});

export type HostedInteractive = z.infer<typeof interactiveSchema>;
/** Suggested follow-up replies shown under the newest AI answer (#101). */
export const FOLLOW_UPS_MAX = 3;

/**
 * The public messages read. `status` stays a free string: the server owns the
 * handoff states (active, waiting, human_handling, escalated, closed) and a
 * new one must not make the whole history unreadable.
 */
export const conversationMessagesSchema = z.object({
  status: z.string().optional(),
  csat: z.enum(["up", "down"]).nullable().optional().catch(null),
  messages: z.array(
    z.object({
      id: z.string(),
      senderType: z.enum(["visitor", "agent", "human"]),
      content: z.string(),
      /** The start of the key a visitor message was sent with. */
      messageKey: z.string().optional().catch(undefined),
      sources: z.array(messageSourceSchema).optional(),
      // A reply's buttons; an unreadable list hides them, not the history.
      buttons: z.array(quickReplySchema).optional().catch(undefined),
      // The AI's list or cards (issue #510); unreadable: the buttons show.
      interactive: interactiveSchema.nullable().optional().catch(null),
      // Optional and forgiving: a bad list must not hide the history.
      suggestions: z.array(z.string()).optional().catch(undefined),
    }),
  ),
});

/** Who answers the visitor; mirrors widget/src/handoff.ts. */
export type Handling = "ai" | "waiting" | "human" | "resolved";

export function handlingOf(status: unknown): Handling {
  if (status === "waiting") return "waiting";
  if (status === "human_handling" || status === "escalated") return "human";
  if (status === "closed") return "resolved";
  return "ai";
}

export type Csat = "up" | "down";

export interface HostedHistory {
  handling: Handling;
  /** The visitor's rating of the resolved conversation, as stored. */
  csat: Csat | null;
  messages: UIMessage[];
  /** Ids of staff-written replies, shown with a team label. */
  humanIds: Set<string>;
  /** Citation sources per reply, in reply order. */
  sourcesByReply: CitationSource[][];
  /** A reply's choices on the newest message, when that is an AI reply. */
  quickReplies: HostedQuickReplies | null;
  /** Follow-up replies for the newest message, when it is an AI answer. */
  followUps: HostedFollowUps | null;
}

export interface HostedQuickReplies {
  messageId: string;
  /** A flow's (#494) or the AI's (#510) choices, as buttons. */
  buttons: QuickReply[];
  /** The AI's list or cards, shown instead of the buttons (#510). */
  interactive: HostedInteractive | null;
}

export interface HostedFollowUps {
  /** The AI answer they follow: shown only while it is the newest message. */
  messageId: string;
  suggestions: string[];
}

/** Maps a messages read to chat state; null when the body is not one. */
export function toHostedHistory(body: unknown): HostedHistory | null {
  const parsed = conversationMessagesSchema.safeParse(body);
  if (!parsed.success) return null;
  const humanIds = new Set<string>();
  const sourcesByReply: CitationSource[][] = [];
  const messages: UIMessage[] = parsed.data.messages.map((m) => {
    if (m.senderType !== "visitor") sourcesByReply.push(m.sources ?? []);
    if (m.senderType === "human") humanIds.add(m.id);
    return {
      id: m.id,
      role: m.senderType === "visitor" ? "user" : "assistant",
      parts: [{ type: "text", text: m.content }],
      ...(m.messageKey ? { metadata: { messageKey: m.messageKey } } : {}),
    };
  });
  const last = parsed.data.messages.at(-1);
  const interactive = last?.interactive ?? null;
  const quickReplies =
    last?.senderType === "agent" &&
    ((last.buttons && last.buttons.length > 0) || interactive)
      ? { messageId: last.id, buttons: last.buttons ?? [], interactive }
      : null;
  const suggestions =
    last?.senderType === "agent"
      ? (last.suggestions ?? [])
          .filter((s) => s.trim())
          .slice(0, FOLLOW_UPS_MAX)
      : [];
  return {
    handling: handlingOf(parsed.data.status),
    csat: parsed.data.csat ?? null,
    messages,
    humanIds,
    sourcesByReply,
    quickReplies,
    followUps:
      last && suggestions.length > 0
        ? { messageId: last.id, suggestions }
        : null,
  };
}

export const messageText = (message: UIMessage | undefined) =>
  (message?.parts ?? [])
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");

const MESSAGE_KEY = /^[0-9a-f]{32}$/;

/**
 * The id of a message written here. It goes along each time the message is
 * sent, so the server stores it once; ids from the server look different.
 */
export const newMessageKey = () =>
  newCallId((bytes) => globalThis.crypto.getRandomValues(bytes));

export const isMessageKey = (id: unknown): id is string =>
  typeof id === "string" && MESSAGE_KEY.test(id);

const storedKeySchema = z.object({ messageKey: z.string().min(1) });

/** Whether a stored message is the one that was sent with this key. */
export const isStoredAs = (stored: UIMessage, key: string): boolean => {
  const parsed = storedKeySchema.safeParse(stored.metadata);
  return parsed.success && key.startsWith(parsed.data.messageKey);
};

/** Same messages in the same order: a poll can keep the current list. */
export function sameMessageIds(a: UIMessage[], b: UIMessage[]): boolean {
  return a.length === b.length && a.every((m, i) => m.id === b[i]?.id);
}

/**
 * The saved history with the visitor's unsent message kept at its end: a read
 * must not take words off the screen that the business never got. `storedId`
 * is set when the server did store it and only the answer was lost.
 */
export function withUnsentMessage(
  shown: UIMessage[],
  history: UIMessage[],
): { messages: UIMessage[]; storedId?: string } {
  const unsent = shown.at(-1);
  if (unsent?.role !== "user") return { messages: history };
  const known = new Set(shown.map((m) => m.id));
  const copy = history.findLast(
    (m) =>
      m.role === "user" &&
      !known.has(m.id) &&
      (isStoredAs(m, unsent.id) ||
        (!m.metadata && messageText(m) === messageText(unsent))),
  );
  return copy
    ? { messages: history, storedId: copy.id }
    : { messages: [...history, unsent] };
}

/**
 * Orders CSAT reads against writes: a read that started before the last
 * successful rating must not put the older value back on screen.
 */
export function createWriteClock() {
  let writes = 0;
  return {
    /** Call when a read starts; pass the result to `isCurrent` when it lands. */
    readStarted: () => writes,
    isCurrent: (startedAt: number) => startedAt === writes,
    wrote: () => {
      writes += 1;
    },
  };
}

/** Only the newest started read may apply its snapshot; older ones are dropped. */
export function createLatestGate() {
  let started = 0;
  return {
    begin: () => (started += 1),
    isLatest: (id: number) => id === started,
  };
}

/**
 * The stored visitor message of the latest turn (`X-Visitor-Message-Id`): a
 * Retry (`regenerate-message`) of a turn whose stream broke answers it by id
 * instead of storing it again. A new turn or another conversation forgets it.
 */
export function createRetryTarget() {
  let stored: { conversationId: string; messageId: string } | null = null;
  let isUnsent = false;
  return {
    /** The newest message did not reach the server, as far as we know. */
    isUnsent: () => isUnsent,
    /** Before a request: the stored id this request retries, if any. */
    forRequest: (trigger: unknown, conversationId: string | null) => {
      if (trigger !== "regenerate-message") stored = null;
      const messageId =
        stored?.conversationId === conversationId
          ? stored?.messageId
          : undefined;
      // A turn the server stored stays stored, however its retry ends.
      isUnsent = !messageId;
      return messageId;
    },
    /** After a response: the turn the server stored, if it named one. */
    record: (conversationId: string | null, messageId: string | null) => {
      if (!conversationId || !messageId) return;
      stored = { conversationId, messageId };
      isUnsent = false;
    },
    /** The server took the message or refused it; a busy one did neither. */
    answered: (status: number) => {
      if (status < 500 && status !== 429) isUnsent = false;
    },
  };
}

/**
 * Whether the agent the slug resolved to may be shown under the page's
 * framing policy. The proxy names the agent whose allowed domains it listed
 * in `frame-ancestors`; if the slug now resolves to another agent (renamed
 * or reassigned in between), that agent is not shown. No name means only the
 * app itself may frame the page, so any agent is fine.
 */
export const isAgentAllowedInFrame = (
  frameAgentId: string | undefined,
  agentId: string,
) => frameAgentId === undefined || frameAgentId === agentId;

/** Must match COUNTRY_BLOCKED_CODE in packages/api abuse/country.ts. */
const COUNTRY_BLOCKED_CODE = "common:error.countryBlocked";

const countryBlockedSchema = z.object({
  code: z.literal(COUNTRY_BLOCKED_CODE),
});

/**
 * The server refused this visitor's country (issue #515). The chat
 * transport's error message is the response body.
 */
export function isCountryBlockedError(error: Error | undefined): boolean {
  if (!error) return false;
  try {
    return countryBlockedSchema.safeParse(JSON.parse(error.message)).success;
  } catch {
    return false;
  }
}
