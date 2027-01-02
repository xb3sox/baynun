/**
 * Issue #480: contacts. Real HTTP through `appRouter` with Better Auth
 * sessions (membership, roles and tenant scoping as in production), plus the
 * WhatsApp and email ingest paths, against Postgres. No provider is called.
 */
import { readdirSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  allowedDomain,
  appointmentRequest,
  auditEvent,
  channelConnection,
  contact,
  contactField,
  contactNote,
  conversation,
  conversationLabel,
  emailChannel,
  label,
  lead,
  organization,
  user,
  whatsappOptOut,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { appRouter } from "../index";
import { storeInboundEmail } from "../modules/channels/email/service";
import {
  storeInboundMessage,
  toInboundMessage,
} from "../modules/whatsapp/service";
import { issueVisitorToken } from "../modules/widget/visitor-token";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(name: string): Promise<Actor> {
  const email = `contacts-${name}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name },
  });
  userIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, signUp.user.id));
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
  return { id: signUp.user.id, cookie };
}

function call(
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return Promise.resolve(
    appRouter.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie: actor.cookie,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    }),
  );
}

async function json<T = Record<string, unknown>>(
  res: Response | Promise<Response>,
  status: number,
): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect({ status: r.status, text }).toMatchObject({ status });
  return JSON.parse(text) as T;
}

async function createWorkspace(owner: Actor, label: string): Promise<string> {
  const created = await auth.api.createOrganization({
    body: {
      name: `Contacts ${label} ${RUN_ID}`,
      slug: `contacts-${label}-${RUN_ID}`,
      userId: owner.id,
    },
  });
  if (!created) throw new Error("workspace not created");
  orgIds.push(created.id);
  return created.id;
}

async function insertAgent(workspaceId: string): Promise<string> {
  const id = generateId();
  await db.insert(agent).values({
    id,
    workspaceId,
    name: "Contacts agent",
    slug: `contacts-${id}`,
    status: "active",
  });
  return id;
}

/** A widget contact whose lead holds the number the customer typed. */
async function typedContact(
  workspaceId: string,
  leadAgentId: string,
  phone: string,
): Promise<string> {
  const [row] = await db
    .insert(contact)
    .values({ workspaceId, name: `Typed ${phone}`, channel: "widget" })
    .returning({ id: contact.id });
  if (!row) throw new Error("contact not stored");
  await db.insert(lead).values({
    workspaceId,
    agentId: leadAgentId,
    contactId: row.id,
    visitorId: `typed-${generateId()}`,
    name: "Typed",
    phone,
  });
  return row.id;
}

interface ContactDetail {
  id: string;
  name: string | null;
  email: string | null;
  emailTrusted: boolean;
  phone: string | null;
  typedPhone: string | null;
  customFields: Record<string, string>;
  whatsappStatus: string;
  conversations: Array<{ id: string; channel: string }>;
  conversationTotal: number;
  leads: Array<{ id: string }>;
  appointments: Array<{ id: string; status: string }>;
  notes: Array<{ id: string; body: string; authorUserId: string | null }>;
  whatsapp: Array<{ connectionId: string; status: string }>;
  labels: Array<{ id: string; name: string }>;
}

interface ImportResult {
  dryRun: boolean;
  created: number;
  updated: number;
  unchanged: number;
  errorCount: number;
  errors: Array<{ row: number; code: string; column?: string }>;
  ignoredColumns: string[];
}

let owner: Actor;
let staff: Actor;
let outsider: Actor;
let ws = "";
let otherWs = "";
let agentId = "";
let conn: typeof channelConnection.$inferSelect;
let inbox: typeof emailChannel.$inferSelect;

const base = () => `/api/organizations/${ws}/contacts`;

async function whatsappFrom(from: string, text = "hi") {
  const msg = toInboundMessage(
    { id: `wamid.${generateId()}`, from, type: "text", text: { body: text } },
    new Map(),
  );
  if (!msg) throw new Error("bad WhatsApp fixture");
  const stored = await storeInboundMessage(conn, msg);
  if (!stored) throw new Error("WhatsApp message not stored");
  return stored.conversationId;
}

async function emailFrom(from: string) {
  const stored = await storeInboundEmail(inbox, {
    from,
    fromName: null,
    subject: "Question",
    text: "Hello",
    messageId: `<${generateId()}@customer.example>`,
    inReplyTo: null,
    references: [],
    isAutoSubmitted: false,
  });
  if (!stored) throw new Error("email not stored");
  return stored.conversationId;
}

async function contactOf(conversationId: string): Promise<string | null> {
  const [row] = await db
    .select({ contactId: conversation.contactId })
    .from(conversation)
    .where(eq(conversation.id, conversationId));
  return row?.contactId ?? null;
}

async function importCsv(actor: Actor, csv: string, dryRun = false) {
  return call(actor, "POST", `${base()}/import`, { csv, dryRun });
}

describe("contacts (issue #480)", () => {
  beforeAll(async () => {
    owner = await signIn("owner");
    staff = await signIn("staff");
    outsider = await signIn("outsider");
    ws = await createWorkspace(owner, "a");
    otherWs = await createWorkspace(outsider, "b");
    await auth.api.addMember({
      body: { userId: staff.id, organizationId: ws, role: "member" },
    });
    agentId = await insertAgent(ws);
    [conn] = (await db
      .insert(channelConnection)
      .values({
        workspaceId: ws,
        agentId,
        phoneNumberId: `contacts-${RUN_ID}`,
        sandbox: true,
        status: "connected",
      })
      .returning()) as [typeof channelConnection.$inferSelect];
    [inbox] = (await db
      .insert(emailChannel)
      .values({
        workspaceId: ws,
        agentId,
        address: `support-${RUN_ID}@a.example.com`,
        inboundTokenHash: `contacts-${RUN_ID}`,
      })
      .returning()) as [typeof emailChannel.$inferSelect];
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length > 0) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  it("resolves one person to one contact across WhatsApp and email", async () => {
    const result = await json<ImportResult>(
      importCsv(
        owner,
        "name,phone,email\nSara,+966 50 000 0301,SARA@a.example\n",
      ),
      200,
    );
    expect(result).toMatchObject({ created: 1, errorCount: 0 });
    const [imported] = await db
      .select({ id: contact.id, emailTrusted: contact.emailTrusted })
      .from(contact)
      .where(
        and(eq(contact.workspaceId, ws), eq(contact.phone, "+966500000301")),
      );
    expect(imported?.emailTrusted).toBe(true);

    const waConversation = await whatsappFrom("966500000301");
    const emailConversation = await emailFrom("sara@a.example");

    expect(await contactOf(waConversation)).toBe(imported?.id);
    expect(await contactOf(emailConversation)).toBe(imported?.id);

    const detail = await json<{ contact: ContactDetail }>(
      call(staff, "GET", `${base()}/${imported?.id}`),
      200,
    );
    expect(detail.contact.conversations.map((c) => c.channel).sort()).toEqual([
      "email",
      "whatsapp",
    ]);
  });

  it("never links an email thread through a widget visitor's self-reported address; staff merge it", async () => {
    const [widgetContact] = await db
      .insert(contact)
      .values({
        workspaceId: ws,
        name: "Omar (widget)",
        email: "omar@a.example",
        channel: "widget",
      })
      .returning({ id: contact.id });
    const widgetConversation = generateId();
    await db.insert(conversation).values({
      id: widgetConversation,
      workspaceId: ws,
      agentId,
      visitorId: `visitor-${RUN_ID}`,
      channel: "widget",
      contactId: widgetContact?.id,
    });
    await db.insert(lead).values({
      workspaceId: ws,
      agentId,
      conversationId: widgetConversation,
      contactId: widgetContact?.id,
      visitorId: `visitor-${RUN_ID}`,
      name: "Omar",
      email: "Omar@A.example",
    });

    const emailContact = await contactOf(await emailFrom("omar@a.example"));
    expect(emailContact).not.toBe(widgetContact?.id);

    const duplicates = await json<{ contacts: Array<{ id: string }> }>(
      call(staff, "GET", `${base()}/${emailContact}/duplicates`),
      200,
    );
    expect(duplicates.contacts.map((c) => c.id)).toEqual([widgetContact?.id]);

    // Merging is an admin decision.
    await json(
      call(staff, "POST", `${base()}/${emailContact}/merge`, {
        sourceContactId: widgetContact?.id,
      }),
      403,
    );
    const merged = await json<{ contact: ContactDetail }>(
      call(owner, "POST", `${base()}/${emailContact}/merge`, {
        sourceContactId: widgetContact?.id,
      }),
      200,
    );
    expect(merged.contact).toMatchObject({
      email: "omar@a.example",
      emailTrusted: true,
      name: "Omar (widget)",
      conversationTotal: 2,
    });
    expect(merged.contact.leads).toHaveLength(1);
    expect(await contactOf(widgetConversation)).toBe(emailContact);
    const gone = await db
      .select()
      .from(contact)
      .where(eq(contact.id, widgetContact?.id ?? ""));
    expect(gone).toEqual([]);

    // Two WhatsApp identities cannot be merged into one.
    const a = await contactOf(await whatsappFrom("966500000311"));
    const b = await contactOf(await whatsappFrom("966500000312"));
    const refused = await json<{ code: string }>(
      call(owner, "POST", `${base()}/${a}/merge`, { sourceContactId: b }),
      409,
    );
    expect(refused.code).toBe("contact.merge_conflict");
  });

  it("shows a typed number as not confirmed and suggests the same person, 05 or +966 (#1131)", async () => {
    const waContact = await contactOf(await whatsappFrom("966500000331"));
    const local = await typedContact(ws, agentId, "0500000331");
    const spaced = await typedContact(ws, agentId, "+966 50 000 0331");
    const arabic = await typedContact(ws, agentId, "٠٥٠٠٠٠٠٣٣١");
    const invalid = await typedContact(ws, agentId, "0331");
    const sameInvalid = await typedContact(ws, agentId, "0331");
    // Same last digits, another country: another person.
    const foreignNumber = await typedContact(ws, agentId, "+971500000331");
    const otherAgent = await insertAgent(otherWs);
    const otherTenant = await typedContact(otherWs, otherAgent, "0500000331");

    const detail = async (id: string) =>
      (
        await json<{ contact: ContactDetail }>(
          call(staff, "GET", `${base()}/${id}`),
          200,
        )
      ).contact;
    const suggested = async (id: string | null) =>
      (
        await json<{ contacts: Array<{ id: string }> }>(
          call(staff, "GET", `${base()}/${id}/duplicates`),
          200,
        )
      ).contacts
        .map((row) => row.id)
        .sort();

    // Shown as typed, never written to the phone WhatsApp identifies by.
    expect(await detail(local)).toMatchObject({
      phone: null,
      typedPhone: "0500000331",
    });
    expect(await detail(invalid)).toMatchObject({
      phone: null,
      typedPhone: "0331",
    });
    expect(await detail(waContact ?? "")).toMatchObject({
      phone: "+966500000331",
      typedPhone: null,
    });
    const listed = await json<{
      contacts: Array<{
        id: string;
        typedPhone: string | null;
      }>;
    }>(call(staff, "GET", `${base()}?limit=100`), 200);
    expect(listed.contacts.find((row) => row.id === local)?.typedPhone).toBe(
      "0500000331",
    );

    // From either side, and only the same whole number in this workspace.
    const people = [waContact ?? "", local, spaced, arabic].sort();
    for (const id of people) {
      expect(await suggested(id)).toEqual(people.filter((row) => row !== id));
    }
    expect(await suggested(invalid)).toEqual([]);
    expect(await suggested(sameInvalid)).toEqual([]);
    expect(await suggested(foreignNumber)).toEqual([]);

    // Only suggested: nothing is merged by itself.
    const kept = await db
      .select({ id: contact.id, phone: contact.phone })
      .from(contact)
      .where(inArray(contact.id, [...people, otherTenant]));
    expect(kept).toHaveLength(5);
    expect(kept.filter((row) => row.phone !== null)).toHaveLength(1);
  });

  it("shows the number typed into the widget form on the chat's contact (#1257)", async () => {
    const site = "https://shop.contacts.example.com";
    await db
      .insert(allowedDomain)
      .values({ agentId, domain: new URL(site).host });
    const visitorId = `vis_form${RUN_ID}`;
    const conversationId = generateId();
    const [known] = await db
      .insert(contact)
      .values({ workspaceId: ws, name: "Noor", channel: "widget" })
      .returning({ id: contact.id });
    await db.insert(conversation).values({
      id: conversationId,
      workspaceId: ws,
      agentId,
      channel: "widget",
      visitorId,
      contactId: known?.id,
    });
    const submit = (body: Record<string, string>) =>
      appRouter.request(
        `${ORIGIN}/api/widget/${agentId}/conversations/${conversationId}/leads`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: site,
            "x-visitor-token": issueVisitorToken(
              { workspaceId: ws, agentId, conversationId },
              visitorId,
            ),
          },
          body: JSON.stringify(body),
        },
      );
    const shown = async () =>
      (
        await json<{ contact: ContactDetail }>(
          call(staff, "GET", `${base()}/${known?.id}`),
          200,
        )
      ).contact;

    await json(submit({ email: "noor@a.example", phone: "0500000841" }), 201);
    expect(await shown()).toMatchObject({
      phone: null,
      typedPhone: "0500000841",
    });

    // A lead stored without the contact gets it on the next submit.
    await db
      .update(lead)
      .set({ contactId: null })
      .where(eq(lead.conversationId, conversationId));
    await json(submit({ email: "noor@a.example" }), 200);
    expect((await shown()).typedPhone).toBe("0500000841");

    // A merge or an erase locks the contact, then its chats: while one runs,
    // the form waits for the contact and holds no chat (#1118).
    await db
      .update(lead)
      .set({ contactId: null })
      .where(eq(lead.conversationId, conversationId));
    let waiting: Promise<Response> | undefined;
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select 1 from contact where id = ${known?.id} for update`,
      );
      const [me] = await tx.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
      );
      waiting = Promise.resolve(submit({ email: "sara@a.example" }));
      await vi.waitFor(async () => {
        const blocked = await db.execute(
          sql`select pid from pg_stat_activity where ${me?.pid}::int = any(pg_blocking_pids(pid))`,
        );
        expect(blocked.length).toBeGreaterThan(0);
      }, 5000);
      await tx.execute(
        sql`select 1 from conversation where id = ${conversationId} for update nowait`,
      );
    });
    expect((await waiting)?.status).toBe(200);
  });

  it("never identifies a WhatsApp sender by a typed number, or shows another workspace's lead (#1257)", async () => {
    const typed = await typedContact(ws, agentId, "+966500000861");
    const sender = await contactOf(await whatsappFrom("966500000861"));
    expect(sender).not.toBeNull();
    expect(sender).not.toBe(typed);
    const [kept] = await db
      .select({ phone: contact.phone })
      .from(contact)
      .where(and(eq(contact.id, typed), eq(contact.workspaceId, ws)));
    expect(kept).toEqual({ phone: null });

    // Another workspace's lead cannot even be tied to this contact, and the
    // typed contact is not readable from over there.
    const [bare] = await db
      .insert(contact)
      .values({ workspaceId: ws, name: "No lead", channel: "widget" })
      .returning({ id: contact.id });
    await expect(
      db.insert(lead).values({
        workspaceId: otherWs,
        agentId: await insertAgent(otherWs),
        contactId: bare?.id,
        visitorId: `foreign-${generateId()}`,
        phone: "0500000862",
      }),
    ).rejects.toThrow(/insert into "lead"/);
    const res = await call(
      outsider,
      "GET",
      `/api/organizations/${otherWs}/contacts/${typed}`,
    );
    expect(res.status).toBe(404);
  });

  it("rekeys a merged WhatsApp thread so the next message continues it", async () => {
    const waConversation = await whatsappFrom("966500000321");
    const waContact = await contactOf(waConversation);
    const [target] = await db
      .insert(contact)
      .values({ workspaceId: ws, name: "Target", channel: "email" })
      .returning({ id: contact.id });
    await json(
      call(owner, "POST", `${base()}/${target?.id}/merge`, {
        sourceContactId: waContact,
      }),
      200,
    );
    const next = await whatsappFrom("966500000321", "again");
    expect(next).toBe(waConversation);
    expect(await contactOf(next)).toBe(target?.id);
  });

  it("shows details, custom fields, notes, conversations, leads, appointments and WhatsApp consent", async () => {
    await json(
      call(staff, "POST", `${base()}/fields`, {
        key: "tier",
        label: "Tier",
        type: "select",
        options: ["gold", "silver"],
      }),
      403,
    );
    await json(
      call(owner, "POST", `${base()}/fields`, {
        key: "tier",
        label: "الفئة",
        type: "select",
        options: ["gold", "silver"],
      }),
      201,
    );
    await json(
      call(owner, "POST", `${base()}/fields`, {
        key: "birthday",
        label: "Birthday",
        type: "date",
      }),
      201,
    );
    const reserved = await json<{ code: string }>(
      call(owner, "POST", `${base()}/fields`, { key: "phone", label: "Phone" }),
      422,
    );
    expect(reserved.code).toBe("contact.field_key_reserved");

    const waConversation = await whatsappFrom("966500000331");
    const contactId = (await contactOf(waConversation)) ?? "";
    await db.insert(appointmentRequest).values({
      workspaceId: ws,
      agentId,
      conversationId: waConversation,
      contactId,
      service: "Cleaning",
    });
    await db.insert(whatsappOptOut).values({
      workspaceId: ws,
      connectionId: conn.id,
      contactId,
      optedOut: true,
      eventAt: new Date(),
      keyword: "stop",
    });

    const bad = await json<{ code: string }>(
      call(staff, "PATCH", `${base()}/${contactId}`, {
        customFields: { tier: "bronze" },
      }),
      422,
    );
    expect(bad.code).toBe("contact.field_invalid_option");
    await json(
      call(staff, "PATCH", `${base()}/${contactId}`, {
        customFields: { nope: "x" },
      }),
      422,
    );
    const updated = await json<{ contact: ContactDetail }>(
      call(staff, "PATCH", `${base()}/${contactId}`, {
        name: "خالد",
        customFields: { tier: "gold", birthday: "1990-05-01" },
      }),
      200,
    );
    expect(updated.contact).toMatchObject({
      name: "خالد",
      customFields: { tier: "gold", birthday: "1990-05-01" },
      whatsappStatus: "opted_out",
    });
    const inUse = await json<{ code: string }>(
      call(staff, "PATCH", `${base()}/${contactId}`, {
        phone: "+966500000301",
      }),
      409,
    );
    expect(inUse.code).toBe("contact.phone_in_use");

    const note = await json<{ note: { id: string } }>(
      call(staff, "POST", `${base()}/${contactId}/notes`, {
        body: "Prefers evening calls",
      }),
      201,
    );
    const detail = await json<{ contact: ContactDetail }>(
      call(owner, "GET", `${base()}/${contactId}`),
      200,
    );
    expect(detail.contact.notes.map((n) => n.body)).toEqual([
      "Prefers evening calls",
    ]);
    expect(detail.contact.appointments).toHaveLength(1);
    expect(detail.contact.whatsapp).toEqual([
      expect.objectContaining({ connectionId: conn.id, status: "opted_out" }),
    ]);

    // Another member may not delete the note; its author (or an admin) may.
    const other = await signIn("other-staff");
    await auth.api.addMember({
      body: { userId: other.id, organizationId: ws, role: "member" },
    });
    await json(
      call(other, "DELETE", `${base()}/${contactId}/notes/${note.note.id}`),
      403,
    );
    await json(
      call(staff, "DELETE", `${base()}/${contactId}/notes/${note.note.id}`),
      200,
    );
  });

  it("saves segments on fields, labels and channel", async () => {
    const gold = await contactOf(await whatsappFrom("966500000341"));
    await json(
      call(staff, "PATCH", `${base()}/${gold}`, {
        customFields: { tier: "gold" },
      }),
      200,
    );
    const emailConversation = await emailFrom(`labelled-${RUN_ID}@a.example`);
    const labelled = await contactOf(emailConversation);
    const [vip] = await db
      .insert(label)
      .values({ workspaceId: ws, name: `VIP ${RUN_ID}` })
      .returning({ id: label.id });
    await db.insert(conversationLabel).values({
      workspaceId: ws,
      conversationId: emailConversation,
      labelId: vip?.id ?? "",
    });

    const create = (name: string, filter: object) =>
      json<{ segment: { id: string } }>(
        call(staff, "POST", `${base()}/segments`, { name, filter }),
        201,
      );
    const list = async (query: string) =>
      (
        await json<{ contacts: Array<{ id: string }> }>(
          call(staff, "GET", `${base()}?limit=100&${query}`),
          200,
        )
      ).contacts.map((c) => c.id);

    const byLabel = await create("VIP", { labelIds: [vip?.id] });
    const byField = await create("Gold", {
      fields: [{ key: "tier", op: "eq", value: "gold" }],
    });
    const byChannel = await create("Email", { channel: "email" });
    await json(
      call(staff, "POST", `${base()}/segments`, { name: "VIP", filter: {} }),
      409,
    );

    expect(await list(`segmentId=${byLabel.segment.id}`)).toEqual([labelled]);
    expect(await list(`segmentId=${byField.segment.id}`)).toContain(gold);
    expect(await list(`segmentId=${byField.segment.id}`)).not.toContain(
      labelled,
    );
    const emailContacts = await list(`segmentId=${byChannel.segment.id}`);
    expect(emailContacts).toContain(labelled);
    expect(emailContacts).not.toContain(gold);
    // An ad-hoc filter ANDs with the segment.
    const filter = encodeURIComponent(
      JSON.stringify({
        fields: [{ key: "email", op: "contains", value: "labelled-" }],
      }),
    );
    expect(
      await list(`segmentId=${byChannel.segment.id}&filter=${filter}`),
    ).toEqual([labelled]);
    await json(call(staff, "GET", `${base()}?filter=not-json`), 422);
  });

  it("imports CSV with row-level validation and a dry run, and exports it back", async () => {
    const csv = [
      "Name,Phone,Email,Tier,Unknown",
      "Huda,+966500000351,huda@a.example,silver,x",
      "Bad phone,0500000352,,,",
      "Bad tier,+966500000353,,bronze,",
      "No identity,,,gold,",
      "Sara again,+966500000301,,gold,",
    ].join("\n");
    const dry = await json<ImportResult>(importCsv(owner, csv, true), 200);
    expect(dry).toMatchObject({
      dryRun: true,
      created: 1,
      updated: 1,
      errorCount: 3,
      ignoredColumns: ["unknown"],
    });
    expect(dry.errors.map((e) => [e.row, e.code])).toEqual([
      [3, "contact.invalid_phone"],
      [4, "contact.field_invalid_option"],
      [5, "contact.import_missing_identity"],
    ]);
    const before = await db
      .select({ id: contact.id })
      .from(contact)
      .where(eq(contact.phone, "+966500000351"));
    expect(before).toEqual([]);

    await json(importCsv(staff, csv), 403);
    const done = await json<ImportResult>(importCsv(owner, csv), 200);
    expect(done).toMatchObject({ dryRun: false, created: 1, updated: 1 });
    const [sara] = await db
      .select({ name: contact.name, customFields: contact.customFields })
      .from(contact)
      .where(
        and(eq(contact.workspaceId, ws), eq(contact.phone, "+966500000301")),
      );
    expect(sara).toEqual({
      name: "Sara again",
      customFields: { tier: "gold" },
    });

    const tooBig = await json<{ code: string }>(
      importCsv(owner, `phone\n${"+966500000000\n".repeat(5002)}`),
      422,
    );
    expect(tooBig.code).toBe("contact.import_too_many_rows");

    await json(call(staff, "GET", `${base()}/export`), 403);
    const res = await call(owner, "GET", `${base()}/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("x-export-truncated")).toBe("0");
    const text = await res.text();
    const [header] = text.replace(/^﻿/, "").split("\r\n");
    expect(header).toBe(
      "id,name,email,unverified_email,phone,channel,whatsapp_status,created_at,tier,birthday",
    );
    expect(text).toContain("huda@a.example,,'+966500000351,,unknown");

    // The export re-imports without errors or changes.
    const again = await json<ImportResult>(importCsv(owner, text, true), 200);
    expect(again).toMatchObject({ created: 0, updated: 0, errorCount: 0 });
  });

  it("round-trips an export without trusting a visitor's self-reported email", async () => {
    // A widget visitor's address alone; the same address as a trusted
    // contact's; and a WhatsApp sender's (verified phone) typed address.
    const [visitorOnly] = await db
      .insert(contact)
      .values({
        workspaceId: ws,
        name: "Visitor only",
        email: `visitor-${RUN_ID}@a.example`,
        channel: "widget",
      })
      .returning({ id: contact.id });
    const [lookalike] = await db
      .insert(contact)
      .values({
        workspaceId: ws,
        name: "Lookalike",
        email: "sara@a.example",
        channel: "widget",
      })
      .returning({ id: contact.id });
    const waSender =
      (await contactOf(await whatsappFrom("966500000361"))) ?? "";
    const typed = `ceo-${RUN_ID}@victim.example`;
    await db
      .update(contact)
      .set({ email: typed, emailTrusted: false })
      .where(eq(contact.id, waSender));
    const count = async () =>
      (
        await db
          .select({ id: contact.id })
          .from(contact)
          .where(eq(contact.workspaceId, ws))
      ).length;
    const before = await count();

    const text = await (await call(owner, "GET", `${base()}/export`)).text();
    expect(text).toContain(
      `${visitorOnly?.id},Visitor only,,visitor-${RUN_ID}@a.example,`,
    );
    expect(text).toContain(`${waSender},,,${typed},'+966500000361,`);

    const again = await json<ImportResult>(importCsv(owner, text), 200);
    expect(again).toMatchObject({
      created: 0,
      updated: 0,
      unchanged: before,
      errorCount: 0,
    });
    expect(await count()).toBe(before);

    // A file of its own that pairs the verified phone with the typed
    // address does not vouch for it either.
    const external = await json<ImportResult>(
      importCsv(owner, `phone,email\n+966500000361,${typed}\n`),
      200,
    );
    expect(external).toMatchObject({ created: 0, updated: 0, unchanged: 1 });
    const rows = await db
      .select({ id: contact.id, emailTrusted: contact.emailTrusted })
      .from(contact)
      .where(
        inArray(contact.id, [
          visitorOnly?.id ?? "",
          lookalike?.id ?? "",
          waSender,
        ]),
      );
    expect(rows.every((row) => !row.emailTrusted)).toBe(true);

    // So mail from that address never lands on the WhatsApp sender.
    const mailed = await contactOf(await emailFrom(typed));
    expect(mailed).not.toBe(waSender);
  });

  it("keeps a contact's number and address while that channel has history", async () => {
    const waContact =
      (await contactOf(await whatsappFrom("966500000371"))) ?? "";
    for (const phone of ["+966500000372", null]) {
      const refused = await json<{ code: string }>(
        call(staff, "PATCH", `${base()}/${waContact}`, { phone }),
        409,
      );
      expect(refused.code).toBe("contact.phone_in_use");
    }
    // Other edits still go through.
    await json(
      call(staff, "PATCH", `${base()}/${waContact}`, { name: "Renamed" }),
      200,
    );

    // A WhatsApp opt-out also binds the number.
    const [optedOut] = await db
      .insert(contact)
      .values({ workspaceId: ws, phone: "+966500000373" })
      .returning({ id: contact.id });
    await db.insert(whatsappOptOut).values({
      workspaceId: ws,
      connectionId: conn.id,
      contactId: optedOut?.id ?? "",
      optedOut: true,
      eventAt: new Date(),
      keyword: "stop",
    });
    const optOutRefused = await json<{ code: string }>(
      call(owner, "PATCH", `${base()}/${optedOut?.id}`, {
        phone: "+966500000374",
      }),
      409,
    );
    expect(optOutRefused.code).toBe("contact.phone_in_use");

    const emailContact =
      (await contactOf(await emailFrom(`kept-${RUN_ID}@a.example`))) ?? "";
    for (const email of [`moved-${RUN_ID}@a.example`, null]) {
      const refused = await json<{ code: string }>(
        call(staff, "PATCH", `${base()}/${emailContact}`, { email }),
        409,
      );
      expect(refused.code).toBe("contact.email_in_use");
    }

    const [after] = await db
      .select({ phone: contact.phone, name: contact.name })
      .from(contact)
      .where(eq(contact.id, waContact));
    expect(after).toEqual({ phone: "+966500000371", name: "Renamed" });
    const [kept] = await db
      .select({ email: contact.email, emailTrusted: contact.emailTrusted })
      .from(contact)
      .where(eq(contact.id, emailContact));
    expect(kept).toEqual({
      email: `kept-${RUN_ID}@a.example`,
      emailTrusted: true,
    });

    // Without history the identity is editable; another contact's is a 409.
    const [fresh] = await db
      .insert(contact)
      .values({ workspaceId: ws, name: "Fresh" })
      .returning({ id: contact.id });
    const taken = await json<{ code: string }>(
      call(staff, "PATCH", `${base()}/${fresh?.id}`, {
        phone: "+966500000301",
      }),
      409,
    );
    expect(taken.code).toBe("contact.phone_taken");
    for (const phone of ["+966500000375", "+966500000376", null]) {
      await json(
        call(staff, "PATCH", `${base()}/${fresh?.id}`, { phone }),
        200,
      );
    }
    await json(
      call(staff, "PATCH", `${base()}/${fresh?.id}`, {
        email: `fresh-${RUN_ID}@a.example`,
      }),
      200,
    );
    await json(
      call(staff, "PATCH", `${base()}/${fresh?.id}`, {
        email: `fresh2-${RUN_ID}@a.example`,
      }),
      200,
    );
  });

  it("trusts the contact that owns an address's email threads when migrating", async () => {
    // Runs the migration's hand-written steps against session-temporary
    // contact and conversation tables, which shadow the real ones inside
    // this transaction.
    const dir = new URL("../../../db/migrations/", import.meta.url);
    const file = readdirSync(dir).find((f) => f.endsWith("_contacts.sql"));
    const steps = readFileSync(new URL(file!, dir), "utf8")
      .split("--> statement-breakpoint")
      .map((part) => part.trim())
      .filter(
        (part) =>
          part.includes('SET "email" = nullif') ||
          part.includes('SET "email_trusted" = true') ||
          part.includes('INDEX "contact_workspace_trusted_email_idx"'),
      );
    expect(steps).toHaveLength(3);
    const rollback = new Error("rollback");
    let trusted: string[] = [];
    await db
      .transaction(async (tx) => {
        await tx.execute(sql`create temp table contact (
          id text primary key, workspace_id text not null, email text,
          email_trusted boolean not null default false, channel text,
          created_at timestamp not null) on commit drop`);
        await tx.execute(sql`create temp table conversation (
          id text primary key, contact_id text, channel text not null,
          last_message_at timestamp not null) on commit drop`);
        await tx.execute(sql`insert into contact values
          ('widget-owner', 'w1', ' Omar@A.example', false, 'widget', '2030-01-01 00:00'),
          ('widget-other', 'w1', 'omar@a.example', false, 'widget', '2030-01-01 00:01'),
          ('mail-old', 'w1', 'sara@a.example', false, 'email', '2030-01-01 00:00'),
          ('mail-new', 'w1', 'sara@a.example', false, 'email', '2030-01-01 00:05'),
          ('quiet-old', 'w1', 'lina@a.example', false, 'email', '2030-01-01 00:02'),
          ('quiet-new', 'w1', 'lina@a.example', false, 'email', '2030-01-01 00:03'),
          ('wa-typed', 'w1', 'ceo@a.example', false, 'whatsapp', '2030-01-01 00:00'),
          ('w2-widget', 'w2', 'omar@a.example', false, 'widget', '2030-01-01 00:00'),
          ('w2-blank', 'w2', '  ', false, 'email', '2030-01-01 00:00')`);
        await tx.execute(sql`insert into conversation values
          ('c1', 'widget-owner', 'email', '2030-01-02 00:00'),
          ('c2', 'widget-other', 'widget', '2030-01-09 00:00'),
          ('c3', 'mail-old', 'email', '2030-01-01 00:00'),
          ('c4', 'mail-new', 'email', '2030-01-03 00:00'),
          ('c5', 'wa-typed', 'whatsapp', '2030-01-01 00:00'),
          ('c6', 'w2-widget', 'widget', '2030-01-01 00:00')`);
        for (const step of steps) await tx.execute(sql.raw(step));
        const rows = await tx.execute<{ id: string }>(
          sql`select id from contact where email_trusted order by id`,
        );
        trusted = [...rows].map((row) => row.id);
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    // Omar's widget contact owns his email thread, so his replies still
    // thread there; Sara's latest thread wins; without threads the oldest
    // email-channel contact does. A typed address alone never counts.
    expect(trusted).toEqual(["mail-new", "quiet-old", "widget-owner"]);
  });

  it("names the segment or field in the activity log, for this workspace only", async () => {
    const { segment } = await json<{ segment: { id: string } }>(
      call(staff, "POST", `${base()}/segments`, {
        name: "Named",
        filter: {},
      }),
      201,
    );
    const { field } = await json<{ field: { id: string } }>(
      call(owner, "POST", `${base()}/fields`, {
        key: "named_field",
        label: "Named",
      }),
      201,
    );
    const segmentPath = `${base()}/segments/${segment.id}`;
    await json(call(staff, "PATCH", segmentPath, { name: "Renamed" }), 200);
    await json(
      call(owner, "PATCH", `${base()}/fields/${field.id}`, { label: "New" }),
      200,
    );
    // Another workspace can neither change it nor read what was done to it.
    await json(call(outsider, "PATCH", segmentPath, { name: "x" }), 403);
    await json(call(outsider, "GET", `/api/organizations/${ws}/audit`), 403);
    expect((await call(staff, "DELETE", segmentPath)).ok).toBe(true);
    const fieldPath = `${base()}/fields/${field.id}`;
    expect((await call(owner, "DELETE", fieldPath)).ok).toBe(true);

    const rows = await db
      .select({ action: auditEvent.action, diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, ws),
          inArray(auditEvent.resourceId, [segment.id, field.id]),
        ),
      )
      .orderBy(auditEvent.sequenceNumber);
    expect(rows).toEqual([
      { action: "contact_segment.create", diff: { name: "Named" } },
      {
        action: "contact_field.create",
        diff: { name: "Named", key: "named_field", type: "text" },
      },
      {
        action: "contact_segment.update",
        diff: { name: "Renamed", fields: ["name"] },
      },
      {
        action: "contact_field.update",
        diff: { name: "New", key: "named_field", fields: ["label"] },
      },
      { action: "contact_segment.delete", diff: { name: "Renamed" } },
      {
        action: "contact_field.delete",
        diff: { name: "New", key: "named_field" },
      },
    ]);
  });

  it("refuses another workspace's contacts, notes, fields and segments", async () => {
    const [foreign] = await db
      .insert(contact)
      .values({
        workspaceId: otherWs,
        name: "B contact",
        phone: "+966500000391",
      })
      .returning();
    const [foreignNote] = await db
      .insert(contactNote)
      .values({
        workspaceId: otherWs,
        contactId: foreign?.id ?? "",
        body: "B note",
      })
      .returning({ id: contactNote.id });
    const [foreignField] = await db
      .insert(contactField)
      .values({ workspaceId: otherWs, key: "b_field", label: "B" })
      .returning({ id: contactField.id });
    const own = await contactOf(await whatsappFrom("966500000392"));

    await json(call(outsider, "GET", base()), 403);
    await json(call(outsider, "GET", `${base()}/${own}`), 403);
    await json(call(owner, "GET", `${base()}/${foreign?.id}`), 404);
    await json(
      call(owner, "PATCH", `${base()}/${foreign?.id}`, { name: "x" }),
      404,
    );
    await json(call(owner, "GET", `${base()}/${foreign?.id}/duplicates`), 404);
    await json(
      call(owner, "POST", `${base()}/${foreign?.id}/notes`, { body: "x" }),
      404,
    );
    await json(
      call(
        owner,
        "DELETE",
        `${base()}/${foreign?.id}/notes/${foreignNote?.id}`,
      ),
      404,
    );
    await json(
      call(owner, "DELETE", `${base()}/${own}/notes/${foreignNote?.id}`),
      404,
    );
    await json(
      call(owner, "PATCH", `${base()}/fields/${foreignField?.id}`, {
        label: "x",
      }),
      404,
    );
    // Neither side of a merge may come from another workspace.
    await json(
      call(owner, "POST", `${base()}/${own}/merge`, {
        sourceContactId: foreign?.id,
      }),
      404,
    );
    await json(
      call(owner, "POST", `${base()}/${foreign?.id}/merge`, {
        sourceContactId: own,
      }),
      404,
    );
    // The same phone in another workspace is another contact.
    const [blank] = await db
      .insert(contact)
      .values({ workspaceId: ws, name: "No phone yet" })
      .returning({ id: contact.id });
    await json(
      call(owner, "PATCH", `${base()}/${blank?.id}`, {
        phone: "+966500000391",
      }),
      200,
    );

    const [after] = await db
      .select()
      .from(contact)
      .where(eq(contact.id, foreign?.id ?? ""));
    expect(after).toEqual(foreign);
    const notes = await db
      .select({ id: contactNote.id })
      .from(contactNote)
      .where(eq(contactNote.contactId, foreign?.id ?? ""));
    expect(notes).toEqual([{ id: foreignNote?.id }]);
    const exported = await (
      await call(owner, "GET", `${base()}/export`)
    ).text();
    expect(exported).not.toContain("B contact");
  });
});
