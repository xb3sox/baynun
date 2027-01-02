/**
 * The only shapes the public widget and hosted chat endpoints send to a
 * visitor. Every field is copied by name: a new database column or stream
 * part never reaches a visitor unless it is added here on purpose (#236).
 */
import {
  FOLLOW_UP_METADATA_KEY,
  readFollowUpSuggestions,
} from "../chat/follow-ups";
import { messageKeyOf } from "../chat/message-key";
import { interactiveOf, quickRepliesOf } from "../chat/quick-replies";

import type { InteractiveItem, QuickReply } from "../chat/quick-replies";
import type { getEnrichedConversationMessages } from "../chat/service";

type EnrichedMessage = Awaited<
  ReturnType<typeof getEnrichedConversationMessages>
>[number];

export interface PublicMessageSource {
  id: string;
  citationIndex: number;
  quotedContent: string;
  similarityScore: number;
  sourceName: string | null;
  pageNumber: number | null;
  /** The source's help center page (no locale), while it is published. */
  articlePath: string | null;
}

export interface PublicMessage {
  id: string;
  /** visitor | agent (AI) | human (staff reply): the clients' display label. */
  senderType: string;
  content: string;
  createdAt: Date;
  /** The start of the key the visitor's browser sent this message with. */
  messageKey?: string;
  /** The visitor message this reply answers, when known. */
  replyTo: string | null;
  sources: PublicMessageSource[];
  /**
   * A reply's choices, as quick replies: a flow's (issue #494) or the AI's
   * (issue #510). Tap one to send its label.
   */
  buttons: QuickReply[];
  /**
   * An AI reply's list or cards (issue #510), shown instead of the quick
   * replies by clients that know them; null for plain buttons.
   */
  interactive: PublicInteractive | null;
  /**
   * Up to 3 follow-up replies the visitor can tap after an AI answer (#101);
   * empty on other messages and while the agent's toggle is off.
   */
  suggestions: string[];
}

export interface PublicInteractive {
  type: "list" | "cards";
  items: InteractiveItem[];
}

export interface PublicConversationRead {
  conversationId: string;
  status: string;
  csat: "up" | "down" | null;
  messages: PublicMessage[];
}

export function serializePublicMessage(
  m: EnrichedMessage,
  options: { followUpSuggestions?: boolean } = {},
): PublicMessage {
  const messageKey = messageKeyOf(m.providerMessageId);
  return {
    id: m.id,
    senderType: m.senderType,
    content: m.content,
    createdAt: m.createdAt,
    ...(messageKey ? { messageKey } : {}),
    replyTo:
      typeof m.metadata?.replyTo === "string" ? m.metadata.replyTo : null,
    buttons: quickRepliesOf(m.metadata),
    interactive: serializeInteractive(m.metadata),
    sources: m.sources.map((s) => ({
      id: s.id,
      citationIndex: s.citationIndex,
      quotedContent: s.quotedContent,
      similarityScore: s.similarityScore,
      sourceName: s.sourceName,
      pageNumber: s.pageNumber,
      articlePath: s.articlePath,
    })),
    suggestions:
      options.followUpSuggestions && m.senderType === "agent"
        ? readFollowUpSuggestions(m.metadata?.[FOLLOW_UP_METADATA_KEY])
        : [],
  };
}

/** Each choice's fields copied by name, nothing else of the metadata. */
function serializeInteractive(
  metadata: Record<string, unknown> | null,
): PublicInteractive | null {
  const interactive = interactiveOf(metadata);
  if (!interactive || interactive.type === "buttons") return null;
  return {
    type: interactive.type,
    items: interactive.items.map((item) => ({
      id: item.id,
      label: item.label,
      ...(item.description ? { description: item.description } : {}),
      ...(item.price ? { price: item.price } : {}),
      ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
      ...(item.url ? { url: item.url } : {}),
    })),
  };
}

export function serializePublicConversationRead(input: {
  conversation: {
    id: string;
    status: string;
    csatRating: "up" | "down" | null;
  };
  messages: EnrichedMessage[];
  /** The agent's follow-up toggle now: off hides stored suggestions too. */
  followUpSuggestions?: boolean;
}): PublicConversationRead {
  return {
    conversationId: input.conversation.id,
    status: input.conversation.status,
    // The visitor's own satisfaction answer, so a reload shows it selected.
    csat: input.conversation.csatRating ?? null,
    messages: input.messages.map((m) =>
      serializePublicMessage(m, {
        followUpSuggestions: input.followUpSuggestions,
      }),
    ),
  };
}

