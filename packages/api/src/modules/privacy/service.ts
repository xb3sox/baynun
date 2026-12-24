import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from "@workspace/db";
import {
  appointmentRequest,
  auditEvent,
  contact,
  contactSegment,
  conversation,
  dataSource,
  lead,
  messageAttachment,
  notification,
  organization,
  outboxEvent,
  quotaNotice,
  sallaStoreEvent,
  toolInvocation,
  unresolvedInquiry,
  voiceCall,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { getAvatarPath } from "../../lib/avatar";
import {
  acquireWorkspaceEraseGate,
  extractRequestAuditMeta,
  recordAuditEvent,
} from "../audit/service";
import { sallaEventsOfContact } from "../integrations/salla/events";
import { redactContactCarts } from "../whatsapp/abandoned-carts";
import {
  contactIdentifiers,
  couldMention,
  mentions,
  mentionsName,
} from "./contact-identifiers";
import { outboxConversationId, VISITOR_CHANNELS } from "./contact-links";
import {
  conversationStoragePrefix,
  pathsWithin,
  purgeStoredObjects,
  sweepStoredObjects,
  workspaceStoragePrefixes,
} from "./storage";

import type { AuditTx } from "../audit/service";
import type { ContactIdentifier } from "./contact-identifiers";
import type { WorkspaceEraseRequest } from "@workspace/auth/server";
import type { SQL } from "@workspace/db";

/** The staff user behind an erase, for its audit event. */
export interface PrivacyActor {
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface ContactEraseCounts {
  conversations: number;
  leads: number;
  appointments: number;
  notifications: number;
  toolInvocations: number;
  outboxEvents: number;
  unresolvedInquiries: number;
  segments: number;
  storeEvents: number;
  carts: number;
  storedObjects: number;
}

export interface EraseContactResult {
  contactId: string;
  /** True when an earlier request already erased this contact. */
  alreadyErased: boolean;
  erased: ContactEraseCounts | null;
}

export interface EraseWorkspaceResult {
  alreadyErased: boolean;
  storedObjects: number;
}

/** What finds a contact's conversations. */
interface ContactSubject {
  id: string;
  visitorId: string | null;
  channel: (typeof conversation.$inferSelect)["channel"] | null;
}

/**
 * Erases one contact of a workspace (issue #76): its conversations (see
 * `contactConversations`, child tickets included; their messages,
 * attachments, feedback, labels and mappings cascade), every lead and appointment linked to the contact or
 * captured in one of its conversations, the notifications about them, tool
 * calls and outbound webhook events of those conversations, unanswered
 * questions whose stored sample is the contact's own words, saved segments
 * that name the contact (see `segmentNames`), Salla orders and abandoned
 * carts with the contact's phone or email, and the contact itself (its
 * WhatsApp opt-out and notes cascade). Every query is scoped to
 * `workspaceId`.
 *
 * A conversation deleted earlier (retention) left its contact's id on those
 * rows (`keepContactLinks`). Rows with no link at all go when they hold the
 * phone or email of the contact or of its leads (`ownIdentifiers`); a row
 * linked to another contact or a live conversation never does (#1027).
 * docs/data-map.md lists what is covered and what is kept.
 *
 * Order: stored files first, outside any transaction, so a storage failure
 * (502) leaves every row for a retry. Then the rows and a PII-free audit
 * event commit together. Then a sweep catches files uploaded meanwhile.
 * A repeated request answers `alreadyErased` from the audit log.
 */
export async function eraseContact(input: {
  workspaceId: string;
  contactId: string;
  actor: PrivacyActor;
}): Promise<EraseContactResult> {
  const { workspaceId, contactId, actor } = input;
  const subjectColumns = {
    id: contact.id,
    visitorId: contact.visitorId,
    channel: contact.channel,
    name: contact.name,
    phone: contact.phone,
    email: contact.email,
    emailTrusted: contact.emailTrusted,
  };
  const [found] = await db
    .select(subjectColumns)
    .from(contact)
    .where(and(eq(contact.workspaceId, workspaceId), eq(contact.id, contactId)))
    .limit(1);
  if (!found) return alreadyErasedContact(workspaceId, contactId);

  const conversationIds = (
    await db
      .select({ id: conversation.id })
      .from(conversation)
      .where(contactConversations(workspaceId, found))
  ).map((row) => row.id);
  const prefixes = conversationIds.map((id) =>
    conversationStoragePrefix(workspaceId, id),
  );
  const attachments = await db
    .select({ path: messageAttachment.storagePath })
    .from(messageAttachment)
    .where(
      and(
        eq(messageAttachment.workspaceId, workspaceId),
        inArray(messageAttachment.conversationId, conversationIds),
      ),
    );
  const storedObjects = await purgeStoredObjects({
    prefixes,
    paths: pathsWithin(
      attachments.map((row) => row.path),
      prefixes,
    ),
  });

  const outcome = await db.transaction(async (tx) => {
    // Carts before the contact: the reminder worker locks a cart, then the
    // contact it writes to.
    const carts = await redactContactCarts(
      tx,
      workspaceId,
      await ownIdentifiers(
        tx,
        workspaceId,
        found,
        await tx
          .select(leadColumns)
          .from(lead)
          .where(contactLeads(workspaceId, found, conversationIds)),
      ),
    );

    // Then the contact and its rows: a concurrent capture for this contact
    // waits, then fails its foreign key, instead of landing after the erase.
    const [locked] = await tx
      .select(subjectColumns)
      .from(contact)
      .where(
        and(eq(contact.workspaceId, workspaceId), eq(contact.id, contactId)),
      )
      .for("update");
    if (!locked) return null;

    // A capture linking one of these chats meanwhile holds its row lock;
    // after the wait the row is re-checked, so a chat it linked to a new
    // contact is left to that contact.
    const conversations = await tx
      .select({ id: conversation.id })
      .from(conversation)
      .where(contactConversations(workspaceId, locked))
      .for("update");
    const lockedConversationIds = conversations.map((row) => row.id);

    const leads = await tx
      .select(leadColumns)
      .from(lead)
      .where(contactLeads(workspaceId, locked, lockedConversationIds))
      .for("update");
    const identifiers = await ownIdentifiers(tx, workspaceId, locked, leads);
    const leadIds = [
      ...leads.map((row) => row.id),
      ...(await unlinkedLeads(tx, workspaceId, identifiers)),
    ];

    const appointments = await tx
      .select({ id: appointmentRequest.id })
      .from(appointmentRequest)
      .where(
        and(
          eq(appointmentRequest.workspaceId, workspaceId),
          or(
            eq(appointmentRequest.contactId, contactId),
            inArray(appointmentRequest.conversationId, lockedConversationIds),
          ),
        ),
      )
      .for("update");
    const appointmentIds = appointments.map((row) => row.id);

    const notifications = await tx
      .delete(notification)
      .where(
        and(
          eq(notification.workspaceId, workspaceId),
          or(
            eq(notification.contactId, contactId),
            inArray(notification.resourceRef, [
              ...lockedConversationIds,
              ...leadIds,
              ...appointmentIds,
            ]),
            inArray(
              notification.id,
              await unlinkedNotifications(tx, workspaceId, identifiers),
            ),
          ),
        ),
      )
      .returning({ id: notification.id });
    const toolInvocations = await tx
      .delete(toolInvocation)
      .where(
        and(
          eq(toolInvocation.workspaceId, workspaceId),
          or(
            eq(toolInvocation.contactId, contactId),
            inArray(toolInvocation.conversationId, lockedConversationIds),
            inArray(
              toolInvocation.id,
              await unlinkedToolCalls(tx, workspaceId, identifiers),
            ),
          ),
        ),
      )
      .returning({ id: toolInvocation.id });
    // Webhook bodies are fixed JSON written by `enqueueWebhookEvent`.
    const outboxEvents = await tx
      .delete(outboxEvent)
      .where(
        and(
          eq(outboxEvent.workspaceId, workspaceId),
          or(
            eq(outboxEvent.contactId, contactId),
            inArray(outboxConversationId, lockedConversationIds),
            inArray(outboxLeadId, leadIds),
            inArray(
              outboxEvent.id,
              await unlinkedWebhookEvents(tx, workspaceId, identifiers),
            ),
          ),
        ),
      )
      .returning({ id: outboxEvent.id });
    // The stored sample is the latest asker's verbatim text: when that was
    // this contact, the whole row goes (other askers' count with it).
    const unresolvedInquiries = await tx
      .delete(unresolvedInquiry)
      .where(
        and(
          eq(unresolvedInquiry.workspaceId, workspaceId),
          or(
            eq(unresolvedInquiry.contactId, contactId),
            inArray(
              unresolvedInquiry.lastConversationId,
              lockedConversationIds,
            ),
            and(
              // Asked again by someone else meanwhile: theirs now.
              isNull(unresolvedInquiry.lastConversationId),
              inArray(
                unresolvedInquiry.id,
                await unlinkedInquiries(tx, workspaceId, identifiers),
              ),
            ),
          ),
        ),
      )
      .returning({ id: unresolvedInquiry.id });
    const segments = await tx
      .delete(contactSegment)
      .where(
        and(
          eq(contactSegment.workspaceId, workspaceId),
          inArray(
            contactSegment.id,
            await segmentsNaming(tx, workspaceId, locked.name, identifiers),
          ),
        ),
      )
      .returning({ id: contactSegment.id });
    const storeEventsMatch = or(
      ...identifiers.flatMap(({ kind, value }) => {
        const match = sallaEventsOfContact({
          phone: kind === "phone" ? value : null,
          email: kind === "email" ? value : null,
        });
        return match ? [match] : [];
      }),
    );
    const storeEvents = storeEventsMatch
      ? await tx
          .delete(sallaStoreEvent)
          .where(
            and(eq(sallaStoreEvent.workspaceId, workspaceId), storeEventsMatch),
          )
          .returning({ id: sallaStoreEvent.id })
      : [];

    await tx
      .delete(lead)
      .where(and(eq(lead.workspaceId, workspaceId), inArray(lead.id, leadIds)));
    await tx
      .delete(appointmentRequest)
      .where(
        and(
          eq(appointmentRequest.workspaceId, workspaceId),
          inArray(appointmentRequest.id, appointmentIds),
        ),
      );
    await tx
      .delete(conversation)
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          inArray(conversation.id, lockedConversationIds),
        ),
      );
    // Phone calls (issue #526) keep their minutes for billing; the
    // contact's number (the caller's, or the callee's of an outbound call,
    // #530) and the link to the contact and its conversations go.
    await tx
      .update(voiceCall)
      .set({
        fromNumber: sql`case when ${voiceCall.direction} = 'outbound' then ${voiceCall.fromNumber} else 'erased' end`,
        toNumber: sql`case when ${voiceCall.direction} = 'outbound' then 'erased' else ${voiceCall.toNumber} end`,
        contactId: null,
        conversationId: null,
      })
      .where(
        and(
          eq(voiceCall.workspaceId, workspaceId),
          or(
            eq(voiceCall.contactId, contactId),
            inArray(voiceCall.conversationId, lockedConversationIds),
            inArray(
              voiceCall.id,
              await unlinkedCalls(tx, workspaceId, identifiers),
            ),
          ),
        ),
      );
    await tx
      .delete(contact)
      .where(
        and(eq(contact.workspaceId, workspaceId), eq(contact.id, contactId)),
      );

    const counts: ContactEraseCounts = {
      conversations: lockedConversationIds.length,
      leads: leadIds.length,
      appointments: appointmentIds.length,
      notifications: notifications.length,
      toolInvocations: toolInvocations.length,
      outboxEvents: outboxEvents.length,
      unresolvedInquiries: unresolvedInquiries.length,
      segments: segments.length,
      storeEvents: storeEvents.length,
      carts,
      storedObjects,
    };
    // Ids and counts only: never the contact's name, phone or email.
    await recordAuditEvent(
      {
        workspaceId,
        actorType: "user",
        actorId: actor.userId,
        action: "contact.erased",
        resourceType: "contact",
        resourceId: contactId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
        diff: { ...counts },
      },
      tx,
    );
    return { counts, conversationIds: lockedConversationIds };
  });

  if (!outcome) return alreadyErasedContact(workspaceId, contactId);

  await sweepStoredObjects(
    outcome.conversationIds.map((id) =>
      conversationStoragePrefix(workspaceId, id),
    ),
    { workspaceId, contactId },
  );
  return { contactId, alreadyErased: false, erased: outcome.counts };
}

