/**
 * Inbox presence (issue #517): who is viewing or typing in a conversation.
 * Ephemeral by design: nothing is stored. A member's browser announces its
 * state (`POST /inbox/presence`), the API publishes it with Postgres NOTIFY
 * on its workspace's channel, and every API process with an open presence
 * stream for that workspace LISTENs there and forwards it over SSE. One
 * channel per workspace, and each event is checked against the workspace it
 * arrived for, so no event can reach another tenant's stream.
 */
import { createHash } from "node:crypto";
import * as z from "zod";

import { and, eq } from "@workspace/db";
import { conversation } from "@workspace/db/schema";
import { db, sessionDb } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

export const PRESENCE_STATES = ["viewing", "typing", "left"] as const;
export type PresenceState = (typeof PRESENCE_STATES)[number];

/**
 * A viewer that has not announced itself for this long is gone (closed tab,
 * lost network). Browsers re-announce well within it.
 */
export const PRESENCE_TTL_MS = 30_000;

/** Names are display text; long ones are cut so a NOTIFY stays small. */
const MAX_NAME_LENGTH = 100;

const presenceEventSchema = z.object({
  workspaceId: z.string().min(1),
  conversationId: z.string().min(1),
  userId: z.string().min(1),
  name: z.string().max(MAX_NAME_LENGTH),
  state: z.enum(PRESENCE_STATES),
});

type PresenceMessage = z.infer<typeof presenceEventSchema>;

/** What a browser receives: the workspace id stays on the server. */
export type PresenceEvent = Omit<PresenceMessage, "workspaceId">;

export interface PresenceSnapshotEntry extends PresenceEvent {
  /** How long ago the server heard it, so clocks need not agree. */
  ageMs: number;
}

/**
 * The workspace's NOTIFY channel. Hashed so any id fits Postgres' 63-byte
 * identifier limit and needs no quoting; the payload still names the
 * workspace and is checked on arrival.
 */
export function presenceChannel(workspaceId: string): string {
  const digest = createHash("sha256").update(workspaceId).digest("hex");
  return `inbox_presence_${digest.slice(0, 32)}`;
}

type Listener = (event: PresenceEvent) => void;

interface WorkspaceHub {
  listeners: Set<Listener>;
  /** Latest state per viewer and conversation, for late subscribers. */
  entries: Map<string, { event: PresenceEvent; at: number }>;
  listening: Promise<{ unlisten: () => Promise<unknown> }>;
}

/** One LISTEN per workspace and process, shared by its open streams. */
const hubs = new Map<string, WorkspaceHub>();

const entryKey = (event: PresenceEvent) =>
  `${event.userId}:${event.conversationId}`;

function prune(hub: WorkspaceHub, now: number) {
  for (const [key, entry] of hub.entries) {
    if (now - entry.at >= PRESENCE_TTL_MS) hub.entries.delete(key);
  }
}

function receive(workspaceId: string, hub: WorkspaceHub, payload: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return;
  }
  const result = presenceEventSchema.safeParse(parsed);
  if (!result.success || result.data.workspaceId !== workspaceId) return;
  const { workspaceId: _workspaceId, ...event } = result.data;
  const now = Date.now();
  prune(hub, now);
  if (event.state === "left") hub.entries.delete(entryKey(event));
  else hub.entries.set(entryKey(event), { event, at: now });
  for (const listener of hub.listeners) {
    try {
      listener(event);
    } catch (error) {
      logger.error("inbox presence listener failed", error);
    }
  }
}

/**
 * Subscribes to a workspace's presence events. Resolves once this process
 * listens on the workspace channel, with the viewers it already knows of.
 * `close` must be called when the stream ends; the last one to close stops
 * listening.
 */
export async function subscribePresence(
  workspaceId: string,
  listener: Listener,
): Promise<{
  snapshot: PresenceSnapshotEntry[];
  close: () => Promise<void>;
}> {
  let hub = hubs.get(workspaceId);
  if (!hub) {
    const created: WorkspaceHub = {
      listeners: new Set(),
      entries: new Map(),
      listening: Promise.resolve({ unlisten: async () => undefined }),
    };
    // LISTEN needs a session connection, not the transaction pooler (#135).
    created.listening = sessionDb.$client.listen(
      presenceChannel(workspaceId),
      (payload) => receive(workspaceId, created, payload),
    );
    hubs.set(workspaceId, created);
    hub = created;
  }
  const current = hub;
  current.listeners.add(listener);

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    current.listeners.delete(listener);
    if (current.listeners.size > 0) return;
    if (hubs.get(workspaceId) === current) hubs.delete(workspaceId);
    try {
      await (await current.listening).unlisten();
    } catch (error) {
      logger.error("inbox presence unlisten failed", error);
    }
  };

  try {
    await current.listening;
  } catch (error) {
    await close();
    throw error;
  }

  const now = Date.now();
  prune(current, now);
  const snapshot = [...current.entries.values()].map(({ event, at }) => ({
    ...event,
    ageMs: now - at,
  }));
  return { snapshot, close };
}

/** Open presence subscriptions of a workspace in this process (tests). */
export function presenceSubscriberCount(workspaceId: string): number {
  return hubs.get(workspaceId)?.listeners.size ?? 0;
}

/**
 * Publishes a member's presence in one conversation of their workspace. The
 * conversation must belong to it (404 otherwise, as for every inbox route).
 */
export async function announcePresence(
  actor: { workspaceId: string; userId: string; name: string },
  conversationId: string,
  state: PresenceState,
) {
  const [row] = await db
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, actor.workspaceId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Conversation not found",
    });
  }
  const payload: PresenceMessage = {
    workspaceId: actor.workspaceId,
    conversationId,
    userId: actor.userId,
    name: actor.name.slice(0, MAX_NAME_LENGTH),
    state,
  };
  await db.$client.notify(
    presenceChannel(actor.workspaceId),
    JSON.stringify(payload),
  );
}
