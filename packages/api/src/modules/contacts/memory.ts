/**
 * Per-contact memory (issue #603). After a conversation with an identified
 * contact, the worker's analysis call also writes a short reflection (what
 * happened, why, the next step); the newest few are read back into the
 * prompt when the contact returns, within the public prompt budget.
 *
 * Only an identified contact has memory: a phone (WhatsApp, calls), a
 * trusted email or a verified website identity. An anonymous widget visitor
 * gets none. Every query is scoped by workspace; rows go with the contact
 * (delete, privacy erase) and with their conversation (retention sweeps)
 * through tenant-qualified cascading FKs. Ships dark behind
 * CONTACT_MEMORY_ENABLED.
 */
import { and, asc, desc, eq, inArray, ne, sql } from "@workspace/db";
import {
  contact,
  contactMemory,
  conversation,
  conversationAnalysis,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { NodeEnv } from "@workspace/shared/constants";
import { generateId } from "@workspace/shared/utils";

import { env } from "../../env";
import { recordAuditEvent } from "../audit/service";
import { notFound } from "../leads/service";

import type { AuditTx } from "../audit/service";
import type { StaffActor } from "../leads/service";

/** Reflections read into the prompt, newest first (budget trims more). */
export const PROMPT_MEMORY_LIMIT = 3;
/** Reflections listed on the contact page. */
export const MEMORY_LIST_LIMIT = 50;

let enabledTestOverride: boolean | null = null;

/** Contact memory ships dark: on only with CONTACT_MEMORY_ENABLED=true. */
export function isContactMemoryEnabled(): boolean {
  return (enabledTestOverride ?? env.CONTACT_MEMORY_ENABLED) === true;
}

/** Test hook; ignored in production. */
export function setContactMemoryEnabledForTest(value: boolean | null): void {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) return;
  enabledTestOverride = value;
}

/** SQL: the contact is a known person, not an anonymous visitor. */
const identifiedContactSql = sql`(${contact.phone} is not null
  or ${contact.externalId} is not null
  or (${contact.emailTrusted} and ${contact.email} is not null))`;

/**
 * Who may READ memory: stricter than writing, and an allowlist. Only
 * channels whose platform vouches for the sender (WhatsApp, email,
 * Telegram, Messenger, Instagram) use the contact's identity as is. Web
 * chats (widget, hosted) and the API need a verified website identity: a
 * visitor token on a shared browser must not reach a merged contact's
 * memory. Chatwoot inboxes read none (a Chatwoot turn never re-verifies the
 * sender's identity), nor do calls (spoofable caller id), the playground
 * or any channel added later.
 */
const memoryReaderSql = sql`(case
  when ${conversation.channel} in ('whatsapp', 'email', 'telegram', 'messenger', 'instagram')
    then ${identifiedContactSql}
  when ${conversation.channel} in ('widget', 'hosted', 'api')
    then ${contact.externalId} is not null
  else false end)`;

/**
 * The conversation's contact when it is identified (and memory is on);
 * null otherwise.
 */
export async function identifiedContactOf(
  workspaceId: string,
  conversationId: string,
  /** Check the stricter read rule (prompt), not the write rule. */
  forReading = false,
): Promise<string | null> {
  if (!isContactMemoryEnabled()) return null;
  const [row] = await db
    .select({ id: contact.id })
    .from(conversation)
    .innerJoin(
      contact,
      and(
        eq(contact.id, conversation.contactId),
        eq(contact.workspaceId, conversation.workspaceId),
      ),
    )
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, workspaceId),
        forReading ? memoryReaderSql : identifiedContactSql,
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

export interface ContactReflectionInput {
  workspaceId: string;
  contactId: string;
  conversationId: string;
  happened: string;
  why: string;
  nextStep: string;
  model: string;
}

/**
 * Stores (or refreshes) the conversation's reflection. Skipped when the
 * conversation no longer belongs to that contact (re-linked or erased
 * meanwhile), so a reflection never lands on the wrong person, and when
 * staff deleted its memory (a deletion sticks).
 */
export async function storeContactReflection(
  tx: AuditTx,
  input: ContactReflectionInput,
): Promise<void> {
  const values = {
    happened: input.happened,
    why: input.why,
    nextStep: input.nextStep,
    model: input.model,
  };
  await tx.execute(sql`
    insert into ${contactMemory}
      (id, workspace_id, contact_id, conversation_id, happened, why, next_step, model)
    select ${generateId()}, ${input.workspaceId}, ${input.contactId},
      ${input.conversationId}, ${values.happened}, ${values.why},
      ${values.nextStep}, ${values.model}
    from ${conversation}
    where ${conversation.id} = ${input.conversationId}
      and ${conversation.workspaceId} = ${input.workspaceId}
      and ${conversation.contactId} = ${input.contactId}
      and not exists (select 1 from ${conversationAnalysis}
        where ${conversationAnalysis.conversationId} = ${input.conversationId}
          and ${conversationAnalysis.memoryForgotten})
    on conflict (conversation_id) do update set
      contact_id = excluded.contact_id,
      happened = excluded.happened,
      why = excluded.why,
      next_step = excluded.next_step,
      model = excluded.model,
      updated_at = now()
    where ${contactMemory.workspaceId} = excluded.workspace_id`);
}

