/**
 * Issue #53: built-in inbox data layer (contact, label, conversation_label,
 * canned_response, notification + conversation/message inbox columns).
 * Proves the migration's tables exist and accept rows, tenant columns are
 * NOT NULL, uniques are per-workspace, cross-workspace links are rejected,
 * internal messages stay off visitor reads, and FK delete behaviour holds.
 */
import { afterAll, describe, expect, it } from "vitest";

import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  cannedResponse,
  contact,
  conversation,
  conversationLabel,
  label,
  message,
  notification,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  executeConversationEscalation,
  getEnrichedConversationMessages,
  loadStoredChatHistory,
} from "../modules/chat/service";

import type {
  EscalationHandoffInput,
  IEscalationProvider,
} from "../modules/core/contracts/escalation-provider";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const ORG_A = `i53-org-a-${RUN_ID}`;
const ORG_B = `i53-org-b-${RUN_ID}`;
const USER_ID = `i53-usr-${RUN_ID}`;
const PHONE = `+9665${RUN_ID.replace(/\D/g, "0").padEnd(8, "0")}`;

const NEW_TABLES = [
  "contact",
  "label",
  "conversation_label",
  "canned_response",
  "notification",
] as const;

/** Asserts a Postgres error with the given SQLSTATE and constraint name. */
async function expectPgError(
  query: PromiseLike<unknown>,
  code: "23503" | "23505",
  constraint: string,
) {
  const error: unknown = await Promise.resolve(query).then(
    () => null,
    (e: unknown) => e,
  );
  const cause = (error as { cause?: Record<string, unknown> } | null)?.cause;
  expect({
    code: cause?.code,
    constraint: cause?.constraint_name,
  }).toEqual({ code, constraint });
}

async function seedWorkspace(orgId: string) {
  await db.insert(organization).values({
    id: orgId,
    name: `I53 ${orgId}`,
    slug: orgId,
    createdAt: new Date(),
  });
  const [createdAgent] = await db
    .insert(agent)
    .values({ workspaceId: orgId, name: "Inbox Agent", slug: "inbox-agent" })
    .returning();
  return createdAgent!.id;
}

