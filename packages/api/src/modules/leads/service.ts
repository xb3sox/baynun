/**
 * Leads (issue #57). Every query is scoped by the workspace id from the
 * route. Chat-captured leads come from the model's `[[LEAD]]` directive
 * (`../chat/directive-actions`); staff read and update them here.
 */
import { and, desc, eq, gte, isNull, lt, or, sql } from "@workspace/db";
import {
  contact,
  conversation,
  lead,
  leadStatusEnum,
  member,
  notification,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import { leadCreatedEventData } from "../webhooks/events";
import {
  enqueueWebhookEvent,
  isWebhookSilentChannel,
} from "../webhooks/outbox";

import type { AuditTx } from "../audit/service";
import type { LeadDirective } from "../chat/directives";

type LeadRow = typeof lead.$inferSelect;
type ChannelValue = LeadRow["source"];
export type LeadStatus = LeadRow["status"];
export const LEAD_STATUSES = leadStatusEnum.enumValues;

/** Who acts, plus request metadata for the audit trail. */
export interface StaffActor {
  workspaceId: string;
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export function notFound(what: string): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: `${what} not found`,
  });
}

// ---------------------------------------------------------------------------
// Cursor pagination on (created_at, id) desc. Timestamps travel as Postgres
// text so microsecond precision survives the round trip.
// ---------------------------------------------------------------------------

const TIMESTAMP_TEXT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/;

export interface CreatedCursor {
  at: string;
  id: string;
}

export function encodeCreatedCursor(value: CreatedCursor): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function decodeCreatedCursor(raw: string): CreatedCursor {
  try {
    const value = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    if (
      typeof value.at === "string" &&
      TIMESTAMP_TEXT.test(value.at) &&
      !Number.isNaN(
        new Date(`${value.at.slice(0, 19).replace(" ", "T")}Z`).getTime(),
      ) &&
      typeof value.id === "string" &&
      value.id.length <= 128
    ) {
      return { at: value.at, id: value.id };
    }
  } catch {
    // fall through
  }
  throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
    code: "error.invalid_cursor",
    message: "Invalid pagination cursor",
  });
}

export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/** A verified, non-banned member of the workspace (share-locked). */
export async function assertVerifiedMember(
  tx: AuditTx,
  workspaceId: string,
  userId: string,
) {
  const [row] = await tx
    .select({ id: member.id })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, workspaceId),
        eq(member.userId, userId),
        eq(user.emailVerified, true),
        sql`coalesce(${user.isAnonymous}, false) = false`,
        sql`coalesce(${user.banned}, false) = false`,
      ),
    )
    .limit(1)
    .for("share");
  if (!row) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "lead.invalid_assignee",
      message: "Assignee must be a verified member of this workspace",
    });
  }
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

/**
 * The conversation's contact: the one already linked (WhatsApp links the
 * sender's verified number at ingest), else a NEW contact for this
 * conversation. A self-reported phone or email from an anonymous visitor is
 * never trusted to link the conversation to an existing contact (that would
 * let anyone attach their thread to somebody else's record), and an
 * unverified phone is never put on a contact either (channel ingest such as
 * WhatsApp resolves contacts by phone): it stays on the lead. Merging
 * contacts is a staff decision. Runs in the caller's transaction.
 */
export async function findOrCreateConversationContact(
  tx: AuditTx,
  input: {
    workspaceId: string;
    conversationId: string;
    visitorId: string;
    channel: ChannelValue;
    name?: string;
    email?: string;
  },
): Promise<{ id: string; phone: string | null }> {
  const [conv] = await tx
    .select({ contactId: conversation.contactId })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);
  if (!conv) throw notFound("Conversation");

  const select = {
    id: contact.id,
    phone: contact.phone,
    name: contact.name,
    email: contact.email,
  };
  if (conv.contactId) {
    const [linked] = await tx
      .select(select)
      .from(contact)
      .where(
        and(
          eq(contact.id, conv.contactId),
          eq(contact.workspaceId, input.workspaceId),
        ),
      )
      .limit(1);
    if (linked) {
      // Fill gaps on the conversation's own contact; never overwrite.
      const fill = {
        ...(!linked.name && input.name ? { name: input.name } : {}),
        ...(!linked.email && input.email
          ? { email: input.email.trim().toLowerCase() }
          : {}),
      };
      if (Object.keys(fill).length > 0) {
        await tx
          .update(contact)
          .set(fill)
          .where(
            and(
              eq(contact.id, linked.id),
              eq(contact.workspaceId, input.workspaceId),
            ),
          );
      }
      return { id: linked.id, phone: linked.phone };
    }
  }

  const [created] = await tx
    .insert(contact)
    .values({
      workspaceId: input.workspaceId,
      name: input.name,
      // Lower-cased like every stored address; never trusted (self-reported).
      email: input.email?.trim().toLowerCase() || undefined,
      visitorId: input.visitorId,
      channel: input.channel,
    })
    .returning(select);
  if (!created) throw new Error("Contact could not be created");

  await tx
    .update(conversation)
    .set({ contactId: created.id })
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
        isNull(conversation.contactId),
      ),
    );
  return { id: created.id, phone: created.phone };
}