/**
 * Erases a whole workspace (issue #76): every stored object under its
 * prefixes (plus row paths that lie under them and its logo), then, in one
 * transaction, a `workspace.erased` audit event and the organization row,
 * whose foreign keys cascade to every workspace-scoped table, plus
 * `quota_notice` (no foreign key). The audit event has no foreign key, so it
 * survives; audit, billing and tax records are kept. A storage failure keeps
 * every row. Erasing a workspace that is already gone does nothing.
 */
export async function eraseWorkspace(input: {
  workspaceId: string;
  actor: PrivacyActor;
  via: "owner" | "platform_admin";
}): Promise<EraseWorkspaceResult> {
  const { workspaceId, actor, via } = input;
  const [workspace] = await db
    .select({ logo: organization.logo })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  if (!workspace) return { alreadyErased: true, storedObjects: 0 };

  const prefixes = workspaceStoragePrefixes(workspaceId);
  const [sources, attachments] = await Promise.all([
    db
      .select({ path: dataSource.storagePath })
      .from(dataSource)
      .where(
        and(
          eq(dataSource.workspaceId, workspaceId),
          isNotNull(dataSource.storagePath),
        ),
      ),
    db
      .select({ path: messageAttachment.storagePath })
      .from(messageAttachment)
      .where(eq(messageAttachment.workspaceId, workspaceId)),
  ]);
  const logoPath = getAvatarPath({
    avatar: workspace.logo,
    ownerId: workspaceId,
  });
  const storedObjects = await purgeStoredObjects({
    prefixes,
    paths: [
      ...pathsWithin(
        [...sources, ...attachments].map((row) => row.path),
        prefixes,
      ),
      ...(logoPath ? [logoPath] : []),
    ],
  });

  const erased = await db.transaction(async (tx) => {
    // The audit lock order (#742): the erase gate first, holding nothing.
    // It waits for an erase of this workspace already running, then out
    // the transactions that took its audit chain, and makes later ones
    // fail, so a write holding a row the delete below needs fails at its
    // audit event instead of waiting on this erase.
    await acquireWorkspaceEraseGate(tx, workspaceId);
    try {
      // Then the workspace's audit chain and row (key share), the order
      // every audit writer uses.
      await recordAuditEvent(
        {
          workspaceId,
          actorType: "user",
          actorId: actor.userId,
          action: "workspace.erased",
          resourceType: "organization",
          resourceId: workspaceId,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
          diff: { via, storedObjects },
        },
        tx,
        { holdsEraseGate: true },
      );
    } catch (error) {
      // Deleted by a concurrent request after the read above.
      if (
        error instanceof HttpException &&
        error.status === HttpStatusCode.NOT_FOUND
      ) {
        return false;
      }
      throw error;
    }
    await tx
      .delete(quotaNotice)
      .where(eq(quotaNotice.workspaceId, workspaceId));
    await tx.delete(organization).where(eq(organization.id, workspaceId));
    return true;
  });
  if (!erased) return { alreadyErased: true, storedObjects };

  await sweepStoredObjects(prefixes, { workspaceId });
  return { alreadyErased: false, storedObjects };
}

