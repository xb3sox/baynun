/**
 * Issue #1101: deleting a contact, a chat or an agent never lowers the
 * month's WhatsApp fees, on the billing page and in the admin margin report.
 * Migration 0120 keeps the counts of what is deleted.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  channelConnection,
  contact,
  conversation,
  message,
  organization,
  user,
  whatsappEventSend,
  whatsappSendJob,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { marginConfigFromEnv } from "../modules/admin/margins/calc";
import { getMarginReport } from "../modules/admin/margins/queries";
import { getWorkspaceWhatsAppFees } from "../modules/billing/whatsapp-fees";
import { sweepExpiredConversations } from "../modules/privacy/retention";
import { eraseEventSends } from "../modules/whatsapp/event-templates";
import { deleteTemplate, updateTemplate } from "../modules/whatsapp/templates";

vi.mock("@workspace/storage/server", async (original) => ({
  ...(await original<object>()),
  listObjects: async () => ({ paths: [] }),
  deleteObject: async () => undefined,
}));

const ORIGIN = "http://localhost:3000";
const RUN_ID = crypto.randomUUID().slice(0, 8);
/** Months no other row is in: fees are read at a fixed time. */
const JUNE = new Date("2032-06-10T08:00:00.000Z");
const MAY = new Date("2032-05-20T08:00:00.000Z");
const RATES = {
  WHATSAPP_FEES_PASS_THROUGH: "true",
  WHATSAPP_TEMPLATE_FEES_USD: "utility=0.1,marketing=0.4",
  BILLING_SAR_PER_USD: "4",
};
/** Three utility templates: 3 x 0.1 USD x 4 = 1.20 SAR. */
const THREE_UTILITY = {
  page: { messages: 3, amount: 120, currency: "sar" },
  report: { messages: 3, usd: 0.3 },
};
const orgIds: string[] = [];
let cookie = "";
let userId = "";

const call = (method: string, path: string, body?: unknown) =>
  appRouter.request(`${ORIGIN}${path}`, {
    method,
    headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

interface Workspace {
  id: string;
  agentId: string;
  connectionId: string;
  templateId: string;
}

async function createWorkspace(): Promise<Workspace> {
  const slug = `wafee-${RUN_ID}-${orgIds.length}`;
  const res = await call("POST", "/api/auth/organization/create", {
    name: slug,
    slug,
  });
  expect(res.status).toBe(200);
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  const [bot] = await db
    .insert(agent)
    .values({ workspaceId: id, name: "Bot", slug: `b-${crypto.randomUUID()}` })
    .returning({ id: agent.id });
  const [connection] = await db
    .insert(channelConnection)
    .values({
      workspaceId: id,
      agentId: bot!.id,
      phoneNumberId: `pn-${id}`,
      sandbox: true,
    })
    .returning({ id: channelConnection.id });
  const [template] = await db
    .insert(whatsappTemplate)
    .values({
      workspaceId: id,
      connectionId: connection!.id,
      name: "order_update",
      languageCode: "ar",
      category: "utility",
      bodyText: "Order {{1}}",
      variableCount: 1,
    })
    .returning({ id: whatsappTemplate.id });
  return {
    id,
    agentId: bot!.id,
    connectionId: connection!.id,
    templateId: template!.id,
  };
}

async function createChat(
  ws: Workspace,
  values: Partial<typeof conversation.$inferInsert> = {},
) {
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId: ws.id,
      agentId: ws.agentId,
      visitorId: `v-${crypto.randomUUID()}`,
      channel: "whatsapp",
      ...values,
    })
    .returning({ id: conversation.id });
  return row!.id;
}

const createContact = async (ws: Workspace) => {
  const [row] = await db
    .insert(contact)
    .values({ workspaceId: ws.id, name: "Sara", phone: "+966500000123" })
    .returning({ id: contact.id });
  return row!.id;
};

/** A template message as the outbox stores it. */
const templateMessage = (
  ws: Workspace,
  conversationId: string,
  values: Partial<typeof message.$inferInsert> = {},
  payload: Record<string, unknown> = { category: "utility" },
) => ({
  conversationId,
  senderType: "human" as const,
  content: "Order 1 for Sara",
  deliveryStatus: "delivered" as const,
  metadata: {
    whatsappTemplate: {
      templateId: ws.templateId,
      name: "order_update",
      languageCode: "ar",
      parameters: ["Sara"],
      ...payload,
    },
  },
  createdAt: JUNE,
  ...values,
});

