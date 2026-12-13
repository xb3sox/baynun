/**
 * Issue #518: merge conversations, child tickets and workspace-defined
 * statuses. Real HTTP calls through `appRouter` with Better Auth sessions;
 * every write is checked for tenancy (another workspace's ids are 404s and
 * change nothing; other workspaces' members are 403s) and for its audit
 * event. Merging never moves a message: each stays on its own conversation
 * (and so on its own channel), the target's thread just reads them all.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, asc, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  channelConnection,
  contact,
  conversation,
  customStatus,
  message,
  organization,
  user,
  whatsappSendJob,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { storeInboundMessage } from "../modules/whatsapp/service";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

interface StatusRef {
  id: string;
  name: string;
  color: string;
}

interface Detail {
  id: string;
  channel: string;
  status: string;
  handlingMode: string;
  title: string | null;
  unreadCount: number;
  parentConversationId: string | null;
  mergedIntoId: string | null;
  customStatus: StatusRef | null;
  contact: { id: string } | null;
  assignee: { id: string } | null;
  team: { id: string } | null;
  children: { id: string; title: string | null; status: string }[];
  mergedFrom: { id: string; channel: string }[];
}

interface ThreadMessage {
  id: string;
  conversationId: string;
  content: string;
  senderType: string;
  deliveryStatus: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `tickets-${label}-${RUN_ID}@example.com`;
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

/** Asserts a Postgres FK violation of the given constraint. */
async function expectFkViolation(
  query: PromiseLike<unknown>,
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
  }).toEqual({ code: "23503", constraint });
}

async function errorCode(res: Promise<Response>, status: number) {
  const body = await json<{ code?: string; error?: { code?: string } }>(
    res,
    status,
  );
  return body.code ?? body.error?.code;
}

async function createOrg(owner: Actor, slug: string): Promise<string> {
  const res = await call(owner, "POST", "/api/auth/organization/create", {
    name: slug,
    slug,
  });
  const { id } = await json<{ id: string }>(res, 200);
  orgIds.push(id);
  return id;
}

const inbox = (orgId: string) => `/api/organizations/${orgId}/inbox`;
const conv = (orgId: string, id: string) =>
  `${inbox(orgId)}/conversations/${id}`;

let owner: Actor;
let admin: Actor;
let staff: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentB: string;
let contactA: string;
let otherContactA: string;
let contactB: string;
let connectionA: string;
let connectionRowA: typeof channelConnection.$inferSelect;

async function seedConversation(
  workspaceId: string,
  values: Partial<typeof conversation.$inferInsert> = {},
) {
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId,
      agentId: workspaceId === orgA ? agentA : agentB,
      visitorId: `vis-${crypto.randomUUID().slice(0, 8)}`,
      channel: "widget",
      status: "human_handling",
      handlingMode: "human",
      contactId: workspaceId === orgA ? contactA : contactB,
      ...values,
    })
    .returning();
  return row!;
}

async function seedMessage(
  conversationId: string,
  content: string,
  values: Partial<typeof message.$inferInsert> = {},
) {
  const [row] = await db
    .insert(message)
    .values({ conversationId, senderType: "visitor", content, ...values })
    .returning();
  return row!;
}

const detail = (actor: Actor, orgId: string, id: string) =>
  json<{ conversation: Detail }>(call(actor, "GET", conv(orgId, id)), 200).then(
    (r) => r.conversation,
  );

const thread = (actor: Actor, orgId: string, id: string) =>
  json<{ messages: ThreadMessage[] }>(
    call(actor, "GET", `${conv(orgId, id)}/messages`),
    200,
  ).then((r) => r.messages);

async function readRow(id: string) {
  const [row] = await db
    .select()
    .from(conversation)
    .where(eq(conversation.id, id));
  return row!;
}

async function auditActions(workspaceId: string, resourceId: string) {
  const rows = await db
    .select({ action: auditEvent.action, diff: auditEvent.diff })
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, workspaceId),
        eq(auditEvent.resourceId, resourceId),
      ),
    )
    .orderBy(asc(auditEvent.sequenceNumber));
  return rows;
}