/** Registered with Better Auth: an owner's `/organization/delete`. */
export const eraseWorkspaceForOwner = async ({
  workspaceId,
  actorUserId,
  headers,
}: WorkspaceEraseRequest): Promise<void> => {
  await eraseWorkspace({
    workspaceId,
    actor: {
      userId: actorUserId,
      ...(headers ? extractRequestAuditMeta(headers) : {}),
    },
    via: "owner",
  });
};

/**
 * The contact's conversations: those linked to it and, for a contact
 * captured on the widget or hosted page, that visitor's chats there that no
 * contact claims (a chat before they left their details, or a later one).
 * A chat linked to another contact is that contact's. Child tickets of any
 * of these (issue #518) go with them, even when their parent had no contact.
 */
function contactConversations(
  workspaceId: string,
  subject: ContactSubject,
): SQL | undefined {
  const channel = VISITOR_CHANNELS.find((value) => value === subject.channel);
  const sameVisitor =
    subject.visitorId && channel
      ? and(
          isNull(conversation.contactId),
          eq(conversation.visitorId, subject.visitorId),
          eq(conversation.channel, channel),
        )
      : undefined;
  const parentSameVisitor =
    subject.visitorId && channel
      ? sql` or (p.contact_id is null and p.visitor_id = ${subject.visitorId} and p.channel = ${channel})`
      : sql``;
  const childTicket = sql`${conversation.parentConversationId} in (select p.id from ${conversation} p where p.workspace_id = ${workspaceId} and (p.contact_id = ${subject.id}${parentSameVisitor}))`;
  return and(
    eq(conversation.workspaceId, workspaceId),
    or(eq(conversation.contactId, subject.id), sameVisitor, childTicket),
  );
}

