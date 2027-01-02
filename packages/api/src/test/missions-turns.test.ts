/**
 * Issue #1124: the missions of several workspaces take turns, so thousands of
 * due contacts in one never hold up another. Fake clock and model, sends stop
 * in the WhatsApp outbox.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { and, count, eq, inArray } from "@workspace/db";
import {
  agent,
  aiCostEvent,
  channelConnection,
  contact,
  conversation,
  message,
  mission,
  missionContact,
  organization,
  whatsappSendJob,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { MISSION_BATCH_SIZE, runMissionPass } from "../modules/missions/worker";
import { fakeAnalysisModel } from "./fake-analysis-model";

vi.mock("../modules/missions/enabled", () => ({
  isMissionsEnabled: vi.fn<() => boolean>(() => true),
}));

const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-4);
const MINUTE = 60_000;
const NOW = new Date();
const orgIds: string[] = [];
let seq = 0;

/** A workspace with a running mission and contacts due `minutesAgo`. */
async function seedMission(
  contacts: number,
  minutesAgo: number,
  messagingLimit: number | null = null,
) {
  seq += 1;
  const id = `turns-${seq}-${RUN_ID}`;
  orgIds.push(id);
  await db
    .insert(organization)
    .values({ id, name: id, slug: id, createdAt: new Date() });
  const [bot] = await db
    .insert(agent)
    .values({ workspaceId: id, name: "Bot", slug: id, status: "active" })
    .returning();
  const [number] = await db
    .insert(channelConnection)
    .values({
      workspaceId: id,
      agentId: bot!.id,
      phoneNumberId: id,
      sandbox: true,
      status: "connected",
      messagingLimit,
    })
    .returning();
  const [template] = await db
    .insert(whatsappTemplate)
    .values({
      workspaceId: id,
      connectionId: number!.id,
      name: "invite",
      languageCode: "ar",
      category: "marketing",
      bodyText: "نتشرف بزيارتك",
      status: "approved",
    })
    .returning();
  const [row] = await db
    .insert(mission)
    .values({
      workspaceId: id,
      name: "Visits",
      goal: "The customer books a visit",
      connectionId: number!.id,
      templateId: template!.id,
      templateName: "invite",
      templateLanguage: "ar",
      maxAttempts: 2,
      followUpAfterHours: 48,
      quietStart: 0,
      quietEnd: 0,
      startedAt: new Date(NOW.getTime() - 60 * MINUTE),
      contactCount: contacts,
    })
    .returning();
  const people = await db
    .insert(contact)
    .values(
      Array.from({ length: contacts }, (_, i) => ({
        workspaceId: id,
        name: "Person",
        phone: `+9665${RUN_DIGITS}${seq}${String(i).padStart(4, "0")}`,
      })),
    )
    .returning({ id: contact.id });
  await db.insert(missionContact).values(
    people.map((person) => ({
      workspaceId: id,
      missionId: row!.id,
      contactId: person.id,
      nextActionAt: new Date(NOW.getTime() - minutesAgo * MINUTE),
      evaluatedAt: new Date(NOW.getTime() - 60 * MINUTE),
    })),
  );
  return {
    id,
    agentId: bot!.id,
    numberId: number!.id,
    people: people.map((person) => person.id),
  };
}

type Seeded = Awaited<ReturnType<typeof seedMission>>;

const pass = (workspaces: Seeded[], prompts: string[] = []) =>
  runMissionPass({
    // Only these: other test files run on the same database.
    workspaceId: workspaces.map((ws) => ws.id),
    now: NOW,
    model: fakeAnalysisModel({ status: "open" }, prompts),
    modelName: "gpt-4o-mini",
  });

async function sentIn(ws: Seeded) {
  const [row] = await db
    .select({ sent: count() })
    .from(missionContact)
    .where(
      and(
        eq(missionContact.workspaceId, ws.id),
        eq(missionContact.attempts, 1),
      ),
    );
  return row!.sent;
}