export interface PromptMemory {
  happened: string;
  why: string;
  nextStep: string;
  updatedAt: Date;
}

/**
 * The identified contact's latest reflections from other conversations,
 * newest first, for the prompt. Empty when memory is off, the contact is
 * anonymous or there is none.
 */
export async function loadPromptMemory(
  workspaceId: string,
  conversationId: string,
): Promise<PromptMemory[]> {
  const contactId = await identifiedContactOf(
    workspaceId,
    conversationId,
    true,
  );
  if (!contactId) return [];
  return db
    .select({
      happened: contactMemory.happened,
      why: contactMemory.why,
      nextStep: contactMemory.nextStep,
      updatedAt: contactMemory.updatedAt,
    })
    .from(contactMemory)
    .where(
      and(
        eq(contactMemory.workspaceId, workspaceId),
        eq(contactMemory.contactId, contactId),
        ne(contactMemory.conversationId, conversationId),
      ),
    )
    .orderBy(desc(contactMemory.updatedAt), desc(contactMemory.id))
    .limit(PROMPT_MEMORY_LIMIT);
}

/** The contact's reflections, newest first, for staff. */
export async function listContactMemory(
  workspaceId: string,
  contactId: string,
) {
  return db
    .select({
      id: contactMemory.id,
      conversationId: contactMemory.conversationId,
      happened: contactMemory.happened,
      why: contactMemory.why,
      nextStep: contactMemory.nextStep,
      updatedAt: contactMemory.updatedAt,
    })
    .from(contactMemory)
    .where(
      and(
        eq(contactMemory.workspaceId, workspaceId),
        eq(contactMemory.contactId, contactId),
      ),
    )
    .orderBy(desc(contactMemory.updatedAt), desc(contactMemory.id))
    .limit(MEMORY_LIST_LIMIT);
}

/**
 * Deletes one reflection, or all of the contact's when `memoryId` is
 * omitted. A contact or reflection of another workspace is a 404.
 */
export async function deleteContactMemory(
  actor: StaffActor,
  contactId: string,
  memoryId?: string,
): Promise<{ deleted: number }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: contact.id })
      .from(contact)
      .where(
        and(
          eq(contact.id, contactId),
          eq(contact.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1);
    if (!row) throw notFound("Contact");
    const target = and(
      eq(contactMemory.workspaceId, actor.workspaceId),
      eq(contactMemory.contactId, contactId),
      memoryId ? eq(contactMemory.id, memoryId) : undefined,
    );
    // The worker's lock order (analysis row, then memory row): lock the
    // analysis rows first, so a re-analysis storing the same conversation
    // waits instead of deadlocking with this delete.
    await tx
      .select({ conversationId: conversationAnalysis.conversationId })
      .from(conversationAnalysis)
      .where(
        and(
          eq(conversationAnalysis.workspaceId, actor.workspaceId),
          inArray(
            conversationAnalysis.conversationId,
            tx
              .select({ conversationId: contactMemory.conversationId })
              .from(contactMemory)
              .where(target),
          ),
        ),
      )
      .orderBy(asc(conversationAnalysis.conversationId))
      .for("update");
    const deleted = await tx.delete(contactMemory).where(target).returning({
      id: contactMemory.id,
      conversationId: contactMemory.conversationId,
    });
    if (memoryId && deleted.length === 0) throw notFound("Memory");
    // A later re-analysis of these conversations must not write it again.
    if (deleted.length > 0) {
      await tx
        .update(conversationAnalysis)
        .set({ memoryForgotten: true })
        .where(
          and(
            eq(conversationAnalysis.workspaceId, actor.workspaceId),
            inArray(
              conversationAnalysis.conversationId,
              deleted.map((row) => row.conversationId),
            ),
          ),
        );
    }
    await recordAuditEvent(
      {
        workspaceId: actor.workspaceId,
        actorType: "user",
        actorId: actor.userId,
        action: "contact.memory_delete",
        resourceType: "contact",
        resourceId: contactId,
        ipAddress: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
        diff: { memoryId: memoryId ?? null, deleted: deleted.length },
      },
      tx,
    );
    return { deleted: deleted.length };
  });
}