const leadColumns = { id: lead.id, phone: lead.phone, email: lead.email };

/**
 * The contact's leads: linked to it, captured in one of its conversations,
 * or left by the same browser on the same channel when their chat is gone
 * and no contact claims them (the widget's form stores no contact).
 */
function contactLeads(
  workspaceId: string,
  subject: ContactSubject,
  conversationIds: string[],
): SQL | undefined {
  const channel = VISITOR_CHANNELS.find((value) => value === subject.channel);
  const sameVisitor =
    subject.visitorId && channel
      ? and(
          isNull(lead.contactId),
          isNull(lead.conversationId),
          eq(lead.visitorId, subject.visitorId),
          eq(lead.source, channel),
        )
      : undefined;
  return and(
    eq(lead.workspaceId, workspaceId),
    or(
      eq(lead.contactId, subject.id),
      inArray(lead.conversationId, conversationIds),
      sameVisitor,
    ),
  );
}

/**
 * The phones and emails only this person has in the workspace. The contact's
 * phone and trusted email are proven (unique per workspace). What a visitor
 * typed themselves (a lead's details, an untrusted email) counts only while
 * no other contact, nor another person's lead, has it: typing somebody
 * else's number must never erase that person's rows.
 */
async function ownIdentifiers(
  tx: AuditTx,
  workspaceId: string,
  subject: {
    id: string;
    phone: string | null;
    email: string | null;
    emailTrusted: boolean;
  },
  leads: readonly { id: string; phone: string | null; email: string | null }[],
): Promise<ContactIdentifier[]> {
  const proven = contactIdentifiers({
    phones: [subject.phone],
    emails: subject.emailTrusted ? [subject.email] : [],
  });
  const known = new Set(proven.map(({ pattern }) => pattern.source));
  const typed = contactIdentifiers({
    phones: leads.map((row) => row.phone),
    emails: [subject.email, ...leads.map((row) => row.email)],
  }).filter(({ pattern }) => !known.has(pattern.source));
  if (typed.length === 0) return proven;

  const contactText = sql`concat_ws(' ', ${contact.phone}, ${contact.email})`;
  const leadText = sql`concat_ws(' ', ${lead.phone}, ${lead.email})`;
  const others = [
    ...(await tx
      .select({ phone: contact.phone, email: contact.email })
      .from(contact)
      .where(
        and(
          eq(contact.workspaceId, workspaceId),
          ne(contact.id, subject.id),
          couldMention(contactText, typed),
        ),
      )),
    ...(await tx
      .select({ phone: lead.phone, email: lead.email })
      .from(lead)
      .where(
        and(
          eq(lead.workspaceId, workspaceId),
          notInArray(
            lead.id,
            leads.map((row) => row.id),
          ),
          or(isNotNull(lead.contactId), isNotNull(lead.conversationId)),
          couldMention(leadText, typed),
        ),
      )),
  ];
  return [
    ...proven,
    ...typed.filter(
      (identifier) =>
        !others.some(
          (row) =>
            mentions(row.phone, [identifier]) ||
            mentions(row.email, [identifier]),
        ),
    ),
  ];
}