// ---------------------------------------------------------------------------
// Directive capture
// ---------------------------------------------------------------------------

/**
 * What captured a lead: a chat directive, a handoff that left details, or
 * the pre-chat form.
 */
export type LeadCapture =
  | { by: "directive"; messageId: string }
  | { by: "handoff" }
  | { by: "pre_chat" }
  /** A flow's answers saved to `name`, `email` or `phone` (issue #494). */
  | { by: "flow" };

/**
 * The one writer for a conversation's lead (chat directive, handoff with
 * contact details): creates it, or updates it when one exists, so repeated
 * captures never duplicate. Locks the conversation row first, the same lock
 * the widget's lead endpoint takes, so concurrent writers serialise.
 * Tenant-scoped by `workspaceId` throughout. Notification + audit on create;
 * audit on a real change; nothing when the same details arrive again.
 */
export async function upsertConversationLead(
  tx: AuditTx,
  input: {
    workspaceId: string;
    agentId: string;
    conversationId: string;
    visitorId: string;
    channel: ChannelValue;
    lead: LeadDirective;
    interest?: string;
    capture: LeadCapture;
  },
): Promise<{ leadId: string; created: boolean }> {
  const fields = input.lead;
  const capture =
    input.capture.by === "directive"
      ? { source: "directive", messageId: input.capture.messageId }
      : { source: input.capture.by };
  const [locked] = await tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    )
    .for("update");
  if (!locked) throw notFound("Conversation");
  const linked = await findOrCreateConversationContact(tx, {
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
    visitorId: input.visitorId,
    channel: input.channel,
    name: fields.name,
    email: fields.email,
  });

  const [existing] = await tx
    .select()
    .from(lead)
    .where(
      and(
        eq(lead.workspaceId, input.workspaceId),
        eq(lead.conversationId, input.conversationId),
      ),
    )
    .orderBy(desc(lead.createdAt), desc(lead.id))
    .limit(1)
    .for("update");

  if (existing) {
    const changes: Partial<typeof lead.$inferInsert> = {};
    for (const key of ["name", "phone", "email"] as const) {
      const value = fields[key];
      if (value && value !== existing[key]) changes[key] = value;
    }
    if (!existing.contactId) changes.contactId = linked.id;
    if (Object.keys(changes).length === 0) {
      return { leadId: existing.id, created: false };
    }
    await tx
      .update(lead)
      .set(changes)
      .where(
        and(eq(lead.id, existing.id), eq(lead.workspaceId, input.workspaceId)),
      );
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "system",
        action: "lead.updated",
        resourceType: "lead",
        resourceId: existing.id,
        diff: {
          conversationId: input.conversationId,
          ...capture,
          fields: Object.keys(changes),
        },
      },
      tx,
    );
    return { leadId: existing.id, created: false };
  }

  const [inserted] = await tx
    .insert(lead)
    .values({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      conversationId: input.conversationId,
      contactId: linked.id,
      visitorId: input.visitorId,
      name: fields.name,
      phone: fields.phone,
      email: fields.email,
      interest: input.interest?.slice(0, 200),
      source: input.channel,
      metadata:
        input.capture.by === "directive"
          ? { capturedBy: "directive", messageId: input.capture.messageId }
          : { capturedBy: input.capture.by },
    })
    .returning();
  if (!inserted) throw new Error("Lead could not be stored");

  await tx
    .update(conversation)
    .set({ leadCaptured: true })
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    );
  await tx.insert(notification).values({
    workspaceId: input.workspaceId,
    type: "lead",
    title: "New lead captured",
    body: fields.name ?? null,
    resourceRef: inserted.id,
  });
  await recordAuditEvent(
    {
      workspaceId: input.workspaceId,
      actorType: "system",
      action: "lead.captured",
      resourceType: "lead",
      resourceId: inserted.id,
      // PII-safe: which fields were given, never their values.
      diff: {
        conversationId: input.conversationId,
        ...capture,
        hasName: Boolean(fields.name),
        hasPhone: Boolean(fields.phone),
        hasEmail: Boolean(fields.email),
      },
    },
    tx,
  );
  if (!isWebhookSilentChannel(input.channel)) {
    await enqueueWebhookEvent(tx, {
      workspaceId: input.workspaceId,
      type: "lead.created",
      data: { ...leadCreatedEventData(inserted) },
    });
  }
  return { leadId: inserted.id, created: true };
}

// ---------------------------------------------------------------------------
// Staff API
// ---------------------------------------------------------------------------

const leadSelect = {
  id: lead.id,
  agentId: lead.agentId,
  conversationId: lead.conversationId,
  contactId: lead.contactId,
  name: lead.name,
  email: lead.email,
  phone: lead.phone,
  company: lead.company,
  status: lead.status,
  interest: lead.interest,
  notes: lead.notes,
  source: lead.source,
  assignedUserId: lead.assignedUserId,
  createdAt: lead.createdAt,
  updatedAt: lead.updatedAt,
};