describe("Issue #518: merge, child tickets and custom statuses", () => {
  beforeAll(async () => {
    [owner, admin, staff, ownerB] = await Promise.all([
      signIn("owner"),
      signIn("admin"),
      signIn("staff"),
      signIn("owner-b"),
    ]);
    orgA = await createOrg(owner, `tickets-a-${RUN_ID}`);
    orgB = await createOrg(ownerB, `tickets-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: admin.id, organizationId: orgA, role: "admin" },
    });
    await auth.api.addMember({
      body: { userId: staff.id, organizationId: orgA, role: "member" },
    });
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: `tickets-a-${RUN_ID}` },
        { workspaceId: orgB, name: "B", slug: `tickets-b-${RUN_ID}` },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentB = agents[1]!.id;
    const contacts = await db
      .insert(contact)
      .values([
        { workspaceId: orgA, name: "Sara", phone: `+9665${RUN_ID}1` },
        { workspaceId: orgA, name: "Omar", phone: `+9665${RUN_ID}2` },
        { workspaceId: orgB, name: "Huda", phone: `+9665${RUN_ID}3` },
      ])
      .returning();
    contactA = contacts[0]!.id;
    otherContactA = contacts[1]!.id;
    contactB = contacts[2]!.id;
    const [connection] = await db
      .insert(channelConnection)
      .values({
        workspaceId: orgA,
        agentId: agentA,
        phoneNumberId: `pn-${RUN_ID}`,
        sandbox: true,
      })
      .returning();
    connectionA = connection!.id;
    connectionRowA = connection!;
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  describe("custom statuses", () => {
    it("admins define statuses; members list and use them", async () => {
      const created = await json<{ customStatus: StatusRef }>(
        call(admin, "POST", `${inbox(orgA)}/custom-statuses`, {
          name: "Awaiting payment",
          color: "warning",
        }),
        201,
      );
      expect(created.customStatus).toMatchObject({
        name: "Awaiting payment",
        color: "warning",
      });
      await json(
        call(owner, "POST", `${inbox(orgA)}/custom-statuses`, {
          name: "On hold",
        }),
        201,
      );
      // Members use statuses but do not define them.
      expect(
        (
          await call(staff, "POST", `${inbox(orgA)}/custom-statuses`, {
            name: "Rogue",
          })
        ).status,
      ).toBe(403);
      // One name per workspace.
      expect(
        await errorCode(
          call(admin, "POST", `${inbox(orgA)}/custom-statuses`, {
            name: "Awaiting payment",
          }),
          409,
        ),
      ).toBe("custom_status.name_conflict");

      const listed = await json<{ customStatuses: StatusRef[] }>(
        call(staff, "GET", `${inbox(orgA)}/custom-statuses`),
        200,
      );
      expect(listed.customStatuses.map((s) => s.name)).toEqual([
        "Awaiting payment",
        "On hold",
      ]);
      const audit = await auditActions(orgA, created.customStatus.id);
      expect(audit.map((a) => a.action)).toEqual(["custom_status.create"]);
    });

    it("sets, filters by and clears a conversation's status", async () => {
      const { customStatus: awaiting } = await json<{
        customStatus: StatusRef;
      }>(
        call(admin, "POST", `${inbox(orgA)}/custom-statuses`, {
          name: "Supplier",
        }),
        201,
      );
      const tagged = await seedConversation(orgA);
      const untagged = await seedConversation(orgA);

      const set = await json<{ conversation: Detail }>(
        call(staff, "PUT", `${conv(orgA, tagged.id)}/custom-status`, {
          customStatusId: awaiting.id,
        }),
        200,
      );
      expect(set.conversation.customStatus).toEqual(awaiting);
      // The handoff status is untouched: custom statuses sit beside it.
      expect(set.conversation.status).toBe("human_handling");

      const filtered = await json<{ conversations: { id: string }[] }>(
        call(
          staff,
          "GET",
          `${inbox(orgA)}/conversations?customStatusId=${awaiting.id}`,
        ),
        200,
      );
      expect(filtered.conversations.map((c) => c.id)).toEqual([tagged.id]);
      expect(filtered.conversations.map((c) => c.id)).not.toContain(
        untagged.id,
      );

      expect(
        (await auditActions(orgA, tagged.id)).map((a) => [a.action, a.diff]),
      ).toEqual([
        ["conversation.custom_status", { from: null, to: awaiting.id }],
      ]);

      const cleared = await json<{ conversation: Detail }>(
        call(staff, "PUT", `${conv(orgA, tagged.id)}/custom-status`, {
          customStatusId: null,
        }),
        200,
      );
      expect(cleared.conversation.customStatus).toBeNull();
    });

    it("renames, and deleting a status clears it from conversations", async () => {
      const { customStatus: status } = await json<{
        customStatus: StatusRef;
      }>(
        call(admin, "POST", `${inbox(orgA)}/custom-statuses`, {
          name: "Temp",
        }),
        201,
      );
      const row = await seedConversation(orgA, { customStatusId: status.id });
      const renamed = await json<{ customStatus: StatusRef }>(
        call(admin, "PATCH", `${inbox(orgA)}/custom-statuses/${status.id}`, {
          name: "Temporary",
          color: "chart-2",
        }),
        200,
      );
      expect(renamed.customStatus).toMatchObject({
        name: "Temporary",
        color: "chart-2",
      });
      expect(
        (
          await call(
            staff,
            "DELETE",
            `${inbox(orgA)}/custom-statuses/${status.id}`,
          )
        ).status,
      ).toBe(403);
      await json(
        call(admin, "DELETE", `${inbox(orgA)}/custom-statuses/${status.id}`),
        200,
      );
      expect((await readRow(row.id)).customStatusId).toBeNull();
      expect(
        (await auditActions(orgA, status.id)).map((a) => a.action),
      ).toEqual([
        "custom_status.create",
        "custom_status.update",
        "custom_status.delete",
      ]);
    });

    it("keeps statuses inside their workspace", async () => {
      const { customStatus: statusB } = await json<{
        customStatus: StatusRef;
      }>(
        call(ownerB, "POST", `${inbox(orgB)}/custom-statuses`, {
          name: "B only",
        }),
        201,
      );
      const rowA = await seedConversation(orgA);

      // B's status on A's conversation: not found, nothing set.
      expect(
        await errorCode(
          call(staff, "PUT", `${conv(orgA, rowA.id)}/custom-status`, {
            customStatusId: statusB.id,
          }),
          404,
        ),
      ).toBe("error.not_found");
      expect((await readRow(rowA.id)).customStatusId).toBeNull();
      // B's status through A's URL: not found, unchanged.
      expect(
        (
          await call(
            admin,
            "PATCH",
            `${inbox(orgA)}/custom-statuses/${statusB.id}`,
            { name: "Hijacked" },
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await call(
            admin,
            "DELETE",
            `${inbox(orgA)}/custom-statuses/${statusB.id}`,
          )
        ).status,
      ).toBe(404);
      const [kept] = await db
        .select()
        .from(customStatus)
        .where(eq(customStatus.id, statusB.id));
      expect(kept).toMatchObject({ name: "B only", workspaceId: orgB });
      // Filtering A by B's status finds nothing.
      const filtered = await json<{ conversations: unknown[] }>(
        call(
          staff,
          "GET",
          `${inbox(orgA)}/conversations?customStatusId=${statusB.id}`,
        ),
        200,
      );
      expect(filtered.conversations).toEqual([]);
      // Another workspace's owner cannot read or use A's statuses.
      expect(
        (await call(ownerB, "GET", `${inbox(orgA)}/custom-statuses`)).status,
      ).toBe(403);
      expect(
        (
          await call(ownerB, "PUT", `${conv(orgA, rowA.id)}/custom-status`, {
            customStatusId: statusB.id,
          })
        ).status,
      ).toBe(403);
      // The database refuses a cross-workspace status too.
      await expectFkViolation(
        db
          .update(conversation)
          .set({ customStatusId: statusB.id })
          .where(eq(conversation.id, rowA.id)),
        "conversation_custom_status_workspace_fk",
      );
    });
  });

  describe("child tickets", () => {
    it("creates a child ticket linked to its parent", async () => {
      const parent = await seedConversation(orgA, {
        title: "Order 1042",
        priority: "high",
      });
      const created = await json<{ conversation: Detail }>(
        call(staff, "POST", `${conv(orgA, parent.id)}/children`, {
          title: "Refund for order 1042",
          note: "Customer paid twice",
          assigneeId: admin.id,
        }),
        201,
      );
      const child = created.conversation;
      expect(child).toMatchObject({
        parentConversationId: parent.id,
        title: "Refund for order 1042",
        channel: "widget",
        status: "waiting",
        handlingMode: "human",
        contact: { id: contactA },
        assignee: { id: admin.id },
        mergedIntoId: null,
      });
      expect(child.id).not.toBe(parent.id);

      // The note is an internal note of the child; the parent gets nothing.
      const childThread = await thread(staff, orgA, child.id);
      expect(
        childThread.map((m) => [m.senderType, m.content, m.conversationId]),
      ).toEqual([["note", "Customer paid twice", child.id]]);
      expect(await thread(staff, orgA, parent.id)).toEqual([]);

      const parentDetail = await detail(staff, orgA, parent.id);
      expect(parentDetail.children).toEqual([
        expect.objectContaining({
          id: child.id,
          title: "Refund for order 1042",
          status: "waiting",
        }),
      ]);
      // The child never takes the customer's channel thread.
      const row = await readRow(child.id);
      expect(row.visitorId).not.toBe(parent.visitorId);
      expect(row.priority).toBe("high");

      expect(
        (await auditActions(orgA, parent.id)).map((a) => [a.action, a.diff]),
      ).toEqual([["conversation.child_add", { childId: child.id }]]);
      expect(
        (await auditActions(orgA, child.id)).map((a) => [a.action, a.diff]),
      ).toEqual([
        ["conversation.create", { parentConversationId: parent.id }],
        ["conversation.note", { messageId: childThread[0]!.id }],
      ]);
    });

    it("replies to the customer only from the parent", async () => {
      const parent = await seedConversation(orgA);
      const { conversation: child } = await json<{ conversation: Detail }>(
        call(staff, "POST", `${conv(orgA, parent.id)}/children`, {
          title: "Check stock",
        }),
        201,
      );
      expect(
        await errorCode(
          call(staff, "POST", `${conv(orgA, child.id)}/messages`, {
            content: "Hello",
          }),
          409,
        ),
      ).toBe("conversation.child_ticket");
      // Notes work on a child ticket.
      await json(
        call(staff, "POST", `${conv(orgA, child.id)}/notes`, {
          content: "Asked the warehouse",
        }),
        201,
      );
      // One level only: a child ticket has no children of its own.
      expect(
        await errorCode(
          call(staff, "POST", `${conv(orgA, child.id)}/children`, {
            title: "Grandchild",
          }),
          422,
        ),
      ).toBe("inbox.child_of_child");
    });

    it("keeps child tickets inside their workspace", async () => {
      const parentB = await seedConversation(orgB);
      const parentA = await seedConversation(orgA);
      const before = await db
        .select({ id: conversation.id })
        .from(conversation)
        .where(eq(conversation.parentConversationId, parentB.id));

      // B's conversation through A's URL: not found.
      expect(
        (
          await call(staff, "POST", `${conv(orgA, parentB.id)}/children`, {
            title: "Steal",
          })
        ).status,
      ).toBe(404);
      // B's member as the assignee: refused, nothing created.
      expect(
        await errorCode(
          call(staff, "POST", `${conv(orgA, parentA.id)}/children`, {
            title: "Wrong assignee",
            assigneeId: ownerB.id,
          }),
          422,
        ),
      ).toBe("inbox.invalid_assignee");
      expect((await detail(staff, orgA, parentA.id)).children).toEqual([]);
      // B's owner cannot create in A.
      expect(
        (
          await call(ownerB, "POST", `${conv(orgA, parentA.id)}/children`, {
            title: "Cross",
          })
        ).status,
      ).toBe(403);
      const after = await db
        .select({ id: conversation.id })
        .from(conversation)
        .where(eq(conversation.parentConversationId, parentB.id));
      expect(after).toEqual(before);
      // The database refuses a cross-workspace parent too.
      await expectFkViolation(
        seedConversation(orgA, { parentConversationId: parentB.id }),
        "conversation_parent_workspace_fk",
      );
    });
  });

  describe("merge", () => {
    it("combines two conversations of the same contact; channel delivery is unaffected", async () => {
      const target = await seedConversation(orgA, {
        channel: "widget",
        unreadCount: 1,
      });
      const source = await seedConversation(orgA, {
        channel: "whatsapp",
        visitorId: `wa:${connectionA}:${contactA}`,
        unreadCount: 2,
      });
      const t1 = await seedMessage(target.id, "Widget question", {
        createdAt: new Date(Date.now() - 50_000),
      });
      const s1 = await seedMessage(source.id, "WhatsApp question", {
        createdAt: new Date(Date.now() - 40_000),
      });
      // A staff reply still queued for WhatsApp when the merge happens.
      const pending = await seedMessage(source.id, "Queued reply", {
        senderType: "human",
        senderRef: staff.id,
        deliveryStatus: "pending",
        createdAt: new Date(Date.now() - 30_000),
      });
      const [job] = await db
        .insert(whatsappSendJob)
        .values({ workspaceId: orgA, messageId: pending.id })
        .returning();
      const s2 = await seedMessage(source.id, "Second WhatsApp message", {
        createdAt: new Date(Date.now() - 20_000),
      });

      const merged = await json<{ conversation: Detail }>(
        call(staff, "POST", `${conv(orgA, target.id)}/merge`, {
          sourceConversationId: source.id,
        }),
        200,
      );
      expect(merged.conversation).toMatchObject({
        id: target.id,
        channel: "widget",
        status: "human_handling",
        mergedIntoId: null,
        unreadCount: 3,
        mergedFrom: [{ id: source.id, channel: "whatsapp" }],
      });

      // History is combined, in time order, each message on its own
      // conversation.
      const messages = await thread(staff, orgA, target.id);
      const visible = messages.filter((m) => m.senderType !== "system");
      expect(visible.map((m) => [m.id, m.conversationId])).toEqual([
        [t1.id, target.id],
        [s1.id, source.id],
        [pending.id, source.id],
        [s2.id, source.id],
      ]);

      // The source is resolved and points at the target.
      const sourceRow = await readRow(source.id);
      expect(sourceRow).toMatchObject({
        status: "closed",
        mergedIntoId: target.id,
        unreadCount: 0,
        channel: "whatsapp",
        visitorId: `wa:${connectionA}:${contactA}`,
      });
      expect(sourceRow.mergedAt).toBeInstanceOf(Date);

      // Channel delivery is untouched: the queued WhatsApp reply and its job
      // stay as they were, on the WhatsApp conversation.
      const [pendingAfter] = await db
        .select()
        .from(message)
        .where(eq(message.id, pending.id));
      expect(pendingAfter).toMatchObject({
        conversationId: source.id,
        deliveryStatus: "pending",
      });
      const [jobAfter] = await db
        .select()
        .from(whatsappSendJob)
        .where(eq(whatsappSendJob.id, job!.id));
      expect(jobAfter).toMatchObject({
        status: "queued",
        messageId: pending.id,
      });
      // A staff reply on the target goes out on the target's own channel.
      const reply = await json<{ message: ThreadMessage }>(
        call(staff, "POST", `${conv(orgA, target.id)}/messages`, {
          content: "One thread now",
        }),
        201,
      );
      expect(reply.message).toMatchObject({
        conversationId: target.id,
        deliveryStatus: "sent",
      });

      // Read up to a message of the merged conversation.
      await json(
        call(staff, "POST", `${conv(orgA, target.id)}/read`, {
          throughMessageId: s2.id,
        }),
        200,
      );
      expect((await readRow(target.id)).unreadCount).toBe(0);

      // The export carries the combined history.
      const exported = await call(
        staff,
        "GET",
        `${conv(orgA, target.id)}/export?format=json`,
      );
      expect(exported.status).toBe(200);
      const file = (await exported.json()) as {
        messages: { id: string }[];
      };
      expect(file.messages.map((m) => m.id)).toEqual(
        expect.arrayContaining([t1.id, s1.id, pending.id, s2.id]),
      );

      // Recorded on both conversations.
      const targetAudit = await auditActions(orgA, target.id);
      expect(targetAudit.map((a) => [a.action, a.diff])).toContainEqual([
        "conversation.merge",
        { sourceConversationId: source.id, regroupedIds: [], childIds: [] },
      ]);
      const sourceAudit = await auditActions(orgA, source.id);
      expect(sourceAudit.map((a) => a.action)).toEqual([
        "conversation.close",
        "conversation.merged_into",
      ]);
    });

    it("checks a reply for collisions across the merged thread (#517)", async () => {
      const target = await seedConversation(orgA);
      const source = await seedConversation(orgA);
      await seedMessage(target.id, "Older question", {
        createdAt: new Date(Date.now() - 60_000),
      });
      await seedMessage(source.id, "Newer question", {
        createdAt: new Date(Date.now() - 50_000),
      });
      await json(
        call(staff, "POST", `${conv(orgA, target.id)}/merge`, {
          sourceConversationId: source.id,
        }),
        200,
      );
      // The newest message on screen belongs to the merged conversation.
      const seen = (await thread(staff, orgA, target.id)).at(-1)!;
      expect(seen.conversationId).toBe(source.id);
      await json(
        call(staff, "POST", `${conv(orgA, target.id)}/messages`, {
          content: "One thread now",
          seenThroughMessageId: seen.id,
        }),
        201,
      );
      // A teammate's reply on the merged conversation is a collision too.
      await seedMessage(source.id, "Teammate reply", {
        senderType: "human",
        senderRef: admin.id,
      });
      expect(
        await errorCode(
          call(staff, "POST", `${conv(orgA, target.id)}/messages`, {
            content: "Me too",
            seenThroughMessageId: seen.id,
          }),
          409,
        ),
      ).toBe("inbox.reply_collision");
    });

    it("regroups earlier merges and child tickets under the new target", async () => {
      const first = await seedConversation(orgA);
      const middle = await seedConversation(orgA);
      const last = await seedConversation(orgA);
      const m1 = await seedMessage(first.id, "From the first");
      await json(
        call(staff, "POST", `${conv(orgA, middle.id)}/merge`, {
          sourceConversationId: first.id,
        }),
        200,
      );
      const { conversation: child } = await json<{ conversation: Detail }>(
        call(staff, "POST", `${conv(orgA, middle.id)}/children`, {
          title: "Follow up",
        }),
        201,
      );
      const merged = await json<{ conversation: Detail }>(
        call(staff, "POST", `${conv(orgA, last.id)}/merge`, {
          sourceConversationId: middle.id,
        }),
        200,
      );
      expect(merged.conversation.mergedFrom.map((c) => c.id).sort()).toEqual(
        [first.id, middle.id].sort(),
      );
      expect(merged.conversation.children.map((c) => c.id)).toEqual([child.id]);
      expect((await readRow(first.id)).mergedIntoId).toBe(last.id);
      expect((await readRow(child.id)).parentConversationId).toBe(last.id);
      expect((await thread(staff, orgA, last.id)).map((m) => m.id)).toContain(
        m1.id,
      );
    });

    it("refuses merges that would mix people, threads or workspaces", async () => {
      const target = await seedConversation(orgA);
      const otherPerson = await seedConversation(orgA, {
        contactId: otherContactA,
      });
      const anonymous = await seedConversation(orgA, { contactId: null });
      const foreign = await seedConversation(orgB);
      const sibling = await seedConversation(orgA);

      // Offered candidates: the same contact's other conversations only.
      const candidates = await json<{ conversations: { id: string }[] }>(
        call(staff, "GET", `${conv(orgA, target.id)}/merge-candidates`),
        200,
      );
      const offered = candidates.conversations.map((c) => c.id);
      expect(offered).toContain(sibling.id);
      for (const id of [target.id, otherPerson.id, anonymous.id, foreign.id]) {
        expect(offered).not.toContain(id);
      }
      expect(
        (await call(staff, "GET", `${conv(orgA, foreign.id)}/merge-candidates`))
          .status,
      ).toBe(404);
      expect(
        (
          await json<{ conversations: unknown[] }>(
            call(staff, "GET", `${conv(orgA, anonymous.id)}/merge-candidates`),
            200,
          )
        ).conversations,
      ).toEqual([]);

      expect(
        await errorCode(
          call(staff, "POST", `${conv(orgA, target.id)}/merge`, {
            sourceConversationId: target.id,
          }),
          422,
        ),
      ).toBe("inbox.merge_self");
      expect(
        await errorCode(
          call(staff, "POST", `${conv(orgA, target.id)}/merge`, {
            sourceConversationId: otherPerson.id,
          }),
          422,
        ),
      ).toBe("inbox.merge_contact_mismatch");
      expect(
        await errorCode(
          call(staff, "POST", `${conv(orgA, anonymous.id)}/merge`, {
            sourceConversationId: target.id,
          }),
          422,
        ),
      ).toBe("inbox.merge_contact_mismatch");
      // Another workspace's conversation, either side: not found.
      expect(
        (
          await call(staff, "POST", `${conv(orgA, target.id)}/merge`, {
            sourceConversationId: foreign.id,
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await call(staff, "POST", `${conv(orgA, foreign.id)}/merge`, {
            sourceConversationId: target.id,
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await call(ownerB, "POST", `${conv(orgA, target.id)}/merge`, {
            sourceConversationId: foreign.id,
          })
        ).status,
      ).toBe(403);
      expect(await readRow(foreign.id)).toMatchObject({
        status: "human_handling",
        mergedIntoId: null,
      });
      expect((await readRow(target.id)).status).toBe("human_handling");

      // A child ticket is not merged, and a merged conversation is not merged
      // again or merged into.
      const { conversation: child } = await json<{ conversation: Detail }>(
        call(staff, "POST", `${conv(orgA, target.id)}/children`, {
          title: "Child",
        }),
        201,
      );
      expect(
        await errorCode(
          call(staff, "POST", `${conv(orgA, target.id)}/merge`, {
            sourceConversationId: child.id,
          }),
          422,
        ),
      ).toBe("inbox.merge_child_ticket");
      const gone = await seedConversation(orgA);
      await json(
        call(staff, "POST", `${conv(orgA, target.id)}/merge`, {
          sourceConversationId: gone.id,
        }),
        200,
      );
      const fresh = await seedConversation(orgA);
      expect(
        await errorCode(
          call(staff, "POST", `${conv(orgA, fresh.id)}/merge`, {
            sourceConversationId: gone.id,
          }),
          409,
        ),
      ).toBe("inbox.already_merged");
      expect(
        await errorCode(
          call(staff, "POST", `${conv(orgA, gone.id)}/merge`, {
            sourceConversationId: fresh.id,
          }),
          409,
        ),
      ).toBe("inbox.already_merged");
      // The database refuses a cross-workspace merge too.
      await expectFkViolation(
        db
          .update(conversation)
          .set({ mergedIntoId: foreign.id })
          .where(eq(conversation.id, fresh.id)),
        "conversation_merged_into_workspace_fk",
      );
    });

    it("refuses to merge a conversation an external provider owns", async () => {
      const target = await seedConversation(orgA);
      const escalated = await seedConversation(orgA, {
        status: "escalated",
        handlingMode: "human",
      });
      expect(
        await errorCode(
          call(staff, "POST", `${conv(orgA, target.id)}/merge`, {
            sourceConversationId: escalated.id,
          }),
          409,
        ),
      ).toBe("inbox.merge_escalated");
      expect((await readRow(escalated.id)).mergedIntoId).toBeNull();
    });

    it("a customer message on a merged conversation waits for a teammate, never the AI", async () => {
      // Staff handle a WhatsApp conversation and merge it into the same
      // customer's email conversation.
      const phone = `+9665${RUN_ID}4`;
      const [customer] = await db
        .insert(contact)
        .values({ workspaceId: orgA, name: "Laila", phone })
        .returning();
      const target = await seedConversation(orgA, {
        channel: "email",
        contactId: customer!.id,
      });
      const source = await seedConversation(orgA, {
        channel: "whatsapp",
        visitorId: `wa:${connectionA}:${customer!.id}`,
        contactId: customer!.id,
        assignedUserId: staff.id,
      });
      await json(
        call(staff, "POST", `${conv(orgA, target.id)}/merge`, {
          sourceConversationId: source.id,
        }),
        200,
      );

      // The customer writes again on WhatsApp.
      const stored = await storeInboundMessage(
        connectionRowA,
        whatsappText(phone, "Still there?"),
      );
      expect(stored?.conversationId).toBe(source.id);
      expect(stored?.recorded).toMatchObject({
        status: "waiting",
        aiAnswers: false,
      });

      // The merged conversation reopens for staff (AI paused, still merged,
      // still assigned); the target, whose thread shows it, counts it unread.
      expect(await readRow(source.id)).toMatchObject({
        status: "waiting",
        handlingMode: "human",
        mergedIntoId: target.id,
        assignedUserId: staff.id,
        unreadCount: 1,
      });
      expect((await readRow(target.id)).unreadCount).toBe(1);
      const messages = await thread(staff, orgA, target.id);
      expect(messages.at(-1)).toMatchObject({
        id: stored?.recorded.messageId,
        conversationId: source.id,
        senderType: "visitor",
      });
      const system = messages.filter(
        (m) => m.conversationId === source.id && m.senderType === "system",
      );
      expect(system.at(-1)?.content).toBe(
        "Merged conversation reopened by a new visitor message: waiting for a teammate. AI replies paused.",
      );
      expect(
        (await auditActions(orgA, source.id)).map((a) => a.action),
      ).toContain("conversation.reopen_merged");
    });

    it("WhatsApp messages go to the open conversation a thread was merged into", async () => {
      // Two open conversations on one WhatsApp thread (the older one was
      // reopened by staff); the newer one is merged into the older one.
      const phone = `+9665${RUN_ID}5`;
      const [customer] = await db
        .insert(contact)
        .values({ workspaceId: orgA, name: "Faisal", phone })
        .returning();
      const visitorId = `wa:${connectionA}:${customer!.id}`;
      const target = await seedConversation(orgA, {
        channel: "whatsapp",
        visitorId,
        contactId: customer!.id,
        lastMessageAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      });
      const source = await seedConversation(orgA, {
        channel: "whatsapp",
        visitorId,
        contactId: customer!.id,
      });
      await json(
        call(staff, "POST", `${conv(orgA, target.id)}/merge`, {
          sourceConversationId: source.id,
        }),
        200,
      );

      const stored = await storeInboundMessage(
        connectionRowA,
        whatsappText(phone, "Any news?"),
      );
      expect(stored?.conversationId).toBe(target.id);
      expect(stored?.recorded).toMatchObject({
        status: "human_handling",
        aiAnswers: false,
      });
      expect(await readRow(source.id)).toMatchObject({
        status: "closed",
        mergedIntoId: target.id,
        unreadCount: 0,
      });
      expect((await readRow(target.id)).unreadCount).toBe(1);
    });
  });
});

function whatsappText(from: string, text: string) {
  return {
    providerMessageId: `wamid.${crypto.randomUUID()}`,
    from,
    profileName: null,
    type: "text",
    content: text,
    aiText: text,
    metadata: { type: "text" },
  };
}