/** The ids of the rows whose text holds one of the identifiers. */
function mentioning(
  rows: readonly { id: string; text: string | null }[],
  identifiers: readonly ContactIdentifier[],
): string[] {
  return rows
    .filter((row) => mentions(row.text, identifiers))
    .map((row) => row.id);
}

/** Leads with neither a contact nor a conversation left, by their details. */
async function unlinkedLeads(
  tx: AuditTx,
  workspaceId: string,
  identifiers: readonly ContactIdentifier[],
): Promise<string[]> {
  const text = sql<string>`concat_ws(' ', ${lead.phone}, ${lead.email})`;
  const rows = await tx
    .select({ id: lead.id, text })
    .from(lead)
    .where(
      and(
        eq(lead.workspaceId, workspaceId),
        isNull(lead.contactId),
        isNull(lead.conversationId),
        couldMention(text, identifiers),
      ),
    )
    .for("update");
  return mentioning(rows, identifiers);
}

/** Notifications about something already gone. */
async function unlinkedNotifications(
  tx: AuditTx,
  workspaceId: string,
  identifiers: readonly ContactIdentifier[],
): Promise<string[]> {
  const text = sql<string>`concat_ws(' ', ${notification.title}, ${notification.body})`;
  const rows = await tx
    .select({ id: notification.id, text })
    .from(notification)
    .where(
      and(
        eq(notification.workspaceId, workspaceId),
        isNull(notification.contactId),
        ...[conversation, lead, appointmentRequest].map((about) =>
          notExists(
            tx
              .select({ one: sql`1` })
              .from(about)
              .where(
                and(
                  eq(about.id, notification.resourceRef),
                  eq(about.workspaceId, workspaceId),
                ),
              ),
          ),
        ),
        couldMention(text, identifiers),
      ),
    );
  return mentioning(rows, identifiers);
}

