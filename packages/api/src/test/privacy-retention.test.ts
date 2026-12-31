/**
 * Issue #76: per-workspace conversation retention (docs/data-map.md §5).
 * Off by default (kept while the workspace is active, as the privacy policy
 * says); owners pick 90, 180 or 365 days. The sweep deletes conversations
 * whose last activity is older than the window, with their messages and
 * stored attachment files, and never one with recent or pending activity.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  appointmentRequest,
  auditEvent,
  conversation,
  lead,
  member,
  message,
  messageAttachment,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { appRouter } from "../index";
import { sweepExpiredConversations } from "../modules/privacy/retention";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const DAY = 24 * 60 * 60 * 1000;
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `i76r-${label}-${RUN_ID}@example.com`;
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

describe("Issue #76: retention setting", () => {
  let owner: Actor;
  let admin: Actor;
  let plainMember: Actor;
  let orgId = "";
  const path = () => `/api/organizations/${orgId}/privacy/retention`;

  beforeAll(async () => {
    [owner, admin, plainMember] = await Promise.all([
      signIn("owner"),
      signIn("admin"),
      signIn("member"),
    ]);
    const res = await call(owner, "POST", "/api/auth/organization/create", {
      name: `i76r-${RUN_ID}`,
      slug: `i76r-${RUN_ID}`,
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
  }, 60_000);

  it("starts at 90 days (#1173) and is readable by members", async () => {
    const body = await json<{ retentionDays: number | null }>(
      call(plainMember, "GET", path()),
      200,
    );
    expect(body.retentionDays).toBe(90);
  });

  it("is changed by the owner only, to an allowed window", async () => {
    await json(call(plainMember, "PUT", path(), { retentionDays: 90 }), 403);
    await json(call(admin, "PUT", path(), { retentionDays: 90 }), 403);
    await json(call(owner, "PUT", path(), { retentionDays: 30 }), 422);
    await json(call(owner, "PUT", path(), { retentionDays: "90" }), 422);

    const set = await json<{ retentionDays: number | null }>(
      call(owner, "PUT", path(), { retentionDays: 180 }),
      200,
    );
    expect(set.retentionDays).toBe(180);
    const read = await json<{ retentionDays: number | null }>(
      call(admin, "GET", path()),
      200,
    );
    expect(read.retentionDays).toBe(180);

    const off = await json<{ retentionDays: number | null }>(
      call(owner, "PUT", path(), { retentionDays: null }),
      200,
    );
    expect(off.retentionDays).toBeNull();

    const events = await db
      .select({ actorId: auditEvent.actorId, diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgId),
          eq(auditEvent.action, "workspace.retention_updated"),
        ),
      )
      .orderBy(auditEvent.sequenceNumber);
    expect(events).toEqual([
      { actorId: owner.id, diff: { from: 90, to: 180 } },
      { actorId: owner.id, diff: { from: 180, to: null } },
    ]);
  });
});

describe("Issue #76: retention sweep", () => {
  const ORG = `i76r-sweep-${RUN_ID}`;
  const ORG_OFF = `i76r-off-${RUN_ID}`;
  const now = new Date();
  const ago = (days: number) => new Date(now.getTime() - days * DAY);
  let agentId = "";
  let agentOff = "";
  const ids: Record<string, string> = {};

  async function seedWorkspace(id: string, retentionDays: number | null) {
    await db.insert(organization).values({
      id,
      name: `I76 ${id}`,
      slug: id,
      createdAt: ago(400),
      conversationRetentionDays: retentionDays,
    });
    orgIds.push(id);
    const [created] = await db
      .insert(agent)
      .values({ workspaceId: id, name: "Sweep", slug: "sweep" })
      .returning();
    return created!.id;
  }

  async function seedConversation(
    key: string,
    input: {
      workspaceId?: string;
      agentId?: string;
      lastMessageDaysAgo: number;
      messageDaysAgo?: number[];
      pending?: boolean;
    },
  ) {
    const workspaceId = input.workspaceId ?? ORG;
    const [row] = await db
      .insert(conversation)
      .values({
        workspaceId,
        agentId: input.agentId ?? agentId,
        visitorId: `v-${key}-${RUN_ID}`,
        lastMessageAt: ago(input.lastMessageDaysAgo),
        createdAt: ago(input.lastMessageDaysAgo + 1),
      })
      .returning({ id: conversation.id });
    ids[key] = row!.id;
    for (const days of input.messageDaysAgo ?? [input.lastMessageDaysAgo]) {
      await db.insert(message).values({
        conversationId: row!.id,
        senderType: "visitor",
        content: `hello ${key}`,
        deliveryStatus: input.pending ? "pending" : "sent",
        createdAt: ago(days),
      });
    }
    return row!.id;
  }

  async function seedAttachment(conversationId: string, name: string) {
    const storagePath = `workspaces/${ORG}/conversations/${conversationId}/attachments/${name}`;
    await db.insert(messageAttachment).values({
      workspaceId: ORG,
      agentId,
      conversationId,
      filename: name,
      mimeType: "image/png",
      sizeBytes: 10,
      sha256: `sha-${name}`,
      storagePath,
      createdAt: ago(120),
    });
    return storagePath;
  }

  const existing = async (keys: string[]) => {
    const rows = await db
      .select({ id: conversation.id })
      .from(conversation)
      .where(
        inArray(
          conversation.id,
          keys.map((k) => ids[k]!),
        ),
      );
    const found = new Set(rows.map((r) => r.id));
    return keys.filter((k) => found.has(ids[k]!));
  };

  let leadId = "";
  let okPath = "";
  let failPath = "";

  beforeAll(async () => {
    agentId = await seedWorkspace(ORG, 90);
    agentOff = await seedWorkspace(ORG_OFF, null);

    const expired = await seedConversation("expired", {
      lastMessageDaysAgo: 120,
      messageDaysAgo: [130, 120],
    });
    okPath = await seedAttachment(expired, "ok.png");
    const [createdLead] = await db
      .insert(lead)
      .values({
        workspaceId: ORG,
        agentId,
        conversationId: expired,
        visitorId: "v-lead",
        name: "Kept lead",
      })
      .returning({ id: lead.id });
    leadId = createdLead!.id;

    await seedConversation("recent", { lastMessageDaysAgo: 10 });
    // last_message_at is stale but a message is recent: still active.
    await seedConversation("recentMessage", {
      lastMessageDaysAgo: 120,
      messageDaysAgo: [120, 5],
    });
    await seedConversation("pending", {
      lastMessageDaysAgo: 120,
      pending: true,
    });

    const upcoming = await seedConversation("upcoming", {
      lastMessageDaysAgo: 120,
    });
    await db.insert(appointmentRequest).values({
      workspaceId: ORG,
      agentId,
      conversationId: upcoming,
      requestedAt: new Date(now.getTime() + 10 * DAY),
      createdAt: ago(120),
      updatedAt: ago(120),
    });

    const pastAppointment = await seedConversation("pastAppointment", {
      lastMessageDaysAgo: 120,
    });
    await db.insert(appointmentRequest).values({
      workspaceId: ORG,
      agentId,
      conversationId: pastAppointment,
      requestedAt: ago(110),
      createdAt: ago(120),
      updatedAt: ago(110),
    });

    const failing = await seedConversation("failingFile", {
      lastMessageDaysAgo: 120,
    });
    failPath = await seedAttachment(failing, "fail.png");

    await seedConversation("off", {
      workspaceId: ORG_OFF,
      agentId: agentOff,
      lastMessageDaysAgo: 400,
    });
  }, 60_000);

  afterAll(async () => {
    await db.delete(organization).where(inArray(organization.id, orgIds));
    if (userIds.length) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  });

  it("deletes expired conversations with their messages and files only", async () => {
    const deletedPaths: string[] = [];
    const result = await sweepExpiredConversations({
      workspaceId: ORG,
      now,
      deleteObject: (path) => {
        if (path === failPath) return Promise.reject(new Error("storage down"));
        deletedPaths.push(path);
        return Promise.resolve();
      },
    });

    expect(result).toMatchObject({ deleted: 2, skipped: 1 });
    expect(deletedPaths).toEqual([okPath]);
    expect(
      await existing([
        "expired",
        "recent",
        "recentMessage",
        "pending",
        "upcoming",
        "pastAppointment",
        "failingFile",
      ]),
    ).toEqual([
      "recent",
      "recentMessage",
      "pending",
      "upcoming",
      "failingFile",
    ]);

    // Messages, attachment rows and appointment requests go with it.
    const leftovers = await db
      .select({ id: message.id })
      .from(message)
      .where(
        inArray(message.conversationId, [ids.expired!, ids.pastAppointment!]),
      );
    expect(leftovers).toEqual([]);
    const attachments = await db
      .select({ path: messageAttachment.storagePath })
      .from(messageAttachment)
      .where(eq(messageAttachment.workspaceId, ORG));
    expect(attachments.map((a) => a.path)).toEqual([failPath]);
    const appointments = await db
      .select({ conversationId: appointmentRequest.conversationId })
      .from(appointmentRequest)
      .where(eq(appointmentRequest.workspaceId, ORG));
    expect(appointments.map((a) => a.conversationId)).toEqual([ids.upcoming]);

    // A lead is its own record: kept, unlinked from the deleted thread.
    const [keptLead] = await db
      .select({ conversationId: lead.conversationId })
      .from(lead)
      .where(eq(lead.id, leadId));
    expect(keptLead).toEqual({ conversationId: null });

    // The deletion is on the workspace's audit record (a count, no content).
    const events = await db
      .select({ actorType: auditEvent.actorType, diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, ORG),
          eq(auditEvent.action, "conversation.retention_deleted"),
        ),
      );
    expect(events).toEqual([
      { actorType: "system", diff: { conversations: 2 } },
    ]);
  });

  it("leaves workspaces with retention off untouched", async () => {
    const result = await sweepExpiredConversations({
      workspaceId: ORG_OFF,
      now,
      deleteObject: () => Promise.resolve(),
    });
    expect(result.deleted).toBe(0);
    expect(await existing(["off"])).toEqual(["off"]);
  });

  it("retries a conversation whose file could not be deleted", async () => {
    const deletedPaths: string[] = [];
    const result = await sweepExpiredConversations({
      workspaceId: ORG,
      now,
      deleteObject: (path) => {
        deletedPaths.push(path);
        return Promise.resolve();
      },
    });
    expect(result).toMatchObject({ deleted: 1, skipped: 0 });
    expect(deletedPaths).toEqual([failPath]);
    expect(await existing(["failingFile"])).toEqual([]);

    const again = await sweepExpiredConversations({
      workspaceId: ORG,
      now,
      deleteObject: () => Promise.resolve(),
    });
    expect(again.deleted).toBe(0);
  });

  describe("merged chats (#1179)", () => {
    const merge = (source: string, target: string) =>
      db
        .update(conversation)
        .set({ mergedIntoId: ids[target]!, mergedAt: ago(130) })
        .where(eq(conversation.id, ids[source]!));
    /** A later sweep: `days` from now, with no new activity in between. */
    const sweep = async (days = 0) => {
      const paths: string[] = [];
      await sweepExpiredConversations({
        workspaceId: ORG,
        now: new Date(now.getTime() + days * DAY),
        deleteObject: (path) => {
          paths.push(path);
          return Promise.resolve();
        },
      });
      return paths;
    };

    it("keeps one, files included, while its main chat is active, then deletes both", async () => {
      const source = await seedConversation("mergedOld", {
        lastMessageDaysAgo: 120,
      });
      const path = await seedAttachment(source, "merged.png");
      await seedConversation("mainActive", { lastMessageDaysAgo: 10 });
      await merge("mergedOld", "mainActive");

      expect(await sweep()).toEqual([]);
      expect(await existing(["mergedOld", "mainActive"])).toEqual([
        "mergedOld",
        "mainActive",
      ]);

      // 79 days later the main chat is 89 days quiet; at 91 both go.
      expect(await sweep(79)).toEqual([]);
      expect(await existing(["mergedOld", "mainActive"])).toHaveLength(2);
      expect(await sweep(81)).toEqual([path]);
      expect(await existing(["mergedOld", "mainActive"])).toEqual([]);
    });

    it("deletes both at once when both are old", async () => {
      await seedConversation("mergedOld2", { lastMessageDaysAgo: 120 });
      await seedConversation("mainOld2", { lastMessageDaysAgo: 100 });
      await merge("mergedOld2", "mainOld2");
      await sweep();
      expect(await existing(["mergedOld2", "mainOld2"])).toEqual([]);
    });

    it("never keeps an old main chat for the chat merged into it", async () => {
      await seedConversation("mergedActive", { lastMessageDaysAgo: 10 });
      await seedConversation("mainOld", { lastMessageDaysAgo: 120 });
      await merge("mergedActive", "mainOld");
      await sweep();
      expect(await existing(["mergedActive", "mainOld"])).toEqual([
        "mergedActive",
      ]);
    });

    it("follows whatever keeps the main chat: a message, a file, an appointment", async () => {
      await seedConversation("mainPending", {
        lastMessageDaysAgo: 120,
        pending: true,
      });
      const withFile = await seedConversation("mainFile", {
        lastMessageDaysAgo: 120,
      });
      await seedAttachment(withFile, "recent.png");
      await db
        .update(messageAttachment)
        .set({ createdAt: ago(5) })
        .where(eq(messageAttachment.conversationId, withFile));
      const booked = await seedConversation("mainBooked", {
        lastMessageDaysAgo: 120,
      });
      await db.insert(appointmentRequest).values({
        workspaceId: ORG,
        agentId,
        conversationId: booked,
        requestedAt: new Date(now.getTime() + 10 * DAY),
        createdAt: ago(120),
        updatedAt: ago(120),
      });
      const keys = ["mainPending", "mainFile", "mainBooked"];
      for (const key of keys) {
        await seedConversation(`${key}Source`, { lastMessageDaysAgo: 120 });
        await merge(`${key}Source`, key);
      }
      await sweep();
      const all = keys.flatMap((key) => [key, `${key}Source`]);
      expect(await existing(all)).toEqual(all);
      await db.delete(conversation).where(
        inArray(
          conversation.id,
          all.map((key) => ids[key]!),
        ),
      );
    });

    it("keeps a chain only while a chat further along is active", async () => {
      await seedConversation("chainA", { lastMessageDaysAgo: 200 });
      await seedConversation("chainB", { lastMessageDaysAgo: 150 });
      await seedConversation("chainC", { lastMessageDaysAgo: 10 });
      await merge("chainA", "chainB");
      await merge("chainB", "chainC");
      const chain = ["chainA", "chainB", "chainC"];
      await sweep();
      expect(await existing(chain)).toEqual(chain);
      await sweep(81);
      expect(await existing(chain)).toEqual([]);

      // Active in the middle: the end of the chain is not kept for it.
      await seedConversation("chainA", { lastMessageDaysAgo: 200 });
      await seedConversation("chainB", { lastMessageDaysAgo: 10 });
      await seedConversation("chainC", { lastMessageDaysAgo: 150 });
      await merge("chainA", "chainB");
      await merge("chainB", "chainC");
      await sweep();
      expect(await existing(chain)).toEqual(["chainA", "chainB"]);
      await sweep(81);
      expect(await existing(chain)).toEqual([]);
    });

    it("does not keep old chats merged into each other forever", async () => {
      await seedConversation("loopA", { lastMessageDaysAgo: 120 });
      await seedConversation("loopB", { lastMessageDaysAgo: 120 });
      await merge("loopA", "loopB");
      await merge("loopB", "loopA");
      await sweep();
      expect(await existing(["loopA", "loopB"])).toEqual([]);
    });

    it("deletes an old merged chat whose main chat is already gone", async () => {
      await seedConversation("orphan", { lastMessageDaysAgo: 120 });
      await seedConversation("goneMain", { lastMessageDaysAgo: 10 });
      await merge("orphan", "goneMain");
      await db.delete(conversation).where(eq(conversation.id, ids.goneMain!));
      await sweep();
      expect(await existing(["orphan"])).toEqual([]);
    });
  });
});
