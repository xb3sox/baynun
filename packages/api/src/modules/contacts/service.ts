/**
 * Contacts (issue #480): one profile per customer per workspace, with
 * owner-defined custom fields, staff notes, saved segments, CSV import and
 * export, and staff-confirmed merges. Every query is scoped by the workspace
 * id from the route; a child id from another workspace is a 404.
 *
 * Identity: WhatsApp resolves a contact by its phone (unique per workspace)
 * and the email channel by its trusted address (unique among trusted ones).
 * Imports and staff edits write the same keys, so a contact that has both
 * is the same row on both channels. A widget visitor's self-reported phone
 * or email never links on its own (anyone could type somebody else's): the
 * contact page lists the matching contacts and staff merge them.
 */
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from "@workspace/db";
import {
  appointmentRequest,
  channelConnection,
  channelOptOut,
  contact,
  contactField,
  contactMemory,
  contactNote,
  contactSegment,
  conversation,
  conversationLabel,
  label,
  lead,
  member,
  notification,
  outboxEvent,
  toolInvocation,
  unresolvedInquiry,
  user,
  voiceCall,
  voiceOptOut,
  whatsappEventSend,
  whatsappOptOut,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import {
  decodeCreatedCursor,
  encodeCreatedCursor,
  notFound,
} from "../leads/service";
import { moveMissionContacts } from "../missions/merge";
import { contactConversations, contactLeads } from "../privacy/contact-links";
import { moveCampaignRecipients } from "../whatsapp/campaign-merge";
import {
  ContactImportError,
  MAX_REPORTED_ERRORS,
  parseCsv,
  planContactImport,
  toContactsCsv,
} from "./csv";
import {
  MAX_FIELDS_PER_WORKSPACE,
  parseFieldValue,
  RESERVED_FIELD_KEYS,
} from "./fields";
import { contactFilterSql } from "./filters";
import {
  normalizeContactEmail,
  normalizeContactPhone,
  phoneMatchKey,
} from "./identity";
import { listContactMemory } from "./memory";

import type { AuditTx } from "../audit/service";
import type { StaffActor } from "../leads/service";
import type { ImportRow, ImportRowError } from "./csv";
import type { ContactFieldType } from "./fields";
import type { ContactFilter } from "./filters";
import type { SQL } from "@workspace/db";

type ContactRow = typeof contact.$inferSelect;

export const MAX_SEGMENTS_PER_WORKSPACE = 100;
export const MAX_EXPORT_ROWS = 20_000;
const DETAIL_LIST_LIMIT = 25;
const NOTE_LIST_LIMIT = 100;
const DUPLICATE_LIMIT = 10;
const IMPORT_BATCH = 500;

export type WhatsAppConsent = "opted_out" | "opted_in" | "unknown" | "none";

function unprocessable(code: string, message: string): HttpException {
  return new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
    code,
    message,
  });
}

function conflict(code: string, message: string): HttpException {
  return new HttpException(HttpStatusCode.CONFLICT, { code, message });
}

/** Postgres unique violation, and on which constraint/index. */
function uniqueViolation(error: unknown): string | null {
  const cause =
    (error as { cause?: { code?: unknown; constraint_name?: unknown } } | null)
      ?.cause ?? (error as { code?: unknown; constraint_name?: unknown });
  if (cause?.code !== "23505") return null;
  return typeof cause.constraint_name === "string" ? cause.constraint_name : "";
}

function identityConflict(error: unknown): HttpException | null {
  const constraint = uniqueViolation(error);
  if (constraint === null) return null;
  return constraint === "contact_workspace_phone_idx"
    ? conflict("contact.phone_taken", "Another contact has this phone number")
    : conflict("contact.email_taken", "Another contact has this email");
}

/** `action` is `<resourceType>.<verb>`; diffs carry no PII values. */
function audit(
  actor: StaffActor,
  action: `${"contact" | "contact_field" | "contact_segment"}.${string}`,
  resourceId: string,
  diff: Record<string, unknown>,
  tx?: AuditTx,
) {
  return recordAuditEvent(
    {
      workspaceId: actor.workspaceId,
      actorType: "user",
      actorId: actor.userId,
      action,
      resourceType: action.slice(0, action.indexOf(".")),
      resourceId,
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
      diff,
    },
    tx,
  );
}

/** Consent from the contact's latest opt-out / opt-in keywords (#143). */
function whatsappConsentSql(workspaceId: string): SQL<WhatsAppConsent> {
  const anyRow = (optedOut: boolean) =>
    sql`exists (select 1 from ${whatsappOptOut} where ${and(
      eq(whatsappOptOut.contactId, contact.id),
      eq(whatsappOptOut.workspaceId, workspaceId),
      eq(whatsappOptOut.optedOut, optedOut),
    )})`;
  return sql<WhatsAppConsent>`case
    when ${anyRow(true)} then 'opted_out'
    when ${anyRow(false)} then 'opted_in'
    when ${contact.phone} is null then 'none'
    else 'unknown' end`;
}

// ---------------------------------------------------------------------------
// Custom fields
// ---------------------------------------------------------------------------

const fieldSelect = {
  id: contactField.id,
  key: contactField.key,
  label: contactField.label,
  type: contactField.type,
  options: contactField.options,
  position: contactField.position,
};

export function listContactFields(workspaceId: string) {
  return db
    .select(fieldSelect)
    .from(contactField)
    .where(eq(contactField.workspaceId, workspaceId))
    .orderBy(asc(contactField.position), asc(contactField.createdAt));
}

function checkOptions(type: ContactFieldType, options: readonly string[]) {
  if (type === "select" && options.length === 0) {
    throw unprocessable(
      "contact.field_options_required",
      "A choice field needs at least one option",
    );
  }
  if (type !== "select" && options.length > 0) {
    throw unprocessable(
      "contact.field_options_unexpected",
      "Only choice fields take options",
    );
  }
  if (new Set(options).size !== options.length) {
    throw unprocessable(
      "contact.field_options_duplicate",
      "Options must be unique",
    );
  }
}