/** Tool calls of no conversation: it was deleted, or staff ran the tool. */
async function unlinkedToolCalls(
  tx: AuditTx,
  workspaceId: string,
  identifiers: readonly ContactIdentifier[],
): Promise<string[]> {
  const text = sql<string>`concat_ws(' ', ${toolInvocation.inputArgs}::text, ${toolInvocation.outputResult}::text, ${toolInvocation.errorMessage}, ${toolInvocation.decisionReason})`;
  const rows = await tx
    .select({ id: toolInvocation.id, text })
    .from(toolInvocation)
    .where(
      and(
        eq(toolInvocation.workspaceId, workspaceId),
        isNull(toolInvocation.contactId),
        isNull(toolInvocation.conversationId),
        couldMention(text, identifiers),
      ),
    );
  return mentioning(rows, identifiers);
}

const outboxLeadId = sql`(${outboxEvent.body}::jsonb #>> '{data,leadId}')`;

/** Webhook bodies whose conversation and lead are both gone. */
async function unlinkedWebhookEvents(
  tx: AuditTx,
  workspaceId: string,
  identifiers: readonly ContactIdentifier[],
): Promise<string[]> {
  const rows = await tx
    .select({ id: outboxEvent.id, text: outboxEvent.body })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.workspaceId, workspaceId),
        isNull(outboxEvent.contactId),
        notExists(
          tx
            .select({ one: sql`1` })
            .from(conversation)
            .where(
              and(
                eq(conversation.id, outboxConversationId),
                eq(conversation.workspaceId, workspaceId),
              ),
            ),
        ),
        notExists(
          tx
            .select({ one: sql`1` })
            .from(lead)
            .where(
              and(eq(lead.id, outboxLeadId), eq(lead.workspaceId, workspaceId)),
            ),
        ),
        couldMention(sql`${outboxEvent.body}`, identifiers),
      ),
    );
  return mentioning(rows, identifiers);
}