const sendThree = async (ws: Workspace, conversationId: string) =>
  db.insert(message).values([
    templateMessage(ws, conversationId),
    templateMessage(ws, conversationId, { deliveryStatus: "read" }),
    templateMessage(ws, conversationId, { senderType: "agent" }),
    // Never charged: not delivered yet, refused, a free reply.
    templateMessage(ws, conversationId, { deliveryStatus: "sent" }),
    templateMessage(ws, conversationId, { deliveryStatus: "failed" }),
    templateMessage(ws, conversationId, { metadata: {} }),
  ]);

/** What the billing page and the admin margin report show for the month. */
const feesOf = async (workspaceId: string, at = JUNE) => {
  const report = await getMarginReport(
    at.toISOString().slice(0, 7),
    marginConfigFromEnv(RATES),
  );
  const row = report.rows.find((entry) => entry.workspaceId === workspaceId);
  return {
    page: await getWorkspaceWhatsAppFees(workspaceId, {
      now: at,
      source: RATES,
    }),
    report: {
      messages: row?.whatsappMessages ?? 0,
      usd: row?.whatsappFeesUsd ?? 0,
    },
  };
};

beforeAll(async () => {
  const email = `wafee-${RUN_ID}@example.com`;
  const password = "TestPassword123!";
  const signUp = await auth.api.signUpEmail({
    body: { email, password, name: "Owner" },
  });
  userId = signUp.user.id;
  await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId));
  const res = await call("POST", "/api/auth/sign-in/email", {
    email,
    password,
  });
  cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
}, 60_000);

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, orgIds));
  await db.delete(user).where(eq(user.id, userId));
});