export async function createContactField(
  actor: StaffActor,
  input: {
    key: string;
    label: string;
    type: ContactFieldType;
    options: string[];
  },
) {
  if (RESERVED_FIELD_KEYS.has(input.key)) {
    throw unprocessable("contact.field_key_reserved", "This key is built in");
  }
  checkOptions(input.type, input.options);
  try {
    return await db.transaction(async (tx) => {
      // Serialises the per-workspace cap.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`contact-fields:${actor.workspaceId}`}))`,
      );
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(contactField)
        .where(eq(contactField.workspaceId, actor.workspaceId));
      if ((count?.n ?? 0) >= MAX_FIELDS_PER_WORKSPACE) {
        throw unprocessable(
          "contact.field_limit",
          `A workspace can define up to ${MAX_FIELDS_PER_WORKSPACE} fields`,
        );
      }
      const [row] = await tx
        .insert(contactField)
        .values({
          workspaceId: actor.workspaceId,
          key: input.key,
          label: input.label,
          type: input.type,
          options: input.options,
          position: count?.n ?? 0,
        })
        .returning(fieldSelect);
      if (!row) throw new Error("Contact field could not be created");
      await audit(
        actor,
        "contact_field.create",
        row.id,
        { name: row.label, key: row.key, type: row.type },
        tx,
      );
      return row;
    });
  } catch (error) {
    if (uniqueViolation(error) !== null) {
      throw conflict("contact.field_key_taken", "This key is already used");
    }
    throw error;
  }
}

export async function updateContactField(
  actor: StaffActor,
  fieldId: string,
  patch: { label?: string; options?: string[]; position?: number },
) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select(fieldSelect)
      .from(contactField)
      .where(
        and(
          eq(contactField.id, fieldId),
          eq(contactField.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1)
      .for("update");
    if (!row) throw notFound("Contact field");
    if (patch.options) checkOptions(row.type, patch.options);
    const [updated] = await tx
      .update(contactField)
      .set(patch)
      .where(
        and(
          eq(contactField.id, fieldId),
          eq(contactField.workspaceId, actor.workspaceId),
        ),
      )
      .returning(fieldSelect);
    await audit(
      actor,
      "contact_field.update",
      fieldId,
      {
        name: (updated ?? row).label,
        key: row.key,
        fields: Object.keys(patch),
      },
      tx,
    );
    return updated ?? row;
  });
}

/** Deletes the field and its value on every contact of the workspace. */
export async function deleteContactField(actor: StaffActor, fieldId: string) {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .delete(contactField)
      .where(
        and(
          eq(contactField.id, fieldId),
          eq(contactField.workspaceId, actor.workspaceId),
        ),
      )
      .returning({ key: contactField.key, label: contactField.label });
    if (!row) throw notFound("Contact field");
    await tx
      .update(contact)
      .set({ customFields: sql`${contact.customFields} - ${row.key}` })
      .where(
        and(
          eq(contact.workspaceId, actor.workspaceId),
          sql`${contact.customFields} ? ${row.key}`,
        ),
      );
    await audit(
      actor,
      "contact_field.delete",
      fieldId,
      { name: row.label, key: row.key },
      tx,
    );
  });
}

// ---------------------------------------------------------------------------
// Segments
// ---------------------------------------------------------------------------

const segmentSelect = {
  id: contactSegment.id,
  name: contactSegment.name,
  filter: contactSegment.filter,
  createdAt: contactSegment.createdAt,
  updatedAt: contactSegment.updatedAt,
};

export function listContactSegments(workspaceId: string) {
  return db
    .select(segmentSelect)
    .from(contactSegment)
    .where(eq(contactSegment.workspaceId, workspaceId))
    .orderBy(asc(contactSegment.name));
}

