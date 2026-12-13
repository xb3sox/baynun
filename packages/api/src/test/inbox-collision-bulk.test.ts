/**
 * Issue #517: live presence (who views or types in a conversation), the
 * send-time reply collision warning and bulk actions in the inbox. Presence
 * travels over Postgres LISTEN/NOTIFY to a Server-Sent Events stream per
 * workspace; real HTTP calls through `appRouter` with Better Auth sessions.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  conversation,
  conversationLabel,
  label,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { BULK_MAX_CONVERSATIONS } from "../modules/inbox/bulk";
import {
  presenceChannel,
  presenceSubscriberCount,
} from "../modules/inbox/presence";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

interface PresenceEvent {
  conversationId: string;
  userId: string;
  name: string;
  state: "viewing" | "typing" | "left";
  ageMs?: number;
}

interface BulkResponse {
  results: { id: string; ok: boolean; code?: string }[];
  succeeded: number;
  failed: number;
}

async function signIn(label: string, verified = true): Promise<Actor> {
  const email = `collide-${label}-${RUN_ID}@example.com`;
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
  if (!verified) {
    await db
      .update(user)
      .set({ emailVerified: false })
      .where(eq(user.id, signUp.user.id));
  }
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

/** An open presence stream: every parsed SSE event, in arrival order. */
async function openPresence(actor: Actor, orgId: string) {
  const res = await call(actor, "GET", `${inbox(orgId)}/presence`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  expect(res.headers.get("cache-control")).toContain("no-transform");
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: { event: string; data: unknown }[] = [];
  let buffer = "";
  const pump = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let end = buffer.indexOf("\n\n");
        while (end !== -1) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          let event = "message";
          const data: string[] = [];
          for (const line of block.split("\n")) {
            if (line.startsWith("event: ")) event = line.slice(7);
            else if (line.startsWith("data: ")) data.push(line.slice(6));
          }
          if (data.length) {
            events.push({ event, data: JSON.parse(data.join("\n")) });
          }
          end = buffer.indexOf("\n\n");
        }
      }
    } catch {
      // Cancelled by close().
    }
  })();

  const waitFor = async <T>(
    type: string,
    predicate: (data: T) => boolean = () => true,
    timeoutMs = 5_000,
  ): Promise<T> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = events.find(
        (e) => e.event === type && predicate(e.data as T),
      );
      if (found) return found.data as T;
      if (Date.now() > deadline) {
        throw new Error(`No ${type} event: ${JSON.stringify(events)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  return {
    events,
    waitFor,
    presence: () =>
      events
        .filter((e) => e.event === "presence")
        .map((e) => e.data as PresenceEvent),
    close: async () => {
      await reader.cancel();
      await pump;
    },
  };
}

const announce = (
  actor: Actor,
  orgId: string,
  conversationId: string,
  state: "viewing" | "typing" | "left",
) => call(actor, "POST", `${inbox(orgId)}/presence`, { conversationId, state });

let ownerA: Actor;
let staff1: Actor;
let staff2: Actor;
let unverifiedA: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentB: string;

async function seedConversation(
  workspaceId: string,
  values: Partial<typeof conversation.$inferInsert> = {},
) {
  const status = values.status ?? "human_handling";
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId,
      agentId: workspaceId === orgA ? agentA : agentB,
      visitorId: `vis-${crypto.randomUUID().slice(0, 8)}`,
      channel: "widget",
      handlingMode: status === "active" || status === "closed" ? "ai" : "human",
      ...values,
      status,
    })
    .returning();
  return row!;
}

async function seedMessage(
  conversationId: string,
  values: Partial<typeof message.$inferInsert> = {},
) {
  const [row] = await db
    .insert(message)
    .values({
      conversationId,
      senderType: "visitor",
      content: "Hello?",
      createdAt: sql`clock_timestamp()`,
      ...values,
    })
    .returning();
  return row!;
}

async function auditRows(workspaceId: string, resourceId: string) {
  return db
    .select({ action: auditEvent.action, diff: auditEvent.diff })
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, workspaceId),
        eq(auditEvent.resourceId, resourceId),
      ),
    );
}

async function read(id: string) {
  const [row] = await db
    .select({
      status: conversation.status,
      teamId: conversation.teamId,
      assignedUserId: conversation.assignedUserId,
    })
    .from(conversation)
    .where(eq(conversation.id, id));
  return row!;
}

const bulk = (actor: Actor, orgId: string, body: unknown) =>
  call(actor, "POST", `${inbox(orgId)}/conversations/bulk`, body);

describe("Issue #517: inbox presence, reply collision and bulk actions", () => {
  beforeAll(async () => {
    [ownerA, staff1, staff2, unverifiedA, ownerB] = await Promise.all([
      signIn("owner-a"),
      signIn("staff-1"),
      signIn("staff-2"),
      signIn("unverified-a", false),
      signIn("owner-b"),
    ]);
    orgA = await createOrg(ownerA, `collide-a-${RUN_ID}`);
    orgB = await createOrg(ownerB, `collide-b-${RUN_ID}`);
    for (const s of [staff1, staff2, unverifiedA]) {
      await auth.api.addMember({
        body: { userId: s.id, organizationId: orgA, role: "member" },
      });
    }
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "collide-a" },
        { workspaceId: orgB, name: "B", slug: "collide-b" },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentB = agents[1]!.id;
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  describe("presence", () => {
    it("streams who views and types in a conversation to the workspace only", async () => {
      const conv = await seedConversation(orgA);
      const watcherA = await openPresence(staff2, orgA);
      const watcherB = await openPresence(ownerB, orgB);
      try {
        // A fresh stream starts with a (here empty) snapshot.
        expect(await watcherA.waitFor("snapshot")).toEqual({ entries: [] });
        await watcherB.waitFor("snapshot");

        await json(announce(staff1, orgA, conv.id, "viewing"), 200);
        expect(await watcherA.waitFor<PresenceEvent>("presence")).toMatchObject(
          {
            conversationId: conv.id,
            userId: staff1.id,
            name: "staff-1",
            state: "viewing",
          },
        );
        await json(announce(staff1, orgA, conv.id, "typing"), 200);
        await watcherA.waitFor<PresenceEvent>(
          "presence",
          (e) => e.state === "typing",
        );

        // Nothing of workspace A reaches workspace B's stream.
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(watcherB.presence()).toEqual([]);
        // Workspace ids never travel to the browser.
        expect(JSON.stringify(watcherA.events)).not.toContain(orgA);
      } finally {
        await Promise.all([watcherA.close(), watcherB.close()]);
      }
    });

    it("sends a late subscriber the current viewers, and drops those who left", async () => {
      const conv = await seedConversation(orgA);
      const first = await openPresence(staff1, orgA);
      try {
        await first.waitFor("snapshot");
        await json(announce(staff1, orgA, conv.id, "viewing"), 200);
        await first.waitFor("presence", () => true);

        const late = await openPresence(staff2, orgA);
        try {
          const snapshot = await late.waitFor<{ entries: PresenceEvent[] }>(
            "snapshot",
          );
          expect(snapshot.entries).toEqual([
            expect.objectContaining({
              conversationId: conv.id,
              userId: staff1.id,
              state: "viewing",
              ageMs: expect.any(Number),
            }),
          ]);
        } finally {
          await late.close();
        }

        await json(announce(staff1, orgA, conv.id, "left"), 200);
        await first.waitFor<PresenceEvent>(
          "presence",
          (e) => e.state === "left",
        );
        const after = await openPresence(staff2, orgA);
        try {
          expect(await after.waitFor("snapshot")).toEqual({ entries: [] });
        } finally {
          await after.close();
        }
      } finally {
        await first.close();
      }
    });

    it("ignores forged or malformed notifications on a workspace channel", async () => {
      const conv = await seedConversation(orgA);
      const watcher = await openPresence(staff1, orgA);
      try {
        await watcher.waitFor("snapshot");
        await db.$client.notify(presenceChannel(orgA), "not json");
        await db.$client.notify(
          presenceChannel(orgA),
          JSON.stringify({
            workspaceId: orgB,
            conversationId: conv.id,
            userId: ownerB.id,
            name: "intruder",
            state: "viewing",
          }),
        );
        await json(announce(staff2, orgA, conv.id, "viewing"), 200);
        await watcher.waitFor<PresenceEvent>(
          "presence",
          (e) => e.userId === staff2.id,
        );
        expect(watcher.presence().map((e) => e.userId)).toEqual([staff2.id]);
      } finally {
        await watcher.close();
      }
    });

    it("stops listening when the last stream of a workspace closes", async () => {
      const watcher = await openPresence(staff1, orgA);
      await watcher.waitFor("snapshot");
      // Earlier streams finish closing in the background.
      await expect
        .poll(() => presenceSubscriberCount(orgA), { timeout: 2_000 })
        .toBe(1);
      await watcher.close();
      await expect
        .poll(() => presenceSubscriberCount(orgA), { timeout: 2_000 })
        .toBe(0);
    });

    it("refuses outsiders and other workspaces' conversations", async () => {
      const convA = await seedConversation(orgA);
      const convB = await seedConversation(orgB);
      // Another workspace's owner can neither listen nor announce.
      expect(
        (await call(ownerB, "GET", `${inbox(orgA)}/presence`)).status,
      ).toBe(403);
      expect((await announce(ownerB, orgA, convA.id, "viewing")).status).toBe(
        403,
      );
      // A member cannot announce presence in a conversation of another
      // workspace through their own (no IDOR).
      await json(announce(staff1, orgA, convB.id, "viewing"), 404);
      // Writes need a verified account.
      expect(
        (await announce(unverifiedA, orgA, convA.id, "viewing")).status,
      ).toBe(403);
      await json(
        call(staff1, "POST", `${inbox(orgA)}/presence`, {
          conversationId: convA.id,
          state: "shouting",
        }),
        422,
      );
    });
  });

  describe("reply collision", () => {
    it("warns when someone else replied after the thread was opened", async () => {
      const conv = await seedConversation(orgA);
      const opened = await seedMessage(conv.id);
      const path = `${inbox(orgA)}/conversations/${conv.id}/messages`;

      // Both open the thread at the same visitor message; staff 2 answers.
      await json(
        call(staff2, "POST", path, {
          content: "On it!",
          seenThroughMessageId: opened.id,
        }),
        201,
      );
      const refused = await json<{ code: string }>(
        call(staff1, "POST", path, {
          content: "Let me check.",
          seenThroughMessageId: opened.id,
        }),
        409,
      );
      expect(refused.code).toBe("inbox.reply_collision");
      const stored = await db
        .select({ content: message.content })
        .from(message)
        .where(
          and(
            eq(message.conversationId, conv.id),
            eq(message.senderType, "human"),
          ),
        );
      expect(stored.map((m) => m.content)).toEqual(["On it!"]);

      // Sending anyway is the staff member's call.
      const { message: sent } = await json<{ message: { id: string } }>(
        call(staff1, "POST", path, {
          content: "Let me check.",
          seenThroughMessageId: opened.id,
          acceptCollision: true,
        }),
        201,
      );
      // One's own replies never count as a collision.
      await json(
        call(staff1, "POST", path, {
          content: "Done.",
          seenThroughMessageId: opened.id,
          acceptCollision: false,
        }),
        409,
      );
      await json(
        call(staff1, "POST", path, {
          content: "Done.",
          seenThroughMessageId: sent.id,
        }),
        201,
      );
      // Callers that do not say what they saw are not checked.
      await json(
        call(staff2, "POST", path, { content: "Anything else?" }),
        201,
      );
    });

    it("does not accept a seen message from another conversation", async () => {
      const conv = await seedConversation(orgA);
      const other = await seedConversation(orgB);
      const foreign = await seedMessage(other.id);
      const res = await json<{ code: string }>(
        call(
          staff1,
          "POST",
          `${inbox(orgA)}/conversations/${conv.id}/messages`,
          {
            content: "Hi",
            seenThroughMessageId: foreign.id,
          },
        ),
        404,
      );
      expect(res.code).toBe("error.not_found");
    });
  });

  describe("bulk actions", () => {
    it("assigns, routes, labels, resolves and reopens many conversations, audited", async () => {
      const convs = await Promise.all([
        seedConversation(orgA),
        seedConversation(orgA, { status: "waiting" }),
      ]);
      const ids = convs.map((c) => c.id);
      const [tag] = await db
        .insert(label)
        .values({ workspaceId: orgA, name: `bulk-${RUN_ID}` })
        .returning();
      const teamRes = await call(
        ownerA,
        "POST",
        "/api/auth/organization/create-team",
        { name: "Bulk", organizationId: orgA },
      );
      const team = await json<{ id: string }>(teamRes, 200);

      const assigned = await json<BulkResponse>(
        bulk(staff1, orgA, {
          conversationIds: [...ids, ids[0]],
          action: { type: "assign", userId: staff2.id },
        }),
        200,
      );
      // Duplicates are applied once.
      expect(assigned).toEqual({
        results: ids.map((id) => ({ id, ok: true })),
        succeeded: 2,
        failed: 0,
      });
      for (const id of ids) {
        expect((await read(id)).assignedUserId).toBe(staff2.id);
      }

      await json(
        bulk(staff1, orgA, {
          conversationIds: ids,
          action: { type: "team", teamId: team.id },
        }),
        200,
      );
      await json(
        bulk(staff1, orgA, {
          conversationIds: ids,
          action: { type: "label_add", labelId: tag!.id },
        }),
        200,
      );
      const links = await db
        .select({ id: conversationLabel.conversationId })
        .from(conversationLabel)
        .where(eq(conversationLabel.labelId, tag!.id));
      expect(links.map((l) => l.id).sort()).toEqual([...ids].sort());
      await json(
        bulk(staff1, orgA, {
          conversationIds: [ids[0]],
          action: { type: "label_remove", labelId: tag!.id },
        }),
        200,
      );

      const resolved = await json<BulkResponse>(
        bulk(staff1, orgA, {
          conversationIds: ids,
          action: { type: "resolve" },
        }),
        200,
      );
      expect(resolved.succeeded).toBe(2);
      for (const id of ids) expect((await read(id)).status).toBe("closed");
      await json(
        bulk(staff1, orgA, {
          conversationIds: ids,
          action: { type: "reopen" },
        }),
        200,
      );
      for (const id of ids) expect((await read(id)).status).toBe("active");
      expect((await read(ids[0]!)).teamId).toBe(team.id);

      // Each conversation's own audit trail, plus one summary per request.
      const trail = (await auditRows(orgA, ids[0]!)).map((r) => r.action);
      expect(trail).toEqual(
        expect.arrayContaining([
          "conversation.assign",
          "conversation.team",
          "conversation.label_add",
          "conversation.label_remove",
          "conversation.close",
          "conversation.reopen",
        ]),
      );
      const summaries = await db
        .select({ diff: auditEvent.diff, actorId: auditEvent.actorId })
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.action, "conversation.bulk"),
          ),
        );
      expect(
        summaries.map((s) => (s.diff as { action: string }).action),
      ).toEqual(
        expect.arrayContaining([
          "assign",
          "team",
          "label_add",
          "label_remove",
          "resolve",
          "reopen",
        ]),
      );
      expect(summaries.every((s) => s.actorId === staff1.id)).toBe(true);
    });

    it("reports conversations an action does not apply to, and keeps going", async () => {
      const open = await seedConversation(orgA);
      const external = await seedConversation(orgA, { status: "escalated" });
      const res = await json<BulkResponse>(
        bulk(staff1, orgA, {
          conversationIds: [external.id, open.id],
          action: { type: "resolve" },
        }),
        200,
      );
      expect(res).toEqual({
        results: [
          {
            id: external.id,
            ok: false,
            code: "conversation.invalid_transition",
          },
          { id: open.id, ok: true },
        ],
        succeeded: 1,
        failed: 1,
      });
      expect((await read(external.id)).status).toBe("escalated");
    });

    it("never touches another workspace's conversations, labels, teams or members", async () => {
      const own = await seedConversation(orgA);
      const foreign = await seedConversation(orgB);
      const [foreignLabel] = await db
        .insert(label)
        .values({ workspaceId: orgB, name: `foreign-${RUN_ID}` })
        .returning();
      const before = await read(foreign.id);

      const res = await json<BulkResponse>(
        bulk(ownerA, orgA, {
          conversationIds: [foreign.id, own.id],
          action: { type: "assign", userId: ownerA.id },
        }),
        200,
      );
      // A foreign id reads as missing, like any unknown id.
      expect(res.results).toEqual([
        { id: foreign.id, ok: false, code: "error.not_found" },
        { id: own.id, ok: true },
      ]);
      await json(
        bulk(ownerA, orgA, {
          conversationIds: [foreign.id],
          action: { type: "resolve" },
        }),
        200,
      );
      expect(await read(foreign.id)).toEqual(before);
      expect(await auditRows(orgB, foreign.id)).toEqual([]);

      // Targets from another workspace refuse the whole request.
      await json(
        bulk(ownerA, orgA, {
          conversationIds: [own.id],
          action: { type: "label_add", labelId: foreignLabel!.id },
        }),
        404,
      );
      await json(
        bulk(ownerA, orgA, {
          conversationIds: [own.id],
          action: { type: "assign", userId: ownerB.id },
        }),
        422,
      );
      await json(
        bulk(ownerA, orgA, {
          conversationIds: [own.id],
          action: { type: "team", teamId: "no-such-team" },
        }),
        404,
      );

      // Outsiders and unverified members are refused outright.
      expect(
        (
          await bulk(ownerB, orgA, {
            conversationIds: [own.id],
            action: { type: "resolve" },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await bulk(unverifiedA, orgA, {
            conversationIds: [own.id],
            action: { type: "resolve" },
          })
        ).status,
      ).toBe(403);
      expect((await read(own.id)).status).toBe("human_handling");
    });

    it("caps the batch size", async () => {
      const ids = Array.from(
        { length: BULK_MAX_CONVERSATIONS + 1 },
        (_, i) => `conv-${i}`,
      );
      const tooMany = await json<{ code: string }>(
        bulk(staff1, orgA, {
          conversationIds: ids,
          action: { type: "resolve" },
        }),
        422,
      );
      expect(tooMany.code).toBe("too_big");
      const none = await json<{ code: string }>(
        bulk(staff1, orgA, {
          conversationIds: [],
          action: { type: "resolve" },
        }),
        422,
      );
      expect(none.code).toBe("too_small");
    });
  });
});
