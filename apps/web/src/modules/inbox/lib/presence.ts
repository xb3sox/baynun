/**
 * Inbox presence rules (issue #517): who else views or types in a
 * conversation. Pure, so the timing and filtering are tested without a
 * browser; `use-presence.tsx` feeds it from the API's SSE stream.
 */
import * as z from "zod";

/** How often an open thread re-announces itself. */
export const PRESENCE_HEARTBEAT_MS = 10_000;
/** A viewer not heard from for this long is gone (the API uses the same). */
export const PRESENCE_TTL_MS = 30_000;
/** "Typing" shows this long after the last typing announcement. */
export const TYPING_TTL_MS = 6_000;
/** Keystrokes announce typing at most this often. */
export const TYPING_THROTTLE_MS = 3_000;

const presenceEventSchema = z.object({
  conversationId: z.string().min(1),
  userId: z.string().min(1),
  name: z.string(),
  state: z.enum(["viewing", "typing", "left"]),
});

const snapshotSchema = z.object({
  entries: z.array(
    presenceEventSchema.extend({ ageMs: z.number().nonnegative() }),
  ),
});

export type PresenceEvent = z.infer<typeof presenceEventSchema>;

export interface PresenceEntry {
  conversationId: string;
  userId: string;
  name: string;
  state: "viewing" | "typing";
  /** Local clock time the state was heard. */
  seenAt: number;
}

export type PresenceMap = ReadonlyMap<string, PresenceEntry>;

export interface ConversationPresence {
  viewing: string[];
  typing: string[];
}

const keyOf = (event: { userId: string; conversationId: string }) =>
  `${event.userId}:${event.conversationId}`;

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

/** A `presence` SSE event's data, or null when it is not one. */
export function parsePresenceEvent(data: string): PresenceEvent | null {
  const result = presenceEventSchema.safeParse(parseJson(data));
  return result.success ? result.data : null;
}

/** The viewers a fresh stream starts with (its `snapshot` event). */
export function presenceFromSnapshot(data: string, now: number): PresenceMap {
  const result = snapshotSchema.safeParse(parseJson(data));
  const map = new Map<string, PresenceEntry>();
  for (const { ageMs, ...event } of result.success ? result.data.entries : []) {
    if (event.state === "left") continue;
    map.set(keyOf(event), {
      ...event,
      state: event.state,
      seenAt: now - ageMs,
    });
  }
  return map;
}

/** The map after one live event: `left` removes the viewer. */
export function applyPresenceEvent(
  map: PresenceMap,
  event: PresenceEvent,
  now: number,
): PresenceMap {
  const next = new Map(map);
  if (event.state === "left") next.delete(keyOf(event));
  else next.set(keyOf(event), { ...event, state: event.state, seenAt: now });
  for (const [key, entry] of next) {
    if (now - entry.seenAt >= PRESENCE_TTL_MS) next.delete(key);
  }
  return next;
}

/**
 * Everyone else in one conversation right now, by name: typists (heard
 * typing within `TYPING_TTL_MS`) and the other viewers. The signed-in user
 * is never listed, in any of their tabs.
 */
export function presenceIn(
  map: PresenceMap,
  conversationId: string,
  selfId: string | undefined,
  now: number,
): ConversationPresence {
  const viewing: string[] = [];
  const typing: string[] = [];
  for (const entry of map.values()) {
    if (entry.conversationId !== conversationId || entry.userId === selfId) {
      continue;
    }
    const age = now - entry.seenAt;
    if (age >= PRESENCE_TTL_MS) continue;
    if (entry.state === "typing" && age < TYPING_TTL_MS) {
      typing.push(entry.name);
    } else {
      viewing.push(entry.name);
    }
  }
  return { viewing: viewing.sort(byName), typing: typing.sort(byName) };
}

const byName = (a: string, b: string) => a.localeCompare(b);

/** Names as one phrase in the UI language ("Sara and Ali", "سارة وعلي"). */
export function joinNames(names: string[], locale: string): string {
  return new Intl.ListFormat(locale, {
    style: "long",
    type: "conjunction",
  }).format(names);
}