async function getSegmentFilter(
  workspaceId: string,
  segmentId: string,
): Promise<ContactFilter> {
  const [row] = await db
    .select({ filter: contactSegment.filter })
    .from(contactSegment)
    .where(
      and(
        eq(contactSegment.id, segmentId),
        eq(contactSegment.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!row) throw notFound("Segment");
  return row.filter;
}

function segmentNameTaken(): HttpException {
  return conflict("contact.segment_name_taken", "A segment has this name");
}

export async function createContactSegment(
  actor: StaffActor,
  input: { name: string; filter: ContactFilter },
) {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`contact-segments:${actor.workspaceId}`}))`,
      );
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(contactSegment)
        .where(eq(contactSegment.workspaceId, actor.workspaceId));
      if ((count?.n ?? 0) >= MAX_SEGMENTS_PER_WORKSPACE) {
        throw unprocessable(
          "contact.segment_limit",
          `A workspace can save up to ${MAX_SEGMENTS_PER_WORKSPACE} segments`,
        );
      }
      const [row] = await tx
        .insert(contactSegment)
        .values({
          workspaceId: actor.workspaceId,
          name: input.name,
          filter: input.filter,
          createdByUserId: actor.userId,
        })
        .returning(segmentSelect);
      if (!row) throw new Error("Segment could not be created");
      await audit(
        actor,
        "contact_segment.create",
        row.id,
        { name: row.name },
        tx,
      );
      return row;
    });
  } catch (error) {
    if (uniqueViolation(error) !== null) throw segmentNameTaken();
    throw error;
  }
}

export async function updateContactSegment(
  actor: StaffActor,
  segmentId: string,
  patch: { name?: string; filter?: ContactFilter },
) {
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .update(contactSegment)
        .set(patch)
        .where(
          and(
            eq(contactSegment.id, segmentId),
            eq(contactSegment.workspaceId, actor.workspaceId),
          ),
        )
        .returning(segmentSelect);
      if (!row) throw notFound("Segment");
      await audit(
        actor,
        "contact_segment.update",
        segmentId,
        { name: row.name, fields: Object.keys(patch) },
        tx,
      );
      return row;
    });
  } catch (error) {
    if (uniqueViolation(error) !== null) throw segmentNameTaken();
    throw error;
  }
}

export async function deleteContactSegment(
  actor: StaffActor,
  segmentId: string,
) {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .delete(contactSegment)
      .where(
        and(
          eq(contactSegment.id, segmentId),
          eq(contactSegment.workspaceId, actor.workspaceId),
        ),
      )
      .returning({ name: contactSegment.name });
    if (!row) throw notFound("Segment");
    await audit(
      actor,
      "contact_segment.delete",
      segmentId,
      { name: row.name },
      tx,
    );
  });
}

// ---------------------------------------------------------------------------
// Contacts: list, export
// ---------------------------------------------------------------------------

/**
 * The number the customer last typed, as typed (issue #1131), while the
 * contact has none of its own. Anyone can type any number, so it stays on the
 * lead and is only shown, marked as not verified.
 */
function typedPhoneSql(workspaceId: string): SQL<string | null> {
  return sql<
    string | null
  >`case when ${contact.phone} is null then (select ${lead.phone} from ${lead} where ${and(
    eq(lead.contactId, contact.id),
    eq(lead.workspaceId, workspaceId),
    ne(lead.phone, ""),
  )} order by ${desc(lead.createdAt)}, ${desc(lead.id)} limit 1) end`;
}

function contactSummarySelect(workspaceId: string) {
  return {
    id: contact.id,
    name: contact.name,
    email: contact.email,
    emailTrusted: contact.emailTrusted,
    phone: contact.phone,
    typedPhone: typedPhoneSql(workspaceId),
    channel: contact.channel,
    customFields: contact.customFields,
    whatsappStatus: whatsappConsentSql(workspaceId),
    createdAt: contact.createdAt,
    updatedAt: contact.updatedAt,
  };
}

export interface ContactQuery {
  workspaceId: string;
  filter?: ContactFilter;
  segmentId?: string;
}

/** The workspace scope plus the segment's and the ad-hoc filter's terms. */
async function contactWhere(input: ContactQuery) {
  const segment = input.segmentId
    ? await getSegmentFilter(input.workspaceId, input.segmentId)
    : undefined;
  return and(
    eq(contact.workspaceId, input.workspaceId),
    segment ? contactFilterSql(input.workspaceId, segment) : undefined,
    input.filter
      ? contactFilterSql(input.workspaceId, input.filter)
      : undefined,
  );
}

export async function listContacts(
  input: ContactQuery & { cursor?: string; limit: number },
) {
  const cursor = input.cursor ? decodeCreatedCursor(input.cursor) : undefined;
  const where = await contactWhere(input);
  const rows = await db
    .select({
      ...contactSummarySelect(input.workspaceId),
      cursorAt: sql<string>`${contact.createdAt}::text`,
    })
    .from(contact)
    .where(
      and(
        where,
        cursor
          ? sql`(${contact.createdAt}, ${contact.id}) < (${cursor.at}::timestamp, ${cursor.id})`
          : undefined,
      ),
    )
    .orderBy(desc(contact.createdAt), desc(contact.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  return {
    contacts: page.map(({ cursorAt: _cursorAt, ...row }) => row),
    nextCursor:
      rows.length > input.limit && last
        ? encodeCreatedCursor({ at: last.cursorAt, id: last.id })
        : null,
  };
}

/**
 * The matching contacts as CSV (oldest first), capped at MAX_EXPORT_ROWS; a
 * capped file says so (`truncated`), never silently. Audited.
 */
export async function exportContacts(
  actor: StaffActor,
  input: Omit<ContactQuery, "workspaceId">,
) {
  const [fields, where] = await Promise.all([
    listContactFields(actor.workspaceId),
    contactWhere({ ...input, workspaceId: actor.workspaceId }),
  ]);
  const rows = await db
    .select(contactSummarySelect(actor.workspaceId))
    .from(contact)
    .where(where)
    .orderBy(asc(contact.createdAt), asc(contact.id))
    .limit(MAX_EXPORT_ROWS + 1);
  const truncated = rows.length > MAX_EXPORT_ROWS;
  const page = rows.slice(0, MAX_EXPORT_ROWS);
  await audit(actor, "contact.export", actor.workspaceId, {
    count: page.length,
    truncated,
    segmentId: input.segmentId ?? null,
  });
  return {
    body: toContactsCsv(
      fields.map((field) => field.key),
      page,
    ),
    filename: `contacts-${new Date().toISOString().slice(0, 10)}.csv`,
    truncated,
  };
}

// ---------------------------------------------------------------------------
// Contact page
// ---------------------------------------------------------------------------

async function requireContact(
  executor: AuditTx | typeof db,
  workspaceId: string,
  contactId: string,
  lock = false,
): Promise<ContactRow> {
  const query = executor
    .select()
    .from(contact)
    .where(and(eq(contact.id, contactId), eq(contact.workspaceId, workspaceId)))
    .limit(1);
  const [row] = await (lock ? query.for("update") : query);
  if (!row) throw notFound("Contact");
  return row;
}

/**
 * The contact page: details, custom field values, WhatsApp consent per
 * connected number, notes, and the latest conversations, leads and
 * appointments (each capped, with totals), all from this workspace only.
 */
export async function getContact(workspaceId: string, contactId: string) {
  const [summary] = await db
    .select(contactSummarySelect(workspaceId))
    .from(contact)
    .where(and(eq(contact.id, contactId), eq(contact.workspaceId, workspaceId)))
    .limit(1);
  if (!summary) throw notFound("Contact");

  const [
    conversations,
    conversationTotal,
    leads,
    appointments,
    notes,
    whatsapp,
    labels,
    memory,
  ] = await Promise.all([
    db
      .select({
        id: conversation.id,
        agentId: conversation.agentId,
        channel: conversation.channel,
        status: conversation.status,
        title: conversation.title,
        lastMessageAt: conversation.lastMessageAt,
        createdAt: conversation.createdAt,
      })
      .from(conversation)
      .where(
        and(
          eq(conversation.contactId, contactId),
          eq(conversation.workspaceId, workspaceId),
        ),
      )
      .orderBy(desc(conversation.lastMessageAt), desc(conversation.id))
      .limit(DETAIL_LIST_LIMIT),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(conversation)
      .where(
        and(
          eq(conversation.contactId, contactId),
          eq(conversation.workspaceId, workspaceId),
        ),
      ),
    db
      .select({
        id: lead.id,
        status: lead.status,
        name: lead.name,
        email: lead.email,
        phone: lead.phone,
        interest: lead.interest,
        source: lead.source,
        conversationId: lead.conversationId,
        createdAt: lead.createdAt,
      })
      .from(lead)
      .where(
        and(eq(lead.contactId, contactId), eq(lead.workspaceId, workspaceId)),
      )
      .orderBy(desc(lead.createdAt), desc(lead.id))
      .limit(DETAIL_LIST_LIMIT),
    db
      .select({
        id: appointmentRequest.id,
        status: appointmentRequest.status,
        service: appointmentRequest.service,
        requestedAt: appointmentRequest.requestedAt,
        requestedTimeText: appointmentRequest.requestedTimeText,
        timezone: appointmentRequest.timezone,
        conversationId: appointmentRequest.conversationId,
        createdAt: appointmentRequest.createdAt,
      })
      .from(appointmentRequest)
      .where(
        and(
          eq(appointmentRequest.contactId, contactId),
          eq(appointmentRequest.workspaceId, workspaceId),
        ),
      )
      .orderBy(desc(appointmentRequest.createdAt), desc(appointmentRequest.id))
      .limit(DETAIL_LIST_LIMIT),
    db
      .select({
        id: contactNote.id,
        body: contactNote.body,
        authorUserId: contactNote.authorUserId,
        authorName: user.name,
        createdAt: contactNote.createdAt,
      })
      .from(contactNote)
      .leftJoin(user, eq(user.id, contactNote.authorUserId))
      .where(
        and(
          eq(contactNote.contactId, contactId),
          eq(contactNote.workspaceId, workspaceId),
        ),
      )
      .orderBy(desc(contactNote.createdAt), desc(contactNote.id))
      .limit(NOTE_LIST_LIMIT),
    db
      .select({
        connectionId: whatsappOptOut.connectionId,
        displayPhoneNumber: channelConnection.displayPhoneNumber,
        optedOut: whatsappOptOut.optedOut,
        keyword: whatsappOptOut.keyword,
        eventAt: whatsappOptOut.eventAt,
      })
      .from(whatsappOptOut)
      .leftJoin(
        channelConnection,
        and(
          eq(channelConnection.id, whatsappOptOut.connectionId),
          eq(channelConnection.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          eq(whatsappOptOut.contactId, contactId),
          eq(whatsappOptOut.workspaceId, workspaceId),
        ),
      )
      .orderBy(desc(whatsappOptOut.eventAt)),
    db
      .selectDistinct({ id: label.id, name: label.name, color: label.color })
      .from(conversationLabel)
      .innerJoin(
        conversation,
        and(
          eq(conversation.id, conversationLabel.conversationId),
          eq(conversation.workspaceId, workspaceId),
        ),
      )
      .innerJoin(
        label,
        and(
          eq(label.id, conversationLabel.labelId),
          eq(label.workspaceId, workspaceId),
        ),
      )
      .where(
        and(
          eq(conversation.contactId, contactId),
          eq(conversationLabel.workspaceId, workspaceId),
        ),
      )
      .orderBy(asc(label.name)),
    listContactMemory(workspaceId, contactId),
  ]);

  return {
    ...summary,
    conversations,
    conversationTotal: conversationTotal[0]?.n ?? 0,
    leads,
    appointments,
    notes,
    whatsapp: whatsapp.map((row) => ({
      connectionId: row.connectionId,
      displayPhoneNumber: row.displayPhoneNumber,
      status: row.optedOut ? ("opted_out" as const) : ("opted_in" as const),
      keyword: row.keyword,
      eventAt: row.eventAt,
    })),
    labels,
    memory,
  };
}

export interface UpdateContactInput {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  /** Values by field key; null clears a value. */
  customFields?: Record<string, string | null>;
}

/**
 * Whether the contact's WhatsApp number or trusted email carries history on
 * that channel. WhatsApp sends go to `contact.phone` at send time and consent
 * is kept per contact; email replies thread under the sender's contact. So
 * changing that identity would hand the thread (queued replies, the service
 * window, an opt-out) to another number or address.
 */
async function hasChannelHistory(
  tx: AuditTx,
  workspaceId: string,
  contactId: string,
  channel: "whatsapp" | "email",
): Promise<boolean> {
  const [thread] = await tx
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.contactId, contactId),
        eq(conversation.channel, channel),
      ),
    )
    .limit(1);
  if (thread || channel === "email") return thread !== undefined;
  const [consent] = await tx
    .select({ id: whatsappOptOut.id })
    .from(whatsappOptOut)
    .where(
      and(
        eq(whatsappOptOut.workspaceId, workspaceId),
        eq(whatsappOptOut.contactId, contactId),
      ),
    )
    .limit(1);
  return consent !== undefined;
}

/**
 * Staff edits. A staff-entered email is trusted (it identifies the contact
 * on the email channel); a phone is the WhatsApp identity. Either one held
 * by another contact is a 409: merge the two instead. Neither may change
 * once that channel has history on it (also a 409): a customer writing from
 * a new number or address becomes a new contact.
 */
export async function updateContact(
  actor: StaffActor,
  contactId: string,
  patch: UpdateContactInput,
) {
  try {
    await db.transaction(async (tx) => {
      const row = await requireContact(tx, actor.workspaceId, contactId, true);
      const changes: Partial<typeof contact.$inferInsert> = {};
      if (patch.name !== undefined && patch.name !== row.name) {
        changes.name = patch.name;
      }
      if (patch.phone !== undefined) {
        const phone = patch.phone ? normalizeContactPhone(patch.phone) : null;
        if (patch.phone && !phone) {
          throw unprocessable(
            "contact.invalid_phone",
            "Use the international format, e.g. +966500000000",
          );
        }
        if (phone !== row.phone) {
          if (
            await hasChannelHistory(
              tx,
              actor.workspaceId,
              contactId,
              "whatsapp",
            )
          ) {
            throw conflict(
              "contact.phone_in_use",
              "This number has WhatsApp conversations",
            );
          }
          changes.phone = phone;
        }
      }
      if (patch.email !== undefined) {
        const email = patch.email ? normalizeContactEmail(patch.email) : null;
        if (patch.email && !email) {
          throw unprocessable("contact.invalid_email", "Invalid email");
        }
        if (email !== row.email || (email && !row.emailTrusted)) {
          if (
            row.emailTrusted &&
            email !== row.email &&
            (await hasChannelHistory(tx, actor.workspaceId, contactId, "email"))
          ) {
            throw conflict(
              "contact.email_in_use",
              "This address has email conversations",
            );
          }
          changes.email = email;
          changes.emailTrusted = email !== null;
        }
      }
      if (patch.customFields) {
        changes.customFields = await nextCustomFields(
          tx,
          actor.workspaceId,
          row.customFields,
          patch.customFields,
        );
      }
      if (Object.keys(changes).length === 0) return;
      await tx
        .update(contact)
        .set(changes)
        .where(
          and(
            eq(contact.id, contactId),
            eq(contact.workspaceId, actor.workspaceId),
          ),
        );
      await audit(
        actor,
        "contact.update",
        contactId,
        {
          fields: Object.keys(changes).filter((key) => key !== "emailTrusted"),
          ...(patch.customFields
            ? { customFields: Object.keys(patch.customFields) }
            : {}),
        },
        tx,
      );
    });
  } catch (error) {
    const conflictError = identityConflict(error);
    if (conflictError) throw conflictError;
    throw error;
  }
  return getContact(actor.workspaceId, contactId);
}

async function nextCustomFields(
  tx: AuditTx,
  workspaceId: string,
  current: Record<string, string>,
  patch: Record<string, string | null>,
): Promise<Record<string, string>> {
  const definitions = await tx
    .select({
      key: contactField.key,
      type: contactField.type,
      options: contactField.options,
    })
    .from(contactField)
    .where(eq(contactField.workspaceId, workspaceId));
  const byKey = new Map(definitions.map((field) => [field.key, field]));
  const next = { ...current };
  for (const [key, raw] of Object.entries(patch)) {
    const field = byKey.get(key);
    if (!field) {
      throw unprocessable("contact.field_unknown", `Unknown field: ${key}`);
    }
    if (raw === null || raw.trim() === "") {
      delete next[key];
      continue;
    }
    const parsed = parseFieldValue(field, raw);
    if (!parsed.ok) throw unprocessable(parsed.code, `Invalid value: ${key}`);
    next[key] = parsed.value;
  }
  return next;
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

export async function addContactNote(
  actor: StaffActor,
  contactId: string,
  body: string,
) {
  return db.transaction(async (tx) => {
    // KEY SHARE: the contact cannot be deleted before the note is written.
    const [row] = await tx
      .select({ id: contact.id })
      .from(contact)
      .where(
        and(
          eq(contact.id, contactId),
          eq(contact.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1)
      .for("key share");
    if (!row) throw notFound("Contact");
    const [note] = await tx
      .insert(contactNote)
      .values({
        workspaceId: actor.workspaceId,
        contactId,
        authorUserId: actor.userId,
        body,
      })
      .returning({
        id: contactNote.id,
        body: contactNote.body,
        authorUserId: contactNote.authorUserId,
        createdAt: contactNote.createdAt,
      });
    if (!note) throw new Error("Note could not be stored");
    await audit(
      actor,
      "contact.note_create",
      contactId,
      { noteId: note.id },
      tx,
    );
    return note;
  });
}

/** The note's author, or a workspace admin/owner, may delete it. */
export async function deleteContactNote(
  actor: StaffActor,
  contactId: string,
  noteId: string,
) {
  await db.transaction(async (tx) => {
    const [note] = await tx
      .select({ id: contactNote.id, authorUserId: contactNote.authorUserId })
      .from(contactNote)
      .where(
        and(
          eq(contactNote.id, noteId),
          eq(contactNote.contactId, contactId),
          eq(contactNote.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1)
      .for("update");
    if (!note) throw notFound("Note");
    if (note.authorUserId !== actor.userId) {
      const [role] = await tx
        .select({ role: member.role })
        .from(member)
        .where(
          and(
            eq(member.organizationId, actor.workspaceId),
            eq(member.userId, actor.userId),
          ),
        )
        .limit(1);
      const roles = (role?.role ?? "").split(",").map((r) => r.trim());
      if (!roles.some((r) => r === "admin" || r === "owner")) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "contact.note_not_author",
          message: "Only the author or an admin can delete this note",
        });
      }
    }
    await tx
      .delete(contactNote)
      .where(
        and(
          eq(contactNote.id, noteId),
          eq(contactNote.workspaceId, actor.workspaceId),
        ),
      );
    await audit(actor, "contact.note_delete", contactId, { noteId }, tx);
  });
}

// ---------------------------------------------------------------------------
// Duplicates and merge
// ---------------------------------------------------------------------------

const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹";
/** Fewest digits `phoneMatchKey` accepts, so the SQL below misses none. */
const MATCH_DIGITS = 6;

/** Contacts of the workspace whose leads hold one of these numbers. */
async function contactsWithTypedPhone(
  workspaceId: string,
  phones: ReadonlySet<string>,
): Promise<string[]> {
  if (phones.size === 0) return [];
  const endings = [...phones].map((phone) => phone.slice(-MATCH_DIGITS));
  // The ending only narrows the rows; the whole number decides.
  const rows = await db
    .selectDistinct({ contactId: lead.contactId, phone: lead.phone })
    .from(lead)
    .where(
      and(
        eq(lead.workspaceId, workspaceId),
        isNotNull(lead.contactId),
        inArray(
          sql`right(regexp_replace(translate(${lead.phone}, ${ARABIC_DIGITS}, '01234567890123456789'), '[^0-9]', '', 'g'), ${MATCH_DIGITS}::int)`,
          endings,
        ),
      ),
    );
  return rows.flatMap((row) => {
    const key = row.phone ? phoneMatchKey(row.phone) : null;
    return row.contactId && key && phones.has(key) ? [row.contactId] : [];
  });
}

/**
 * Other contacts of the workspace that share a phone or email with this one.
 * A phone is compared with the numbers customers typed into leads too, on
 * both sides, and a local `05...` matches its `+9665...` (issue #1131).
 * Typed details are self-reported, so this is only a suggestion: staff
 * confirm by merging.
 */
export async function findContactDuplicates(
  workspaceId: string,
  contactId: string,
) {
  const row = await requireContact(db, workspaceId, contactId);
  const leadKeys = await db
    .select({ phone: lead.phone, email: lead.email })
    .from(lead)
    .where(
      and(eq(lead.contactId, contactId), eq(lead.workspaceId, workspaceId)),
    )
    .limit(50);
  const phones = new Set<string>();
  const emails = new Set<string>();
  for (const key of [row, ...leadKeys]) {
    const phone = key.phone ? phoneMatchKey(key.phone) : null;
    const email = key.email ? normalizeContactEmail(key.email) : null;
    if (phone) phones.add(phone);
    if (email) emails.add(email);
  }
  if (phones.size === 0 && emails.size === 0) return [];
  const typedBy = await contactsWithTypedPhone(workspaceId, phones);
  return db
    .select({
      id: contact.id,
      name: contact.name,
      email: contact.email,
      phone: contact.phone,
      typedPhone: typedPhoneSql(workspaceId),
      channel: contact.channel,
      createdAt: contact.createdAt,
    })
    .from(contact)
    .where(
      and(
        eq(contact.workspaceId, workspaceId),
        ne(contact.id, contactId),
        or(
          phones.size > 0 ? inArray(contact.phone, [...phones]) : undefined,
          typedBy.length > 0 ? inArray(contact.id, typedBy) : undefined,
          emails.size > 0
            ? inArray(sql`lower(${contact.email})`, [...emails])
            : undefined,
        ),
      ),
    )
    .orderBy(asc(contact.createdAt), asc(contact.id))
    .limit(DUPLICATE_LIMIT);
}

function mergeConflict(message: string): HttpException {
  return conflict("contact.merge_conflict", message);
}

/** The time of a consent row, 1 ms later when it is an opt-in that lost. */
const consentTimeAgainst = (row: SQL, other: SQL) =>
  sql`${row}.event_at + case when ${other}.opted_out and not ${row}.opted_out then interval '1 millisecond' else interval '0' end`;

/**
 * Moves the source's opt-outs to the target (#1095). Where both have a row
 * for the same place (`samePlace`, on `s` and `t`), an opt-out wins over an
 * opt-in, whichever is newer: two records of one person may not lift a STOP.
 * It is dated after the opt-in it beats, so only a newer START lifts it, not
 * that one delivered again (a mission's opt-out loses a tie).
 */
async function moveOptOuts(
  tx: AuditTx,
  table: typeof whatsappOptOut | typeof channelOptOut | typeof voiceOptOut,
  ids: { workspaceId: string; targetId: string; sourceId: string },
  samePlace: SQL,
) {
  const [detail, origin] =
    table === voiceOptOut
      ? [sql`source`, sql`call_id`]
      : [sql`keyword`, sql`source_message_id`];
  const isSource = sql`s.contact_id = ${ids.sourceId} and s.workspace_id = ${ids.workspaceId}`;
  const isTarget = sql`t.contact_id = ${ids.targetId} and t.workspace_id = ${ids.workspaceId}`;
  const sourceWins = sql`(s.opted_out, s.event_at) > (t.opted_out, t.event_at)`;
  await tx.execute(sql`
    update ${table} as t
    set opted_out = t.opted_out or s.opted_out,
        event_at = greatest(${consentTimeAgainst(sql`t`, sql`s`)}, ${consentTimeAgainst(sql`s`, sql`t`)}),
        ${detail} = case when ${sourceWins} then s.${detail} else t.${detail} end,
        ${origin} = case when ${sourceWins} then s.${origin} else t.${origin} end,
        updated_at = now()
    from ${table} as s
    where ${isSource} and ${isTarget} and ${samePlace}`);
  await tx.execute(sql`
    update ${table} as s set contact_id = ${ids.targetId}
    where ${isSource} and not exists (
      select 1 from ${table} as t where ${isTarget} and ${samePlace})`);
}

/**
 * Merges `sourceId` into `targetId` (staff decision): conversations, leads,
 * appointments, calls, notes, campaign places and the opt-outs of every
 * channel move to the target, which keeps its own values and fills its gaps from the source;
 * then the source is deleted. Chats and leads of the source's browser that
 * no contact claims move too, by the rules of a contact erase (#1095), unless
 * a third contact shares that browser. Two different phones or two trusted
 * emails cannot be merged (one channel identity would be lost): that is a 409.
 */
export async function mergeContacts(
  actor: StaffActor,
  targetId: string,
  sourceId: string,
) {
  if (targetId === sourceId) {
    throw unprocessable("contact.merge_self", "Pick another contact");
  }
  const ws = actor.workspaceId;
  await db.transaction(async (tx) => {
    // Lock both rows in id order, so two opposite merges cannot deadlock.
    const locked = await tx
      .select()
      .from(contact)
      .where(
        and(
          eq(contact.workspaceId, ws),
          inArray(contact.id, [targetId, sourceId]),
        ),
      )
      .orderBy(asc(contact.id))
      .for("update");
    const target = locked.find((row) => row.id === targetId);
    const source = locked.find((row) => row.id === sourceId);
    if (!target || !source) throw notFound("Contact");
    if (target.phone && source.phone && target.phone !== source.phone) {
      throw mergeConflict("Both contacts have a phone number");
    }
    if (
      target.emailTrusted &&
      source.emailTrusted &&
      target.email !== source.email
    ) {
      throw mergeConflict("Both contacts have an email address");
    }
    // Two different signed-in website users (#514) are two people.
    if (
      target.externalId &&
      source.externalId &&
      target.externalId !== source.externalId
    ) {
      throw mergeConflict("Both contacts are verified website users");
    }

    const fill: Partial<typeof contact.$inferInsert> = {
      customFields: { ...source.customFields, ...target.customFields },
    };
    if (!target.name && source.name) fill.name = source.name;
    if (!target.channel && source.channel) fill.channel = source.channel;
    // The chat identity (Telegram, Messenger, Instagram or a browser) is the
    // visitor id on its channel: it moves only as that pair.
    if (
      !target.visitorId &&
      source.visitorId &&
      (!target.channel || target.channel === source.channel)
    ) {
      fill.visitorId = source.visitorId;
    }
    const movePhone = !target.phone && source.phone;
    if (movePhone) fill.phone = source.phone;
    // The verified website identity moves too, so its conversations stay bound.
    if (!target.externalId && source.externalId) {
      fill.externalId = source.externalId;
    }
    if (
      source.email &&
      (!target.email || (!target.emailTrusted && source.emailTrusted))
    ) {
      fill.email = source.email;
      fill.emailTrusted = source.emailTrusted;
    }
    // Free the source's unique keys before the target takes them.
    await tx
      .update(contact)
      .set({ phone: null, emailTrusted: false, externalId: null })
      .where(and(eq(contact.id, sourceId), eq(contact.workspaceId, ws)));
    await tx
      .update(contact)
      .set(fill)
      .where(and(eq(contact.id, targetId), eq(contact.workspaceId, ws)));

    // Before the chats are locked: a mission that sends locks its row first,
    // then the chat.
    const ids = { workspaceId: ws, targetId, sourceId };
    await moveMissionContacts(tx, ids);
    await moveCampaignRecipients(tx, ids);

    // Another contact of the same browser (two website users who share it):
    // a chat or lead nobody claims may be theirs, so it stays unclaimed.
    const [sharesBrowser] = source.visitorId
      ? await tx
          .select({ id: contact.id })
          .from(contact)
          .where(
            and(
              eq(contact.workspaceId, ws),
              eq(contact.visitorId, source.visitorId),
              source.channel ? eq(contact.channel, source.channel) : undefined,
              notInArray(contact.id, [targetId, sourceId]),
            ),
          )
          .limit(1)
      : [];
    const subject = sharesBrowser ? { ...source, visitorId: null } : source;

    // Locked in id order after the contacts, as an erase locks them. A chat
    // or lead that another contact claims stays that contact's.
    const conversations = await tx
      .select({ id: conversation.id })
      .from(conversation)
      .where(
        and(
          contactConversations(ws, subject),
          or(
            isNull(conversation.contactId),
            eq(conversation.contactId, sourceId),
          ),
        ),
      )
      .orderBy(asc(conversation.id))
      .for("update");
    const conversationIds = conversations.map((row) => row.id);

    // WhatsApp threads are keyed `wa:<connection>:<contact>`: rekey them so
    // the next inbound message continues the same thread.
    await tx
      .update(conversation)
      .set({
        visitorId: sql`'wa:' || split_part(${conversation.visitorId}, ':', 2) || ':' || ${targetId}`,
      })
      .where(
        and(
          eq(conversation.workspaceId, ws),
          eq(conversation.contactId, sourceId),
          eq(conversation.channel, "whatsapp"),
          sql`${conversation.visitorId} = 'wa:' || split_part(${conversation.visitorId}, ':', 2) || ':' || ${sourceId}`,
        ),
      );
    await tx
      .update(conversation)
      .set({ contactId: targetId })
      .where(
        and(
          eq(conversation.workspaceId, ws),
          inArray(conversation.id, conversationIds),
        ),
      );
    const movedLeads = await tx
      .update(lead)
      .set({ contactId: targetId })
      .where(
        and(
          contactLeads(ws, subject, conversationIds),
          or(isNull(lead.contactId), eq(lead.contactId, sourceId)),
        ),
      )
      .returning({ id: lead.id });
    const movedAppointments = await tx
      .update(appointmentRequest)
      .set({ contactId: targetId })
      .where(
        and(
          eq(appointmentRequest.workspaceId, ws),
          eq(appointmentRequest.contactId, sourceId),
        ),
      )
      .returning({ id: appointmentRequest.id });
    const movedNotes = await tx
      .update(contactNote)
      .set({ contactId: targetId })
      .where(
        and(
          eq(contactNote.workspaceId, ws),
          eq(contactNote.contactId, sourceId),
        ),
      )
      .returning({ id: contactNote.id });
    await tx
      .update(contactMemory)
      .set({ contactId: targetId })
      .where(
        and(
          eq(contactMemory.workspaceId, ws),
          eq(contactMemory.contactId, sourceId),
        ),
      );
    // What outlived a deleted conversation (#1027); calls, as a request to
    // stop calls is recorded on the call's contact; and the event templates
    // sent, so a repeated event sends nothing.
    for (const table of [
      notification,
      toolInvocation,
      outboxEvent,
      unresolvedInquiry,
      voiceCall,
      whatsappEventSend,
    ] as const) {
      await tx
        .update(table)
        .set({ contactId: targetId })
        .where(and(eq(table.workspaceId, ws), eq(table.contactId, sourceId)));
    }
    // Consent. The opt-out writers lock the contact first
    // (`lockConsentContact`), so none of these rows changes meanwhile.
    await moveOptOuts(
      tx,
      whatsappOptOut,
      ids,
      sql`t.connection_id = s.connection_id`,
    );
    await moveOptOuts(
      tx,
      channelOptOut,
      ids,
      sql`t.channel = s.channel and coalesce(t.telegram_channel_id, t.meta_channel_id) = coalesce(s.telegram_channel_id, s.meta_channel_id)`,
    );
    await moveOptOuts(tx, voiceOptOut, ids, sql`true`);
    await tx
      .delete(contact)
      .where(and(eq(contact.id, sourceId), eq(contact.workspaceId, ws)));
    await audit(
      actor,
      "contact.merge",
      targetId,
      {
        sourceContactId: sourceId,
        conversations: conversationIds.length,
        leads: movedLeads.length,
        appointments: movedAppointments.length,
        notes: movedNotes.length,
        movedPhone: Boolean(movePhone),
      },
      tx,
    );
  });
  return getContact(ws, targetId);
}

// ---------------------------------------------------------------------------
// CSV import
// ---------------------------------------------------------------------------

type Existing = Pick<
  ContactRow,
  "id" | "name" | "phone" | "email" | "emailTrusted" | "customFields"
>;

function sameFields(a: Record<string, string>, b: Record<string, string>) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => a[key] === b[key]);
}

/**
 * What an import row changes on an existing contact (gaps for identity). A
 * file's email replaces a visitor's self-reported one, but the same address
 * read back from the contact itself is not promoted to trusted: a file never
 * vouches for an address the visitor typed.
 */
function importChanges(
  row: ImportRow,
  existing: Existing,
): Partial<typeof contact.$inferInsert> | null {
  const changes: Partial<typeof contact.$inferInsert> = {};
  if (row.name && row.name !== existing.name) changes.name = row.name;
  if (row.phone && !existing.phone) changes.phone = row.phone;
  if (
    row.email &&
    (!existing.email ||
      (!existing.emailTrusted && existing.email !== row.email))
  ) {
    changes.email = row.email;
    changes.emailTrusted = true;
  }
  const customFields = { ...existing.customFields, ...row.customFields };
  if (!sameFields(customFields, existing.customFields)) {
    changes.customFields = customFields;
  }
  return Object.keys(changes).length > 0 ? changes : null;
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export interface ContactImportResult {
  dryRun: boolean;
  created: number;
  updated: number;
  unchanged: number;
  errorCount: number;
  errors: ImportRowError[];
  ignoredColumns: string[];
}

/**
 * Imports a CSV of contacts (admin). Each row matches an existing contact
 * by its exported id, phone or trusted email and updates it (name and
 * custom fields; phone and email only fill gaps), or creates one. A row
 * whose id, phone and email name different contacts is refused. `dryRun`
 * validates and counts without writing. One transaction, serialised per
 * workspace.
 */
export async function importContacts(
  actor: StaffActor,
  input: { csv: string; dryRun: boolean },
): Promise<ContactImportResult> {
  const ws = actor.workspaceId;
  let plan;
  try {
    plan = planContactImport(parseCsv(input.csv), await listContactFields(ws));
  } catch (error) {
    if (error instanceof ContactImportError) {
      throw unprocessable(error.code, "The file cannot be imported");
    }
    throw error;
  }
  const errors = [...plan.errors];

  const counts = await db
    .transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`contact-import:${ws}`}))`,
      );
      const select = {
        id: contact.id,
        name: contact.name,
        phone: contact.phone,
        email: contact.email,
        emailTrusted: contact.emailTrusted,
        customFields: contact.customFields,
      };
      const byId = new Map<string, Existing>();
      const byPhone = new Map<string, Existing>();
      const byEmail = new Map<string, Existing>();
      const ids = plan.rows.flatMap((row) => (row.id ? [row.id] : []));
      const phones = plan.rows.flatMap((row) => (row.phone ? [row.phone] : []));
      const emails = plan.rows.flatMap((row) => (row.email ? [row.email] : []));
      for (const batch of chunks(ids, IMPORT_BATCH)) {
        const found = await tx
          .select(select)
          .from(contact)
          .where(and(eq(contact.workspaceId, ws), inArray(contact.id, batch)));
        for (const row of found) byId.set(row.id, row);
      }
      for (const batch of chunks(phones, IMPORT_BATCH)) {
        const found = await tx
          .select(select)
          .from(contact)
          .where(
            and(eq(contact.workspaceId, ws), inArray(contact.phone, batch)),
          );
        for (const row of found) if (row.phone) byPhone.set(row.phone, row);
      }
      for (const batch of chunks(emails, IMPORT_BATCH)) {
        const found = await tx
          .select(select)
          .from(contact)
          .where(
            and(
              eq(contact.workspaceId, ws),
              eq(contact.emailTrusted, true),
              inArray(contact.email, batch),
            ),
          );
        for (const row of found) if (row.email) byEmail.set(row.email, row);
      }

      let updated = 0;
      let unchanged = 0;
      const inserts: ImportRow[] = [];
      for (const row of plan.rows) {
        const matches = [
          row.id ? byId.get(row.id) : undefined,
          row.phone ? byPhone.get(row.phone) : undefined,
          row.email ? byEmail.get(row.email) : undefined,
        ].filter((match): match is Existing => match !== undefined);
        const existing = matches[0];
        if (matches.some((match) => match.id !== existing?.id)) {
          errors.push({ row: row.row, code: "contact.import_conflict" });
          continue;
        }
        if (!existing) {
          // An id that names no contact here is no identity on its own.
          if (row.phone || row.email) inserts.push(row);
          else {
            errors.push({
              row: row.row,
              code: "contact.import_missing_identity",
            });
          }
          continue;
        }
        const changes = importChanges(row, existing);
        if (!changes) {
          unchanged += 1;
          continue;
        }
        updated += 1;
        if (input.dryRun) continue;
        await tx
          .update(contact)
          .set(changes)
          .where(and(eq(contact.id, existing.id), eq(contact.workspaceId, ws)));
      }

      let created = 0;
      if (input.dryRun) {
        created = inserts.length;
      } else {
        for (const batch of chunks(inserts, IMPORT_BATCH)) {
          // A channel may create the same person meanwhile: the unique
          // indexes skip that row, reported as a conflict.
          const done = await tx
            .insert(contact)
            .values(
              batch.map((row) => ({
                workspaceId: ws,
                name: row.name,
                phone: row.phone,
                email: row.email,
                emailTrusted: row.email !== null,
                customFields: row.customFields,
              })),
            )
            .onConflictDoNothing()
            .returning({ phone: contact.phone, email: contact.email });
          created += done.length;
          const keys = new Set(done.map((r) => `${r.phone}|${r.email}`));
          for (const row of batch) {
            if (!keys.has(`${row.phone}|${row.email}`)) {
              errors.push({ row: row.row, code: "contact.import_conflict" });
            }
          }
        }
        await audit(
          actor,
          "contact.import",
          ws,
          { created, updated, unchanged, errorCount: errors.length },
          tx,
        );
      }
      return { created, updated, unchanged };
    })
    .catch((error: unknown) => {
      // A channel took a phone or email this import was writing.
      if (uniqueViolation(error) !== null) {
        throw conflict(
          "contact.import_changed",
          "Contacts changed during the import; try again",
        );
      }
      throw error;
    });

  errors.sort((x, y) => x.row - y.row);
  return {
    dryRun: input.dryRun,
    ...counts,
    errorCount: errors.length,
    errors: errors.slice(0, MAX_REPORTED_ERRORS),
    ignoredColumns: plan.ignoredColumns,
  };
}
