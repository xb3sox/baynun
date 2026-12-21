/**
 * Issue #76: workspace data export (docs/data-map.md §3). Owners only
 * download one JSON file of the workspace's data; secrets, tokens and hashes
 * never ride it, other workspaces never leak in, every call is audited and
 * rate-limited, and caps are declared in `truncated`, never silent.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  agentVersion,
  apiKey,
  appointmentRequest,
  auditEvent,
  channelConnection,
  channelOptOut,
  contact,
  contactField,
  contactNote,
  contactSegment,
  conversation,
  conversationAnalysis,
  dataSource,
  emailChannel,
  helpdeskConnection,
  helpdeskTicket,
  invitation,
  lead,
  member,
  message,
  messageAttachment,
  messageTranslation,
  mission,
  missionContact,
  notification,
  organization,
  telegramChannel,
  user,
  webhookEndpoint,
  whatsappCampaign,
  whatsappCampaignRecipient,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { appRouter } from "../index";
import { buildWorkspaceExport } from "../modules/privacy/export";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const OTHER_ORG = `i76x-other-${RUN_ID}`;
const SECRET = `SECRET-${RUN_ID}`;
const userIds: string[] = [];
const orgIds: string[] = [OTHER_ORG];

interface Actor {
  id: string;
  email: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `i76x-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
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
  return { id: signUp.user.id, email, cookie };
}

function call(actor: Actor, method: string, path: string, body?: unknown) {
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

interface ExportFile {
  format: string;
  workspaceId: string;
  truncated: Record<string, boolean>;
  workspace: { id: string; name: string };
  members: { userId: string; email: string; role: string }[];
  agents: { id: string }[];
  agentVersions: { id: string; systemPrompt: string }[];
  knowledgeSources: { id: string }[];
  contacts: { id: string; email: string | null }[];
  conversations: { id: string }[];
  messages: { id: string; content: string }[];
  attachments: { id: string; filename: string }[];
  leads: { id: string }[];
  appointments: { id: string }[];
  notifications: { id: string }[];
  channelOptOuts: {
    channel: string;
    contactId: string;
    optedOut: boolean;
    keyword: string | null;
  }[];
  invitations: { email: string }[];
  auditEvents: { action: string }[];
}

let owner: Actor;
let admin: Actor;
let plainMember: Actor;
let outsider: Actor;
let orgId = "";
let agentId = "";
let conversationId = "";
let contactId = "";
const messageIds: string[] = [];

const exportPath = () => `/api/organizations/${orgId}/privacy/export`;

async function seedOtherWorkspace() {
  await db.insert(organization).values({
    id: OTHER_ORG,
    name: `I76 other ${RUN_ID}`,
    slug: OTHER_ORG,
    createdAt: new Date(),
  });
  const [otherAgent] = await db
    .insert(agent)
    .values({ workspaceId: OTHER_ORG, name: "Other", slug: "other" })
    .returning();
  await db.insert(contact).values({
    workspaceId: OTHER_ORG,
    email: `other-contact-${RUN_ID}@example.com`,
  });
  await db.insert(conversation).values({
    workspaceId: OTHER_ORG,
    agentId: otherAgent!.id,
    visitorId: `other-visitor-${RUN_ID}`,
  });
}

beforeAll(async () => {
  [owner, admin, plainMember, outsider] = await Promise.all([
    signIn("owner"),
    signIn("admin"),
    signIn("member"),
    signIn("outsider"),
  ]);
  const res = await call(owner, "POST", "/api/auth/organization/create", {
    name: `i76x-${RUN_ID}`,
    slug: `i76x-${RUN_ID}`,
  });
  orgId = (await json<{ id: string }>(res, 200)).id;
  orgIds.push(orgId);
  await db.insert(member).values([
    {
      id: generateId(),
      organizationId: orgId,
      userId: admin.id,
      role: "admin",
      createdAt: new Date(),
    },
    {
      id: generateId(),
      organizationId: orgId,
      userId: plainMember.id,
      role: "member",
      createdAt: new Date(),
    },
  ]);

  const [createdAgent] = await db
    .insert(agent)
    .values({ workspaceId: orgId, name: "Support", slug: "support" })
    .returning();
  agentId = createdAgent!.id;
  await db.insert(agentVersion).values({
    agentId,
    versionNumber: 1,
    systemPrompt: `prompt-${RUN_ID}`,
    refusalPhrase: "no",
  });
  await db.insert(dataSource).values({
    workspaceId: orgId,
    agentId,
    type: "url",
    name: `https://${RUN_ID}.example.com`,
    contentHash: `hash-${RUN_ID}`,
  });
  const [createdContact] = await db
    .insert(contact)
    .values({
      workspaceId: orgId,
      name: "Sara",
      email: `sara-${RUN_ID}@example.com`,
      phone: "+966500000001",
    })
    .returning();
  contactId = createdContact!.id;
  const [createdConversation] = await db
    .insert(conversation)
    .values({
      workspaceId: orgId,
      agentId,
      contactId,
      visitorId: `visitor-${RUN_ID}`,
    })
    .returning();
  conversationId = createdConversation!.id;
  for (const [i, senderType] of (
    ["visitor", "agent", "note"] as const
  ).entries()) {
    const [saved] = await db
      .insert(message)
      .values({
        conversationId,
        senderType,
        content: `message-${i}-${RUN_ID}`,
        createdAt: new Date(Date.now() - (3 - i) * 1000),
      })
      .returning({ id: message.id });
    messageIds.push(saved!.id);
  }
  await db.insert(messageAttachment).values({
    workspaceId: orgId,
    agentId,
    conversationId,
    filename: "receipt.png",
    mimeType: "image/png",
    sizeBytes: 10,
    sha256: `sha-${RUN_ID}`,
    storagePath: `workspaces/${orgId}/conversations/${conversationId}/attachments/a.png`,
  });
  await db.insert(lead).values({
    workspaceId: orgId,
    agentId,
    conversationId,
    contactId,
    visitorId: `visitor-${RUN_ID}`,
    name: "Sara",
  });
  await db.insert(appointmentRequest).values({
    workspaceId: orgId,
    agentId,
    conversationId,
    contactId,
    service: "Cleaning",
  });
  await db.insert(notification).values({
    workspaceId: orgId,
    type: "lead",
    title: "New lead: Sara",
  });
  // The id is the key in the accept link: never exported.
  await db.insert(invitation).values({
    id: `${SECRET}-invite`,
    organizationId: orgId,
    email: `invitee-${RUN_ID}@example.com`,
    role: "member",
    expiresAt: new Date(Date.now() + 86_400_000),
    inviterId: owner.id,
  });

  // Secret-bearing rows: none of their values may appear in an export.
  await db.insert(apiKey).values({
    workspaceId: orgId,
    name: "ci",
    prefix: "wsl_",
    keyHash: `${SECRET}-apikey`,
  });
  await db.insert(webhookEndpoint).values({
    workspaceId: orgId,
    url: "https://hooks.example.com/in",
    events: ["lead.created"],
    encryptedSecret: `${SECRET}-webhook`,
  });
  await db.insert(workspaceSecret).values({
    workspaceId: orgId,
    name: "SHOP_TOKEN",
    encryptedValue: `${SECRET}-vault`,
  });
  await db.insert(channelConnection).values({
    workspaceId: orgId,
    agentId,
    phoneNumberId: `pn-${RUN_ID}`,
    verifyTokenHash: `${SECRET}-verify`,
    accessTokenEncrypted: `${SECRET}-access`,
    appSecretEncrypted: `${SECRET}-app`,
  });
  await db.insert(emailChannel).values({
    workspaceId: orgId,
    agentId,
    address: `support-${RUN_ID}@example.com`,
    inboundTokenHash: `${SECRET}-inbound`,
  });
  const [bot] = await db
    .insert(telegramChannel)
    .values({
      workspaceId: orgId,
      agentId,
      botId: `bot-${RUN_ID}`,
      botTokenEncrypted: `${SECRET}-bot`,
      webhookSecretHash: `${SECRET}-hook`,
    })
    .returning({ id: telegramChannel.id });
  // A STOP on the Telegram bot (missions, #648).
  await db.insert(channelOptOut).values({
    workspaceId: orgId,
    channel: "telegram",
    telegramChannelId: bot!.id,
    contactId,
    eventAt: new Date(),
    keyword: "stop",
  });

  await seedOtherWorkspace();
}, 60_000);

afterAll(async () => {
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("Issue #76: workspace data export", () => {
  it("refuses admins, members and non-members (owner-only)", async () => {
    expect((await call(admin, "POST", exportPath())).status).toBe(403);
    expect((await call(plainMember, "POST", exportPath())).status).toBe(403);
    expect((await call(outsider, "POST", exportPath())).status).toBe(403);
    // A refused call writes no export audit event.
    const events = await db
      .select({ id: auditEvent.id })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgId),
          eq(auditEvent.action, "workspace.data_exported"),
        ),
      );
    expect(events).toHaveLength(0);
  });

  it("gives the owner a JSON download of the workspace, secrets excluded", async () => {
    const res = await call(owner, "POST", exportPath());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="baynun-export-[\w-]+\.json"$/,
    );
    expect(res.headers.get("cache-control")).toBe("no-store");

    const raw = await res.text();
    expect(raw).not.toContain(SECRET);
    // Nothing from another workspace.
    expect(raw).not.toContain(OTHER_ORG);
    expect(raw).not.toContain(`other-contact-${RUN_ID}`);
    expect(raw).not.toContain(`other-visitor-${RUN_ID}`);

    const file = JSON.parse(raw) as ExportFile;
    expect(file.format).toBe("baynun-workspace-export-v1");
    expect(file.workspaceId).toBe(orgId);
    expect(file.workspace.id).toBe(orgId);
    expect(Object.values(file.truncated)).not.toContain(true);
    expect(file.members.map((m) => m.email).sort()).toEqual(
      [owner.email, admin.email, plainMember.email].sort(),
    );
    expect(file.agents.map((a) => a.id)).toEqual([agentId]);
    expect(file.agentVersions[0]?.systemPrompt).toBe(`prompt-${RUN_ID}`);
    expect(file.knowledgeSources).toHaveLength(1);
    expect(file.contacts.map((c) => c.id)).toEqual([contactId]);
    expect(file.conversations.map((c) => c.id)).toEqual([conversationId]);
    expect(file.messages.map((m) => m.id).sort()).toEqual(
      [...messageIds].sort(),
    );
    expect(file.attachments.map((a) => a.filename)).toEqual(["receipt.png"]);
    expect(file.leads).toHaveLength(1);
    expect(file.appointments).toHaveLength(1);
    expect(file.notifications).toHaveLength(1);
    expect(file.channelOptOuts).toEqual([
      expect.objectContaining({
        channel: "telegram",
        contactId,
        optedOut: true,
        keyword: "stop",
      }),
    ]);
    expect(file.invitations.map((i) => i.email)).toEqual([
      `invitee-${RUN_ID}@example.com`,
    ]);

    // Allowlisted columns only: no password hashes, object keys or tokens.
    for (const key of [
      "password",
      "keyHash",
      "encryptedSecret",
      "storagePath",
      "entryHash",
      "prevHash",
    ]) {
      expect(raw).not.toContain(`"${key}"`);
    }
  });

  it("records an audit event with counts only", async () => {
    const [event] = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgId),
          eq(auditEvent.action, "workspace.data_exported"),
        ),
      );
    expect(event).toMatchObject({
      actorType: "user",
      actorId: owner.id,
      resourceType: "organization",
      resourceId: orgId,
    });
    expect(event?.diff).toMatchObject({
      counts: { contacts: 1, conversations: 1, messages: 3 },
      truncated: [],
    });
    expect(JSON.stringify(event?.diff)).not.toContain("sara");
  });

  it("lists an earlier export in the audit section of a later one", async () => {
    const file = await json<ExportFile>(call(owner, "POST", exportPath()), 200);
    expect(
      file.auditEvents.some((e) => e.action === "workspace.data_exported"),
    ).toBe(true);
  });

  it("declares truncation instead of dropping rows silently", async () => {
    const result = await buildWorkspaceExport(orgId, {
      limits: { messages: 2 },
    });
    expect(result.file.messages).toHaveLength(2);
    expect(result.file.truncated.messages).toBe(true);
    expect(result.file.truncated.conversations).toBe(false);
    expect(result.truncated).toEqual(["messages"]);
  });

  it("carries the contact profile data: custom fields, notes, segments (#480)", async () => {
    const [field] = await db
      .insert(contactField)
      .values({
        workspaceId: orgId,
        key: "tier",
        label: "Tier",
        type: "select",
        options: ["gold", "silver"],
      })
      .returning();
    await db
      .update(contact)
      .set({ customFields: { tier: "gold" }, emailTrusted: true })
      .where(eq(contact.id, contactId));
    const [note] = await db
      .insert(contactNote)
      .values({
        workspaceId: orgId,
        contactId,
        authorUserId: owner.id,
        body: `note-${RUN_ID}`,
      })
      .returning();
    const [segment] = await db
      .insert(contactSegment)
      .values({
        workspaceId: orgId,
        name: `VIP ${RUN_ID}`,
        filter: {
          q: "sara",
          fields: [{ key: "tier", op: "eq", value: "gold" }],
        },
        createdByUserId: owner.id,
      })
      .returning();
    // Another workspace's notes, fields and segments never leak in.
    const [otherContact] = await db
      .select({ id: contact.id })
      .from(contact)
      .where(eq(contact.workspaceId, OTHER_ORG));
    await db.insert(contactField).values({
      workspaceId: OTHER_ORG,
      key: `other-field-${RUN_ID}`,
      label: "Other",
    });
    await db.insert(contactNote).values({
      workspaceId: OTHER_ORG,
      contactId: otherContact!.id,
      body: `other-note-${RUN_ID}`,
    });
    await db.insert(contactSegment).values({
      workspaceId: OTHER_ORG,
      name: `other-segment-${RUN_ID}`,
      filter: {},
    });

    const result = await buildWorkspaceExport(orgId);
    const raw = JSON.stringify(result.file);
    expect(raw).not.toContain(`other-field-${RUN_ID}`);
    expect(raw).not.toContain(`other-note-${RUN_ID}`);
    expect(raw).not.toContain(`other-segment-${RUN_ID}`);

    expect(result.file.contacts).toEqual([
      expect.objectContaining({
        id: contactId,
        customFields: { tier: "gold" },
        emailTrusted: true,
      }),
    ]);
    expect(result.file.contactFields).toEqual([
      expect.objectContaining({
        id: field!.id,
        key: "tier",
        label: "Tier",
        type: "select",
        options: ["gold", "silver"],
      }),
    ]);
    expect(result.file.contactNotes).toEqual([
      expect.objectContaining({
        id: note!.id,
        contactId,
        authorUserId: owner.id,
        body: `note-${RUN_ID}`,
      }),
    ]);
    expect(result.file.contactSegments).toEqual([
      expect.objectContaining({
        id: segment!.id,
        name: `VIP ${RUN_ID}`,
        filter: segment!.filter,
        createdByUserId: owner.id,
      }),
    ]);
    expect(result.counts).toMatchObject({
      contactFields: 1,
      contactNotes: 1,
      contactSegments: 1,
    });

    const cut = await buildWorkspaceExport(orgId, {
      limits: { contactNotes: 0 },
    });
    expect(cut.file.contactNotes).toEqual([]);
    expect(cut.truncated).toEqual(["contactNotes"]);
  });

  it("carries missions, campaigns, translations, analysis and helpdesk tickets", async () => {
    const [bot] = await db
      .select({ id: telegramChannel.id })
      .from(telegramChannel)
      .where(eq(telegramChannel.workspaceId, orgId));
    const [connection] = await db
      .select({ id: channelConnection.id })
      .from(channelConnection)
      .where(eq(channelConnection.workspaceId, orgId));
    const [createdMission] = await db
      .insert(mission)
      .values({
        workspaceId: orgId,
        name: `mission-${RUN_ID}`,
        goal: "books a visit",
        channel: "telegram",
        telegramChannelId: bot!.id,
        openingText: `opening-${RUN_ID}`,
        maxAttempts: 2,
        followUpAfterHours: 24,
      })
      .returning();
    await db.insert(missionContact).values({
      workspaceId: orgId,
      missionId: createdMission!.id,
      contactId,
      conversationId,
      nextActionAt: new Date(),
      draftKind: "text",
      draftText: `draft-${RUN_ID}`,
    });
    const [campaign] = await db
      .insert(whatsappCampaign)
      .values({
        workspaceId: orgId,
        name: `campaign-${RUN_ID}`,
        connectionId: connection!.id,
        templateName: "promo",
        templateLanguage: "ar",
        scheduledAt: new Date(),
      })
      .returning();
    await db.insert(whatsappCampaignRecipient).values({
      workspaceId: orgId,
      campaignId: campaign!.id,
      contactId,
      status: "skipped",
      skipReason: "contact_opted_out",
    });
    await db.insert(messageTranslation).values({
      workspaceId: orgId,
      conversationId,
      messageId: messageIds[0]!,
      language: "en",
      content: `translated-${RUN_ID}`,
      model: "test-model",
    });
    await db.insert(conversationAnalysis).values({
      conversationId,
      workspaceId: orgId,
      intent: `intent-${RUN_ID}`,
      topic: "pricing",
      needsFollowUp: true,
    });
    const [helpdesk] = await db
      .insert(helpdeskConnection)
      .values({
        workspaceId: orgId,
        provider: "zendesk",
        accountId: `acme-${RUN_ID}`,
        credentialsEncrypted: `${SECRET}-helpdesk`,
      })
      .returning();
    await db.insert(helpdeskTicket).values({
      workspaceId: orgId,
      connectionId: helpdesk!.id,
      conversationId,
      externalTicketId: `ticket-${RUN_ID}`,
    });

    const result = await buildWorkspaceExport(orgId);
    const raw = JSON.stringify(result.file);
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain(`"credentialsEncrypted"`);

    expect(result.file.missions).toEqual([
      expect.objectContaining({
        id: createdMission!.id,
        name: `mission-${RUN_ID}`,
        goal: "books a visit",
        openingText: `opening-${RUN_ID}`,
      }),
    ]);
    expect(result.file.missionContacts).toEqual([
      expect.objectContaining({
        missionId: createdMission!.id,
        contactId,
        draftText: `draft-${RUN_ID}`,
      }),
    ]);
    expect(result.file.campaigns).toEqual([
      expect.objectContaining({
        id: campaign!.id,
        name: `campaign-${RUN_ID}`,
        templateName: "promo",
      }),
    ]);
    expect(result.file.campaignRecipients).toEqual([
      expect.objectContaining({
        campaignId: campaign!.id,
        contactId,
        status: "skipped",
        skipReason: "contact_opted_out",
      }),
    ]);
    expect(result.file.messageTranslations).toEqual([
      expect.objectContaining({
        messageId: messageIds[0],
        language: "en",
        content: `translated-${RUN_ID}`,
      }),
    ]);
    expect(result.file.conversationAnalyses).toEqual([
      expect.objectContaining({
        conversationId,
        intent: `intent-${RUN_ID}`,
        topic: "pricing",
        needsFollowUp: true,
      }),
    ]);
    expect(result.file.helpdeskTickets).toEqual([
      expect.objectContaining({
        conversationId,
        provider: "zendesk",
        externalTicketId: `ticket-${RUN_ID}`,
      }),
    ]);
    expect(result.truncated).toEqual([]);

    const cut = await buildWorkspaceExport(orgId, {
      limits: { missionContacts: 0 },
    });
    expect(cut.file.missionContacts).toEqual([]);
    expect(cut.truncated).toEqual(["missionContacts"]);
  });

  it("is rate-limited per workspace", async () => {
    let status = 200;
    for (let i = 0; i < 6 && status === 200; i += 1) {
      status = (await call(owner, "POST", exportPath())).status;
    }
    expect(status).toBe(429);
  });
});