/** Unanswered questions whose latest asker's conversation is gone. */
async function unlinkedInquiries(
  tx: AuditTx,
  workspaceId: string,
  identifiers: readonly ContactIdentifier[],
): Promise<string[]> {
  const text = sql<string>`concat_ws(' ', ${unresolvedInquiry.normalizedQuestion}, ${unresolvedInquiry.sampleQuestion})`;
  const rows = await tx
    .select({ id: unresolvedInquiry.id, text })
    .from(unresolvedInquiry)
    .where(
      and(
        eq(unresolvedInquiry.workspaceId, workspaceId),
        isNull(unresolvedInquiry.contactId),
        isNull(unresolvedInquiry.lastConversationId),
        couldMention(text, identifiers),
      ),
    );
  return mentioning(rows, identifiers);
}

/** Calls of no contact or conversation, by the customer's number. */
async function unlinkedCalls(
  tx: AuditTx,
  workspaceId: string,
  identifiers: readonly ContactIdentifier[],
): Promise<string[]> {
  const text = sql<string>`case when ${voiceCall.direction} = 'outbound' then ${voiceCall.toNumber} else ${voiceCall.fromNumber} end`;
  const rows = await tx
    .select({ id: voiceCall.id, text })
    .from(voiceCall)
    .where(
      and(
        eq(voiceCall.workspaceId, workspaceId),
        isNull(voiceCall.contactId),
        isNull(voiceCall.conversationId),
        couldMention(text, identifiers),
      ),
    );
  return mentioning(rows, identifiers);
}

/**
 * The saved segments (issue #480) that name a person: their name, phone or
 * email is in the segment's name, its search term or a condition's value.
 * Staff typed it, so it is that person's data. A name under three characters
 * (a profile name like ".") names nobody.
 */
async function segmentsNaming(
  tx: AuditTx,
  workspaceId: string,
  name: string | null,
  identifiers: readonly ContactIdentifier[],
): Promise<string[]> {
  const person = name?.trim() ?? "";
  const rows = await tx
    .select({
      id: contactSegment.id,
      name: contactSegment.name,
      filter: contactSegment.filter,
    })
    .from(contactSegment)
    .where(eq(contactSegment.workspaceId, workspaceId));
  return rows
    .filter(({ name: segmentName, filter }) =>
      [
        segmentName,
        filter.q,
        ...(filter.fields ?? []).map((condition) => condition.value),
      ].some(
        (term) =>
          term !== undefined &&
          (mentions(term, identifiers) ||
            (person.length >= 3 && mentionsName(term, person))),
      ),
    )
    .map((row) => row.id);
}

/** 200 `alreadyErased` when the audit log shows the erase, else 404. */
async function alreadyErasedContact(
  workspaceId: string,
  contactId: string,
): Promise<EraseContactResult> {
  const [erased] = await db
    .select({ id: auditEvent.id })
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, workspaceId),
        eq(auditEvent.resourceType, "contact"),
        eq(auditEvent.resourceId, contactId),
        eq(auditEvent.action, "contact.erased"),
      ),
    )
    .limit(1);
  if (!erased) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "privacy.contact_not_found",
      message: "Contact not found",
    });
  }
  return { contactId, alreadyErased: true, erased: null };
}