export interface ListLeadsInput {
  workspaceId: string;
  status?: LeadStatus;
  agentId?: string;
  conversationId?: string;
  from?: Date;
  to?: Date;
  q?: string;
  cursor?: string;
  limit: number;
}

export async function listLeads(input: ListLeadsInput) {
  const cursor = input.cursor ? decodeCreatedCursor(input.cursor) : undefined;
  const pattern = input.q ? likePattern(input.q) : undefined;
  const rows = await db
    .select({ ...leadSelect, cursorAt: sql<string>`${lead.createdAt}::text` })
    .from(lead)
    .where(
      and(
        eq(lead.workspaceId, input.workspaceId),
        input.status ? eq(lead.status, input.status) : undefined,
        input.agentId ? eq(lead.agentId, input.agentId) : undefined,
        input.conversationId
          ? eq(lead.conversationId, input.conversationId)
          : undefined,
        input.from ? gte(lead.createdAt, input.from) : undefined,
        input.to ? lt(lead.createdAt, input.to) : undefined,
        pattern
          ? or(
              sql`${lead.name} ilike ${pattern}`,
              sql`${lead.email} ilike ${pattern}`,
              sql`${lead.phone} ilike ${pattern}`,
              sql`${lead.company} ilike ${pattern}`,
            )
          : undefined,
        cursor
          ? sql`(${lead.createdAt}, ${lead.id}) < (${cursor.at}::timestamp, ${cursor.id})`
          : undefined,
      ),
    )
    .orderBy(desc(lead.createdAt), desc(lead.id))
    .limit(input.limit + 1);

  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    leads: page.map(({ cursorAt: _cursorAt, ...row }) => row),
    nextCursor:
      rows.length > input.limit && last
        ? encodeCreatedCursor({ at: last.cursorAt, id: last.id })
        : null,
  };
}

export async function getLead(workspaceId: string, leadId: string) {
  const [row] = await db
    .select({
      ...leadSelect,
      contact: {
        id: contact.id,
        name: contact.name,
        phone: contact.phone,
        email: contact.email,
      },
      conversation: {
        id: conversation.id,
        channel: conversation.channel,
        status: conversation.status,
      },
    })
    .from(lead)
    .leftJoin(
      contact,
      and(eq(contact.id, lead.contactId), eq(contact.workspaceId, workspaceId)),
    )
    .leftJoin(
      conversation,
      and(
        eq(conversation.id, lead.conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .where(and(eq(lead.id, leadId), eq(lead.workspaceId, workspaceId)))
    .limit(1);
  if (!row) throw notFound("Lead");
  return {
    ...row,
    contact: row.contact?.id ? row.contact : null,
    conversation: row.conversation?.id ? row.conversation : null,
  };
}

export interface UpdateLeadInput {
  status?: LeadStatus;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  company?: string | null;
  interest?: string | null;
  notes?: string | null;
  assignedUserId?: string | null;
}

export async function updateLead(
  actor: StaffActor,
  leadId: string,
  patch: UpdateLeadInput,
) {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(lead)
      .where(and(eq(lead.id, leadId), eq(lead.workspaceId, actor.workspaceId)))
      .limit(1)
      .for("update");
    if (!row) throw notFound("Lead");
    if (patch.assignedUserId) {
      await assertVerifiedMember(tx, actor.workspaceId, patch.assignedUserId);
    }
    const changes: Partial<typeof lead.$inferInsert> = {};
    for (const [key, value] of Object.entries(patch) as Array<
      [keyof UpdateLeadInput, string | null | undefined]
    >) {
      if (value !== undefined && value !== row[key]) {
        (changes as Record<string, unknown>)[key] = value;
      }
    }
    const next = { ...row, ...changes };
    if (!next.name && !next.phone && !next.email) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "lead.identity_required",
        message: "A lead needs a name, phone or email",
      });
    }
    if (Object.keys(changes).length === 0) return;
    await tx
      .update(lead)
      .set(changes)
      .where(and(eq(lead.id, leadId), eq(lead.workspaceId, actor.workspaceId)));
    await recordAuditEvent(
      {
        workspaceId: actor.workspaceId,
        actorType: "user",
        actorId: actor.userId,
        action: "lead.update",
        resourceType: "lead",
        resourceId: leadId,
        ipAddress: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
        // PII-safe: field names, plus status/assignee transitions.
        diff: {
          fields: Object.keys(changes),
          ...(changes.status
            ? { status: { from: row.status, to: changes.status } }
            : {}),
          ...("assignedUserId" in changes
            ? {
                assignedUserId: {
                  from: row.assignedUserId,
                  to: changes.assignedUserId,
                },
              }
            : {}),
        },
      },
      tx,
    );
  });
  return getLead(actor.workspaceId, leadId);
}