describe("Issue #1101: WhatsApp fees survive deletes", () => {
  it("shows the same fee after the contact is erased, and keeps no personal data", async () => {
    const ws = await createWorkspace();
    const contactId = await createContact(ws);
    await sendThree(ws, await createChat(ws, { contactId }));
    expect(await feesOf(ws.id)).toEqual(THREE_UTILITY);

    const res = await call(
      "POST",
      `/api/organizations/${ws.id}/privacy/contacts/${contactId}/erase`,
      { confirm: contactId },
    );
    expect(res.status).toBe(200);
    expect(await feesOf(ws.id)).toEqual(THREE_UTILITY);

    const kept = await db.execute(
      sql`select * from deleted_template_send where workspace_id = ${ws.id}`,
    );
    expect(kept).toEqual([
      {
        id: expect.any(String),
        workspace_id: ws.id,
        period: "2032-06",
        category: "utility",
        count: 3,
      },
    ]);
  });

  it("keeps the rate, not only the count, when the agent and its templates go", async () => {
    const ws = await createWorkspace();
    await sendThree(ws, await createChat(ws));
    const res = await call(
      "DELETE",
      `/api/organizations/${ws.id}/agents/${ws.agentId}`,
    );
    expect(res.status).toBe(200);
    expect(await feesOf(ws.id)).toEqual(THREE_UTILITY);
  });

  it("keeps the rate a message was sent at when its template changes or goes", async () => {
    const ws = await createWorkspace();
    await sendThree(ws, await createChat(ws));
    const actor = { workspaceId: ws.id, userId };
    await updateTemplate(actor, ws.connectionId, ws.templateId, {
      category: "marketing",
    });
    expect(await feesOf(ws.id)).toEqual(THREE_UTILITY);
    await deleteTemplate(actor, ws.connectionId, ws.templateId);
    expect(await feesOf(ws.id)).toEqual(THREE_UTILITY);
  });

  it("counts each message once while chats go one by one", async () => {
    const ws = await createWorkspace();
    const first = await createChat(ws);
    const second = await createChat(ws);
    // Stored before the category was: read from the template.
    await db
      .insert(message)
      .values([
        templateMessage(ws, first, {}, {}),
        templateMessage(ws, first),
        templateMessage(ws, second),
      ]);
    expect(await feesOf(ws.id)).toEqual(THREE_UTILITY);
    await db.delete(conversation).where(eq(conversation.id, first));
    expect(await feesOf(ws.id)).toEqual(THREE_UTILITY);
    await db.delete(conversation).where(eq(conversation.id, second));
    expect(await feesOf(ws.id)).toEqual(THREE_UTILITY);
  });

  it("keeps the fee of a receipt that is being stored while the chat goes", async () => {
    const ws = await createWorkspace();
    const chat = await createChat(ws);
    await db
      .insert(message)
      .values([templateMessage(ws, chat), templateMessage(ws, chat)]);
    const [sent] = await db
      .insert(message)
      .values(templateMessage(ws, chat, { deliveryStatus: "sent" }))
      .returning({ id: message.id });
    await db
      .insert(whatsappSendJob)
      .values({ workspaceId: ws.id, messageId: sent!.id, status: "done" });

    let failure: Promise<unknown> = Promise.resolve();
    await db.transaction(async (receipt) => {
      // As the receipt handler does: its send job first, then the message.
      await receipt
        .select({ id: whatsappSendJob.id })
        .from(whatsappSendJob)
        .where(eq(whatsappSendJob.messageId, sent!.id))
        .for("update");
      const [self] = await receipt.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
      );
      failure = db
        .delete(conversation)
        .where(eq(conversation.id, chat))
        .then(
          () => null,
          (error: unknown) => error,
        );
      // The delete has begun and waits for this receipt.
      await vi.waitFor(async () => {
        const waiting = await db.execute(
          sql`select 1 from pg_stat_activity where ${self!.pid} = any(pg_blocking_pids(pid))`,
        );
        expect(waiting).toHaveLength(1);
      }, 5000);
      await receipt
        .update(message)
        .set({ deliveryStatus: "delivered" })
        .where(eq(message.id, sent!.id));
    });
    expect(await failure).toBeNull();
    expect(await feesOf(ws.id)).toEqual(THREE_UTILITY);
  });

  it("keeps a store event's message that is erased on its own", async () => {
    const ws = await createWorkspace();
    const chat = await createChat(ws);
    await sendThree(ws, chat);
    const [sent] = await db
      .select({ id: message.id })
      .from(message)
      .where(
        and(eq(message.conversationId, chat), eq(message.senderType, "agent")),
      );
    const eventKey = `fee:${crypto.randomUUID()}`;
    await db.insert(whatsappEventSend).values({
      workspaceId: ws.id,
      event: "order_created",
      eventKey,
      status: "queued",
      messageId: sent!.id,
    });
    await eraseEventSends(
      { eventKeys: [eventKey] },
      {
        action: "integration.shopify_data_erased",
        resourceType: "integration",
        resourceId: "shop",
        diff: {},
      },
    );
    expect(await feesOf(ws.id)).toEqual(THREE_UTILITY);
    await db.delete(conversation).where(eq(conversation.id, chat));
    expect(await feesOf(ws.id)).toEqual(THREE_UTILITY);
  });

  it("keeps each month's fee when the retention sweep runs", async () => {
    const ws = await createWorkspace();
    await db
      .update(organization)
      .set({ conversationRetentionDays: 90 })
      .where(eq(organization.id, ws.id));
    const chat = await createChat(ws, { createdAt: MAY, lastMessageAt: JUNE });
    await db.insert(message).values([
      templateMessage(ws, chat, {
        createdAt: new Date("2032-05-31T23:59:59.999Z"),
      }),
      templateMessage(ws, chat, {
        createdAt: new Date("2032-06-01T00:00:00.000Z"),
      }),
      templateMessage(ws, chat),
    ]);
    const may = await feesOf(ws.id, MAY);
    const june = await feesOf(ws.id);
    expect([may.page?.messages, june.page?.messages]).toEqual([1, 2]);

    const swept = await sweepExpiredConversations({
      workspaceId: ws.id,
      now: new Date("2032-10-01T00:00:00.000Z"),
    });
    expect(swept.deleted).toBe(1);
    expect(await feesOf(ws.id, MAY)).toEqual(may);
    expect(await feesOf(ws.id)).toEqual(june);
  });

  it("never touches another workspace, and goes with its own", async () => {
    const ws = await createWorkspace();
    const other = await createWorkspace();
    await sendThree(ws, await createChat(ws));
    await sendThree(other, await createChat(other));
    await db.delete(conversation).where(eq(conversation.workspaceId, ws.id));
    expect(await feesOf(other.id)).toEqual(THREE_UTILITY);

    await db.delete(organization).where(eq(organization.id, ws.id));
    expect(await feesOf(other.id)).toEqual(THREE_UTILITY);
    expect(
      await db.execute(
        sql`select 1 from deleted_template_send where workspace_id = ${ws.id}`,
      ),
    ).toEqual([]);
  });
});