/** A closed widget's poll (#1025): who answers and how many replies wait. */
export function serializePublicUnread(input: {
  status: string;
  unread: number;
}) {
  return { status: input.status, unread: input.unread };
}

export function serializePublicMessageFeedback(feedback: {
  messageId: string;
  rating: "up" | "down";
  comment: string | null;
}) {
  return {
    messageId: feedback.messageId,
    rating: feedback.rating,
    comment: feedback.comment,
  };
}

/** What the visitor just submitted, never staff fields (notes, assignee). */
export function serializePublicLead(saved: {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
}) {
  return {
    id: saved.id,
    name: saved.name,
    email: saved.email,
    phone: saved.phone,
    company: saved.company,
  };
}

/** The visitor's own upload; no hash, model summary or forwarding state. */
export function serializePublicAttachment(attachment: {
  id: string;
  messageId: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
  createdAt: Date;
}) {
  return {
    id: attachment.id,
    messageId: attachment.messageId,
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
    downloadUrl: attachment.downloadUrl,
    createdAt: attachment.createdAt,
  };
}

type Frame = Record<string, unknown>;

const pick = (frame: Frame, keys: string[]): Frame => {
  const out: Frame = { type: frame.type };
  for (const key of keys) {
    if (frame[key] !== undefined) out[key] = frame[key];
  }
  return out;
};

/**
 * One AI SDK UI-message stream frame, reduced to what the visitor needs, or
 * null to drop it. Reasoning, tool, source, file, data and metadata parts
 * never reach a visitor; nor does `providerMetadata` on the kept ones.
 */
export function serializePublicChatFrame(frame: Frame): Frame | null {
  switch (frame.type) {
    case "start":
      return pick(frame, ["messageId"]);
    case "start-step":
    case "finish-step":
      return pick(frame, []);
    case "text-start":
    case "text-end":
      return pick(frame, ["id"]);
    case "text-delta":
      return pick(frame, ["id", "delta"]);
    case "finish":
      return pick(frame, ["finishReason"]);
    case "error":
      return pick(frame, ["errorText"]);
    case "abort":
      return pick(frame, ["reason"]);
    default:
      return null;
  }
}

/**
 * One SSE event rebuilt as a single `data:` line, or null to drop it. The
 * event's data lines are joined as the SSE spec does; only the `[DONE]`
 * sentinel and allowlisted JSON frames survive. Other fields and comments
 * are dropped (the clients read `data:` only).
 */
function serializeSseEvent(event: string): string | null {
  const dataLines = event
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(line.startsWith("data: ") ? 6 : 5));
  if (dataLines.length === 0) return null;
  const data = dataLines.join("\n");
  if (data === "[DONE]") return "data: [DONE]";
  try {
    const parsed: unknown = JSON.parse(data);
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return null;
    }
    const kept = serializePublicChatFrame(parsed as Frame);
    return kept ? `data: ${JSON.stringify(kept)}` : null;
  } catch {
    return null;
  }
}

/** Filters an SSE body event by event; cancelling it cancels the source. */
export function filterPublicChatStream(
  body: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  // A CR ends its line at once; when it was the first half of a CRLF split
  // across chunks, the LF that opens the next chunk is not a second line end.
  let afterCr = false;
  const push = (text: string) => {
    if (!text) return;
    const next = afterCr && text.startsWith("\n") ? text.slice(1) : text;
    afterCr = text.endsWith("\r");
    buffer += next.replaceAll(/\r\n?/g, "\n");
  };
  const flushEvents = (
    controller: TransformStreamDefaultController<Uint8Array>,
    final: boolean,
  ) => {
    const events = buffer.split("\n\n");
    buffer = final ? "" : (events.pop() ?? "");
    for (const event of events) {
      const kept = serializeSseEvent(event);
      if (kept !== null) controller.enqueue(encoder.encode(`${kept}\n\n`));
    }
  };
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        push(decoder.decode(chunk, { stream: true }));
        flushEvents(controller, false);
      },
      flush(controller) {
        push(decoder.decode());
        flushEvents(controller, true);
      },
    }),
  );
}

/** The public stream response: same status and headers, filtered body. */
export function toPublicChatResponse(response: Response): Response {
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.body || !contentType.includes("text/event-stream")) {
    return response;
  }
  return new Response(filterPublicChatStream(response.body), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
