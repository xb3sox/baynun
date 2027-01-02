import * as z from "zod";

/**
 * Replies and notes that are written and not sent yet, kept in this tab until
 * then: over another chat, a reload, and signing in again. They are one
 * person's: whoever else opens a chat here finds nothing.
 */
const KEY = "inbox-kept-draft";

/** The chats written in last; older drafts make room. */
const MAX_CHATS = 20;

const attemptSchema = z.object({ id: z.string(), payload: z.string() });

const draftSchema = z.object({
  organizationId: z.string(),
  conversationId: z.string(),
  reply: z.string(),
  note: z.string(),
  isNote: z.boolean(),
  /** What was tried already: trying again must not send it twice. */
  attempts: z.object({
    reply: attemptSchema.optional(),
    note: attemptSchema.optional(),
  }),
});

const storeSchema = z.object({
  userId: z.string(),
  drafts: z.array(draftSchema),
});

type StoredDraft = z.infer<typeof draftSchema>;

export type KeptDraft = StoredDraft & { userId: string };
export type DraftAttempts = StoredDraft["attempts"];
export type DraftOwner = Pick<
  KeptDraft,
  "userId" | "organizationId" | "conversationId"
>;

export function keepDraft({ userId, ...draft }: KeptDraft) {
  const others = draftsOf(userId).filter((kept) => !isSameChat(kept, draft));
  const hasText = draft.reply !== "" || draft.note !== "";
  store(userId, hasText ? [...others, draft].slice(-MAX_CHATS) : others);
}

/** Another person's drafts are thrown away unread. */
export function readDraft(owner: DraftOwner): StoredDraft | null {
  return draftsOf(owner.userId).find((kept) => isSameChat(kept, owner)) ?? null;
}

/** After a send, also one that ended after they left the chat. */
export function forgetSent(
  owner: DraftOwner,
  mode: "reply" | "note",
  text: string,
) {
  const kept = readDraft(owner);
  if (kept?.[mode] !== text) return;
  keepDraft({
    ...kept,
    userId: owner.userId,
    [mode]: "",
    attempts: { ...kept.attempts, [mode]: undefined },
  });
}

/** When they sign out. */
export function forgetDrafts() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was stored either.
  }
}

const isSameChat = (
  a: Omit<DraftOwner, "userId">,
  b: Omit<DraftOwner, "userId">,
) =>
  a.organizationId === b.organizationId &&
  a.conversationId === b.conversationId;

function draftsOf(userId: string): StoredDraft[] {
  try {
    const kept = storeSchema.safeParse(
      JSON.parse(sessionStorage.getItem(KEY) ?? "null"),
    ).data;
    if (kept?.userId === userId) return kept.drafts;
    sessionStorage.removeItem(KEY);
  } catch {
    // No storage in this browser, or not ours to read.
  }
  return [];
}

function store(userId: string, drafts: StoredDraft[]) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ userId, drafts }));
  } catch {
    // No storage in this browser: nothing to keep it in.
  }
}
