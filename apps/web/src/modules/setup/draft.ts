import { useSyncExternalStore } from "react";
import * as z from "zod";

import {
  AGENT_TEMPLATES,
  AGENT_TONES,
  DEFAULT_AGENT_TEMPLATE,
  DEFAULT_AGENT_TONE,
} from "@workspace/shared/constants";

import { AGENT_LANGUAGES } from "../agents/lib/create-flow";

/**
 * The answers so far, kept in this tab only, so a refresh or a language switch
 * loses nothing. Whatever a person has not touched is left out and follows the
 * other answers. The agreement is never kept: it is ticked on the form or not
 * at all.
 */
const draftSchema = z.object({
  /** As typed, for the field. */
  address: z.string().default(""),
  /** The checked address, `null` for "I don't have a website". */
  site: z.string().nullable().optional(),
  businessName: z.string().optional(),
  /** Left out until a kind of business is chosen; see `templateOf`. */
  template: z.enum(AGENT_TEMPLATES.map(({ id }) => id)).optional(),
  agentName: z.string().optional(),
  language: z.enum(AGENT_LANGUAGES).optional(),
  tone: z.enum(AGENT_TONES).default(DEFAULT_AGENT_TONE),
});

export type SetupDraft = z.infer<typeof draftSchema>;

/** What the agent starts from: the one for any business until one is chosen. */
export const templateOf = (chosen: SetupDraft["template"]) =>
  AGENT_TEMPLATES.find(({ id }) => id === (chosen ?? DEFAULT_AGENT_TEMPLATE)) ??
  AGENT_TEMPLATES[0];

const EMPTY: SetupDraft = draftSchema.parse({});

const keyFor = (userId: string) => `baynun:setup:${userId}`;

const listeners = new Set<() => void>();
/** Read once per value, so React sees the same object until it changes. */
const cache = new Map<string, SetupDraft>();

export function readDraft(userId: string): SetupDraft {
  const cached = cache.get(userId);
  if (cached) return cached;
  const draft = parse(stored(userId));
  cache.set(userId, draft);
  return draft;
}

export function saveDraft(userId: string, changes: Partial<SetupDraft>) {
  const draft = { ...readDraft(userId), ...changes };
  cache.set(userId, draft);
  try {
    sessionStorage.setItem(keyFor(userId), JSON.stringify(draft));
  } catch {
    // Storage is blocked or full: the answers last until the page closes.
  }
  for (const listener of listeners) listener();
}

export function clearDraft(userId: string) {
  cache.delete(userId);
  try {
    sessionStorage.removeItem(keyFor(userId));
  } catch {
    // Nothing was stored either.
  }
  for (const listener of listeners) listener();
}

/** `null` on the server and while hydrating: the form waits for the answers. */
export function useSetupDraft(userId: string): SetupDraft | null {
  return useSyncExternalStore(
    subscribe,
    () => readDraft(userId),
    () => null,
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function stored(userId: string): string | null {
  try {
    return sessionStorage.getItem(keyFor(userId));
  } catch {
    return null;
  }
}

function parse(raw: string | null): SetupDraft {
  if (!raw) return EMPTY;
  try {
    return draftSchema.parse(JSON.parse(raw));
  } catch {
    return EMPTY;
  }
}
