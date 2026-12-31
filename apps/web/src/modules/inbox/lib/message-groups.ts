import { emailReplyOf } from "~/modules/channels/lib/email";

import { dayKey } from "./format";
import { answerSourcesOf } from "./sources";

import type { InboxMessage } from "./types";

/** Messages closer together than this read as one turn. */
const GROUP_GAP_MS = 5 * 60 * 1000;

type GroupableMessage = Pick<
  InboxMessage,
  | "id"
  | "conversationId"
  | "senderType"
  | "senderRef"
  | "createdAt"
  | "deliveryStatus"
  | "metadata"
> &
  Partial<Pick<InboxMessage, "sources">>;

export interface GroupedMessage<T> {
  message: T;
  /** The first message of its calendar day. */
  startsDay: boolean;
  /** Names the sender: the first message of a turn. */
  startsGroup: boolean;
  /** Shows the time: the last message of a turn. */
  endsGroup: boolean;
  /** A teammate's reply the customer's chat has not loaded yet (#1025). */
  notSeen: boolean;
}

/**
 * The thread as turns: one name over a run of messages from the same person,
 * one time under it. A message with something of its own to say (not
 * delivered, a draft, its sources) ends its turn, so that line stays under it.
 */
export function groupMessages<T extends GroupableMessage>(
  messages: readonly T[],
  conversation: { id: string; channel: string },
): GroupedMessage<T>[] {
  const unseen = unseenByVisitor(messages, conversation);
  return messages.map((message, index) => {
    const previous = messages[index - 1];
    const next = messages[index + 1];
    return {
      message,
      startsDay: !previous || !isSameDay(previous, message),
      startsGroup: !previous || !continues(previous, message, unseen),
      endsGroup: !next || !continues(message, next, unseen),
      notSeen: unseen.has(message.id),
    };
  });
}

export interface MessageDay<T> {
  /** The calendar day: the same while older messages load. */
  day: string;
  /** When its first message came. */
  startedAt: string;
  /** The place of its first message in the whole thread. */
  start: number;
  messages: GroupedMessage<T>[];
}

/** The same turns, one part per calendar day, so each can keep its date in sight. */
export function splitByDay<T extends GroupableMessage>(
  grouped: readonly GroupedMessage<T>[],
): MessageDay<T>[] {
  const days: MessageDay<T>[] = [];
  for (const [start, item] of grouped.entries()) {
    const current = days.at(-1);
    if (current && !item.startsDay) {
      current.messages.push(item);
      continue;
    }
    const startedAt = item.message.createdAt;
    days.push({ day: dayKey(startedAt), startedAt, start, messages: [item] });
  }
  return days;
}

function isSameDay(a: GroupableMessage, b: GroupableMessage): boolean {
  return dayKey(a.createdAt) === dayKey(b.createdAt);
}

/** `next` belongs to the same turn as the message right before it. */
function continues(
  message: GroupableMessage,
  next: GroupableMessage,
  unseen: ReadonlySet<string>,
): boolean {
  return (
    message.senderType !== "system" &&
    // Each note says it is one: it must never be taken for a reply.
    message.senderType !== "note" &&
    message.senderType === next.senderType &&
    message.senderRef === next.senderRef &&
    message.conversationId === next.conversationId &&
    isSameDay(message, next) &&
    Date.parse(next.createdAt) - Date.parse(message.createdAt) < GROUP_GAP_MS &&
    !hasOwnFooter(message) &&
    unseen.has(message.id) === unseen.has(next.id)
  );
}

/** Says something under itself besides the time. */
function hasOwnFooter(message: GroupableMessage): boolean {
  return (
    message.deliveryStatus === "failed" ||
    (message.senderType === "human" && message.deliveryStatus === "pending") ||
    (answerSourcesOf(message)?.length ?? 0) > 0 ||
    (message.senderType !== "visitor" &&
      emailReplyOf(message.metadata) !== null)
  );
}

/**
 * Staff replies the visitor's chat has not loaded yet (issue #1025). Known on
 * the website widget and the hosted chat only, and not for an appointment
 * notice that went out by email. A later message from the visitor means the
 * chat was open, also for replies sent before this was recorded. One pass
 * from the newest message back, so a long thread stays fast.
 */
export function unseenByVisitor(
  thread: readonly {
    id: string;
    conversationId: string;
    senderType: string;
    deliveryStatus: string;
    metadata: unknown;
  }[],
  { id, channel }: { id: string; channel: string },
): ReadonlySet<string> {
  const unseen = new Set<string>();
  if (channel !== "widget" && channel !== "hosted") return unseen;
  for (let index = thread.length - 1; index >= 0; index--) {
    const message = thread[index]!;
    // The thread also holds conversations merged into this one: the visitor's
    // chat loads only its own.
    if (message.conversationId !== id) continue;
    if (message.senderType === "visitor") break;
    if (message.senderType !== "human" || message.deliveryStatus !== "sent") {
      continue;
    }
    const notice = (
      message.metadata as { appointmentNotice?: { channel?: unknown } } | null
    )?.appointmentNotice;
    if (notice?.channel !== "email") unseen.add(message.id);
  }
  return unseen;
}