describe("Issue #53: inbox schema", () => {
  afterAll(async () => {
    await db
      .delete(organization)
      .where(inArray(organization.id, [ORG_A, ORG_B]));
    await db.delete(user).where(eq(user.id, USER_ID));
  });

  it("every new table has a NOT NULL workspace_id", async () => {
    const rows = await db.execute<{ table_name: string; is_nullable: string }>(
      sql`select table_name, is_nullable from information_schema.columns
          where table_schema = 'public' and column_name = 'workspace_id'
          and table_name in (${sql.join(
            NEW_TABLES.map((t) => sql`${t}`),
            sql`, `,
          )})`,
    );
    const byTable = Object.fromEntries(
      [...rows].map((r) => [r.table_name, r.is_nullable]),
    );
    expect(byTable).toEqual(
      Object.fromEntries(NEW_TABLES.map((t) => [t, "NO"])),
    );
  });

  it("accepts inbox rows, scopes uniques per workspace, cascades on workspace delete", async () => {
    await db.insert(user).values({
      id: USER_ID,
      name: "I53 Staff",
      email: `i53-${RUN_ID}@example.com`,
      emailVerified: true,
    });
    const agentA = await seedWorkspace(ORG_A);
    await seedWorkspace(ORG_B);

    // Contact: unique (workspace, phone) — same phone allowed in another workspace.
    const [contactA] = await db
      .insert(contact)
      .values({ workspaceId: ORG_A, phone: PHONE, channel: "whatsapp" })
      .returning();
    await expectPgError(
      db.insert(contact).values({ workspaceId: ORG_A, phone: PHONE }),
      "23505",
      "contact_workspace_phone_idx",
    );
    const [contactB] = await db
      .insert(contact)
      .values({ workspaceId: ORG_B, phone: PHONE })
      .returning();
    // NULL phones (widget visitors) do not collide.
    await db.insert(contact).values([
      { workspaceId: ORG_A, visitorId: "v-1" },
      { workspaceId: ORG_A, visitorId: "v-2" },
    ]);
    const lookup = await db
      .select({ id: contact.id })
      .from(contact)
      .where(and(eq(contact.workspaceId, ORG_A), eq(contact.phone, PHONE)));
    expect(lookup).toEqual([{ id: contactA!.id }]);

    // Conversation inbox columns: defaults + human handling fields.
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: ORG_A,
        agentId: agentA,
        visitorId: "v-1",
        channel: "whatsapp",
        status: "human_handling",
        handlingMode: "human",
        assignedUserId: USER_ID,
        contactId: contactA!.id,
        unreadCount: 2,
      })
      .returning();
    expect(conv).toMatchObject({
      priority: "normal",
      pinned: false,
      handlingMode: "human",
    });
    expect(conv!.lastMessageAt).toBeInstanceOf(Date);

    // Message: staff note + system rows, provider id is unique.
    const wamid = `wamid.${RUN_ID}`;
    await db.insert(message).values([
      {
        conversationId: conv!.id,
        senderType: "visitor",
        content: "hi",
        providerMessageId: wamid,
      },
      {
        conversationId: conv!.id,
        senderType: "note",
        senderRef: USER_ID,
        content: "internal",
      },
      { conversationId: conv!.id, senderType: "system", content: "handoff" },
    ]);
    await expectPgError(
      db.insert(message).values({
        conversationId: conv!.id,
        senderType: "visitor",
        content: "retry",
        providerMessageId: wamid,
      }),
      "23505",
      "message_provider_message_id_idx",
    );
    const [staffMsg] = await db
      .select({ deliveryStatus: message.deliveryStatus })
      .from(message)
      .where(
        and(
          eq(message.conversationId, conv!.id),
          eq(message.senderType, "note"),
        ),
      );
    expect(staffMsg?.deliveryStatus).toBe("sent");

    // Label: unique name per workspace, reusable across workspaces.
    const [labelA] = await db
      .insert(label)
      .values({ workspaceId: ORG_A, name: "VIP" })
      .returning();
    expect(labelA?.color).toBe("primary");
    await expectPgError(
      db.insert(label).values({ workspaceId: ORG_A, name: "VIP" }),
      "23505",
      "label_workspace_name_idx",
    );
    const [labelB] = await db
      .insert(label)
      .values({ workspaceId: ORG_B, name: "VIP" })
      .returning();
    await db.insert(conversationLabel).values({
      workspaceId: ORG_A,
      conversationId: conv!.id,
      labelId: labelA!.id,
    });
    await expectPgError(
      db.insert(conversationLabel).values({
        workspaceId: ORG_A,
        conversationId: conv!.id,
        labelId: labelA!.id,
      }),
      "23505",
      "conversation_label_conversation_id_label_id_pk",
    );

    // Tenant-qualified FKs: no join row or contact link may cross workspaces.
    await expectPgError(
      db.insert(conversationLabel).values({
        workspaceId: ORG_A,
        conversationId: conv!.id,
        labelId: labelB!.id,
      }),
      "23503",
      "conversation_label_label_workspace_fk",
    );
    await expectPgError(
      db.insert(conversationLabel).values({
        workspaceId: ORG_B,
        conversationId: conv!.id,
        labelId: labelB!.id,
      }),
      "23503",
      "conversation_label_conversation_workspace_fk",
    );
    await expectPgError(
      db
        .update(conversation)
        .set({ contactId: contactB!.id })
        .where(eq(conversation.id, conv!.id)),
      "23503",
      "conversation_contact_workspace_fk",
    );

    // Internal note/system rows never reach visitor-facing message reads.
    const visible = await getEnrichedConversationMessages({
      conversationId: conv!.id,
      workspaceId: ORG_A,
    });
    expect(visible.map((m) => m.senderType)).toEqual(["visitor"]);

    await db
      .insert(cannedResponse)
      .values({ workspaceId: ORG_A, title: "Hours", body: "We open at 9." });
    await db.insert(notification).values({
      workspaceId: ORG_A,
      type: "escalation",
      title: "Visitor asked for a human",
      resourceRef: conv!.id,
    });

    // Deleting a contact keeps the conversation and clears the link.
    await db.delete(contact).where(eq(contact.id, contactA!.id));
    const [afterContact] = await db
      .select({ contactId: conversation.contactId })
      .from(conversation)
      .where(eq(conversation.id, conv!.id));
    expect(afterContact?.contactId).toBeNull();

    // Deleting a label removes only its join rows.
    await db.delete(label).where(eq(label.id, labelA!.id));
    const joins = await db
      .select()
      .from(conversationLabel)
      .where(eq(conversationLabel.conversationId, conv!.id));
    expect(joins).toHaveLength(0);

    // Workspace delete cascades every inbox table; the other workspace survives.
    await db.delete(organization).where(eq(organization.id, ORG_A));
    const counts = await db.execute<{ t: string; n: number }>(sql`
      select 'contact' as t, count(*)::int as n from contact where workspace_id = ${ORG_A}
      union all select 'label', count(*)::int from label where workspace_id = ${ORG_A}
      union all select 'conversation_label', count(*)::int from conversation_label where workspace_id = ${ORG_A}
      union all select 'canned_response', count(*)::int from canned_response where workspace_id = ${ORG_A}
      union all select 'notification', count(*)::int from notification where workspace_id = ${ORG_A}
      union all select 'conversation', count(*)::int from conversation where workspace_id = ${ORG_A}
      union all select 'message', count(*)::int from message where conversation_id = ${conv!.id}
    `);
    expect(Object.fromEntries([...counts].map((r) => [r.t, r.n]))).toEqual({
      contact: 0,
      label: 0,
      conversation_label: 0,
      canned_response: 0,
      notification: 0,
      conversation: 0,
      message: 0,
    });
    const survivors = await db
      .select({ id: contact.id })
      .from(contact)
      .where(eq(contact.workspaceId, ORG_B));
    expect(survivors).toHaveLength(1);
  });

  it("keeps stored quota-exceeded notices out of model history", async () => {
    const [agentB] = await db
      .select({ id: agent.id })
      .from(agent)
      .where(eq(agent.workspaceId, ORG_B));
    const [conv] = await db
      .insert(conversation)
      .values({ workspaceId: ORG_B, agentId: agentB!.id, visitorId: "v-q" })
      .returning();
    const base = Date.now() - 60_000;
    await db.insert(message).values([
      {
        conversationId: conv!.id,
        senderType: "visitor",
        content: "hi",
        createdAt: new Date(base),
      },
      {
        conversationId: conv!.id,
        senderType: "agent",
        content: "Monthly message limit reached",
        metadata: { quotaExceeded: true },
        createdAt: new Date(base + 1000),
      },
      {
        conversationId: conv!.id,
        senderType: "agent",
        content: "real answer",
        createdAt: new Date(base + 2000),
      },
    ]);

    expect(await loadStoredChatHistory(conv!.id)).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "real answer" },
    ]);
  });

  it("keeps note/system rows out of model history and the Chatwoot transcript", async () => {
    const [agentB] = await db
      .select({ id: agent.id })
      .from(agent)
      .where(eq(agent.workspaceId, ORG_B));
    const [conv] = await db
      .insert(conversation)
      .values({ workspaceId: ORG_B, agentId: agentB!.id, visitorId: "v-h" })
      .returning();
    const base = Date.now() - 60_000;
    // 22 visible turns, then the 6 newest rows are internal: a missing (or
    // post-slice) filter would leak into the 20-turn model window and the
    // transcript's 5-row window.
    const VISIBLE = 22;
    const visible = Array.from({ length: VISIBLE }, (_, i) => ({
      conversationId: conv!.id,
      senderType: i % 2 === 0 ? ("visitor" as const) : ("agent" as const),
      content: `turn ${i}`,
      createdAt: new Date(base + i * 1000),
    }));
    await db.insert(message).values([
      ...visible,
      ...Array.from({ length: 6 }, (_, i) => ({
        conversationId: conv!.id,
        senderType: i % 2 === 0 ? ("note" as const) : ("system" as const),
        content: `internal ${i}`,
        createdAt: new Date(base + (VISIBLE + i) * 1000),
      })),
    ]);

    expect(await loadStoredChatHistory(conv!.id)).toEqual(
      visible.slice(-20).map((m) => ({
        role: m.senderType === "visitor" ? "user" : "assistant",
        content: m.content,
      })),
    );

    const staffView = await getEnrichedConversationMessages({
      conversationId: conv!.id,
      workspaceId: ORG_B,
      includeInternal: true,
    });
    expect(staffView).toHaveLength(VISIBLE + 6);

    let handoff: EscalationHandoffInput | undefined;
    const fakeAdapter: IEscalationProvider = {
      checkAvailability: async () => ({ available: true, onlineAgents: 1 }),
      createHandoff: async (input) => {
        handoff = input;
        return {
          externalConversationId: `cw-${RUN_ID}`,
          inboxId: "inbox-1",
          status: "assigned",
          available: true,
        };
      },
      sendMessage: async () => {},
      verifyWebhookSignature: () => true,
    };
    await executeConversationEscalation({
      workspaceId: ORG_B,
      agentId: agentB!.id,
      conversationId: conv!.id,
      reason: "user_request",
      chatwootAdapter: fakeAdapter,
    });
    expect(handoff?.recentMessages.map((m) => m.content)).toEqual(
      visible.slice(-5).map((m) => m.content),
    );
  });

  it("deleting the assignee keeps the conversation unassigned", async () => {
    const agentB = await db
      .select({ id: agent.id })
      .from(agent)
      .where(eq(agent.workspaceId, ORG_B));
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: ORG_B,
        agentId: agentB[0]!.id,
        visitorId: "v-b",
        assignedUserId: USER_ID,
      })
      .returning();
    await db.delete(user).where(eq(user.id, USER_ID));
    const [row] = await db
      .select({ assignedUserId: conversation.assignedUserId })
      .from(conversation)
      .where(eq(conversation.id, conv!.id));
    expect(row).toEqual({ assignedUserId: null });
  });
});
