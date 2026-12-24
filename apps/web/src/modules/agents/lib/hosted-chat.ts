import * as z from "zod";

import type { UIMessage } from "ai";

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

/** Same messages in the same order: a poll can keep the current list. */
export function sameMessageIds(a: UIMessage[], b: UIMessage[]): boolean {
  return a.length === b.length && a.every((m, i) => m.id === b[i]?.id);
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
  return {
    /** Before a request: the stored id this request retries, if any. */
    forRequest: (trigger: unknown, conversationId: string | null) => {
      if (trigger !== "regenerate-message") {
        stored = null;
        return undefined;
      }
      return stored && stored.conversationId === conversationId
        ? stored.messageId
        : undefined;
    },
    /** After a response: the turn the server stored, if it named one. */
    record: (conversationId: string | null, messageId: string | null) => {
      if (conversationId && messageId) stored = { conversationId, messageId };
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