/** The contact answered: the model has to judge it. */
async function replies(ws: Seeded, contactId: string) {
  const [chat] = await db
    .insert(conversation)
    .values({
      workspaceId: ws.id,
      agentId: ws.agentId,
      contactId,
      visitorId: `wa:${ws.numberId}:${contactId}`,
      channel: "whatsapp",
    })
    .returning({ id: conversation.id });
  await db.insert(message).values({
    conversationId: chat!.id,
    senderType: "visitor",
    content: "Tell me more",
    metadata: { type: "text" },
    createdAt: new Date(NOW.getTime() - MINUTE),
  });
}

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, orgIds));
});

describe("Issue #1124: missions take turns between workspaces", () => {
  it("does not make one contact wait behind another workspace's hundreds", async () => {
    const busy = await seedMission(400, 50);
    const small = await seedMission(1, 1);
    expect(await pass([busy, small])).toMatchObject({
      claimed: MISSION_BATCH_SIZE,
    });
    expect(await sentIn(small)).toBe(1);
    // The rest of the batch is not left empty.
    expect(await sentIn(busy)).toBe(MISSION_BATCH_SIZE - 1);
  }, 60_000);

  it("reaches every workspace when more are busy than one batch holds", async () => {
    const busy: Seeded[] = [];
    for (let i = 0; i < MISSION_BATCH_SIZE + 3; i += 1) {
      busy.push(await seedMission(20, 50));
    }
    const last = await seedMission(1, 1);
    const all = [...busy, last];
    await pass(all);
    await pass(all);
    for (const ws of all) expect(await sentIn(ws)).toBeGreaterThan(0);
  }, 60_000);

  it("sends each follow-up once when several workers run", async () => {
    const all = [await seedMission(25, 50), await seedMission(5, 1)];
    for (let i = 0; i < 6; i += 1) await Promise.all([pass(all), pass(all)]);
    for (const ws of all) {
      expect(await sentIn(ws)).toBe(ws.people.length);
      const jobs = await db
        .select({ id: whatsappSendJob.id })
        .from(whatsappSendJob)
        .where(eq(whatsappSendJob.workspaceId, ws.id));
      expect(jobs).toHaveLength(ws.people.length);
    }
  }, 60_000);
});

describe("Issue #1124: a workspace's own limits still hold", () => {
  let full: Seeded;
  let small: Seeded;

  beforeAll(async () => {
    full = await seedMission(30, 50, 3);
    small = await seedMission(2, 1);
  }, 60_000);

  it("stops at the number's messaging limit, and only there", async () => {
    for (let i = 0; i < 5; i += 1) await pass([full, small]);
    expect(await sentIn(full)).toBe(3);
    expect(await sentIn(small)).toBe(2);
  }, 60_000);

  it("makes no model call over the spend cap, and only there", async () => {
    const capped = await seedMission(15, 50);
    const paying = await seedMission(1, 1);
    for (const person of capped.people) await replies(capped, person);
    await replies(paying, paying.people[0]!);
    await db.insert(aiCostEvent).values({
      workspaceId: capped.id,
      agentId: capped.agentId,
      model: "gpt-4o-mini",
      promptTokens: 1,
      completionTokens: 1,
      estimatedCostUsd: "9999",
      status: "completed",
      createdAt: NOW,
    });
    const prompts: string[] = [];
    const first = await pass([capped, paying], prompts);
    const second = await pass([capped, paying], prompts);
    expect(first).toMatchObject({ judged: 1, deferred: 9 });
    // Put off, not tried again and again.
    expect(second).toMatchObject({ deferred: 6 });
    expect(await pass([capped], prompts)).toMatchObject({ claimed: 0 });
    expect(prompts).toHaveLength(1);
    expect(await sentIn(capped)).toBe(0);
  }, 60_000);
});
