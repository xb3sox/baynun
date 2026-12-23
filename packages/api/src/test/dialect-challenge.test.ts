import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  conversation,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  listChallengeReplies,
  reviewChallengeReply,
} from "../modules/challenge/review";
import {
  getChallengeScoreboard,
  redactContactDetails,
} from "../modules/challenge/scoreboard";
import {
  challengeScoreboardSchema,
  getChallengeRepliesResponseSchema,
} from "../schema";

/**
 * Issue #583: the dialect challenge scoreboard counts the challenge agent's
 * replies (answered, refused, wrong) per hand-tagged dialect, from recorded
 * rows only (no model call). The agent id is fixed before the env loads.
 */
const CHALLENGE = vi.hoisted(() => {
  const run = crypto.randomUUID().slice(0, 8);
  const saved = process.env.DIALECT_CHALLENGE_AGENT_ID;
  const agentId = `agt_challenge_${run}`;
  process.env.DIALECT_CHALLENGE_AGENT_ID = agentId;
  return { run, saved, agentId };
});

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const { run: RUN_ID, agentId: AGENT_ID } = CHALLENGE;
const ORG_ID = `org_challenge_${RUN_ID}`;
const OTHER_AGENT_ID = `agt_challenge_other_${RUN_ID}`;
const userIds: string[] = [];

interface Actor {
  cookie: string;
}

async function signIn(label: string, role?: "admin"): Promise<Actor> {
  const email = `challenge-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  userIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true, ...(role ? { role } : {}) })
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
  return { cookie };
}

const call = (actor: Actor | null, path: string, body?: unknown) =>
  appRouter.request(`${ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(actor ? { cookie: actor.cookie } : {}),
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 12, minute, 0, 0));

/**
 * A conversation with one visitor question and the agent's reply. A model
 * turn records its model in metadata, as the chat service does; a refusal
 * before the model and a canned notice (out of hours, quota, timeout,
 * escalation, order lookup) do not.
 */
async function turn(
  agentId: string,
  question: string,
  reply: {
    content: string;
    refusal?: boolean;
    minute: number;
    canned?: boolean;
  },
  channel: "widget" | "playground" = "widget",
) {
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId: ORG_ID,
      agentId,
      visitorId: `v-${crypto.randomUUID()}`,
      channel,
    })
    .returning({ id: conversation.id });
  await db.insert(message).values({
    conversationId: row!.id,
    senderType: "visitor",
    content: question,
    createdAt: at(reply.minute - 1),
  });
  const [answer] = await db
    .insert(message)
    .values({
      conversationId: row!.id,
      senderType: "agent",
      content: reply.content,
      isRefusal: reply.refusal ?? false,
      metadata:
        reply.refusal || reply.canned
          ? { replyTo: "visitor-message" }
          : { replyTo: "visitor-message", model: "offline" },
      createdAt: at(reply.minute),
    })
    .returning({ id: message.id });
  return answer!.id;
}

let admin: Actor;
let member: Actor;
const replies = {
  answered: "",
  refused: "",
  second: "",
  other: "",
  play: "",
  canned: "",
};

beforeAll(async () => {
  await db.insert(organization).values({
    id: ORG_ID,
    name: `Challenge ${RUN_ID}`,
    slug: `challenge-${RUN_ID}`,
    createdAt: new Date(),
  });
  await db.insert(agent).values([
    {
      id: AGENT_ID,
      workspaceId: ORG_ID,
      name: "Challenge",
      slug: `challenge-${RUN_ID}`,
    },
    {
      id: OTHER_AGENT_ID,
      workspaceId: ORG_ID,
      name: "Other",
      slug: `other-${RUN_ID}`,
    },
  ]);
  replies.answered = await turn(
    AGENT_ID,
    "وش أوقات الدوام؟ راسلني على test@example.com أو 0551234567",
    { content: "من ٩ الصبح إلى ٥ العصر", minute: 10 },
  );
  replies.refused = await turn(AGENT_ID, "كم سعر الذهب اليوم؟", {
    content: "ما عندي معلومة مؤكدة.",
    refusal: true,
    minute: 20,
  });
  replies.second = await turn(AGENT_ID, "3ndkom tawseel?", {
    content: "نعم، نوصل لكل مدن المملكة",
    minute: 30,
  });
  replies.other = await turn(OTHER_AGENT_ID, "سؤال لوكيل ثاني", {
    content: "رد وكيل ثاني",
    minute: 40,
  });
  replies.play = await turn(
    AGENT_ID,
    "تجربة الفريق",
    { content: "رد تجربة", minute: 50 },
    "playground",
  );
  // An out-of-hours notice: a stored agent message, but not an AI answer.
  replies.canned = await turn(AGENT_ID, "فيه أحد؟", {
    content: "نحن خارج ساعات العمل الآن.",
    canned: true,
    minute: 35,
  });
  admin = await signIn("admin", "admin");
  member = await signIn("member");
});

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, ORG_ID));
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  if (CHALLENGE.saved === undefined) {
    delete process.env.DIALECT_CHALLENGE_AGENT_ID;
  } else {
    process.env.DIALECT_CHALLENGE_AGENT_ID = CHALLENGE.saved;
  }
});

const totalsOf = (
  board: Awaited<ReturnType<typeof getChallengeScoreboard>>,
  dialect: string,
) => board.dialects.find((entry) => entry.dialect === dialect);

describe("dialect challenge scoreboard (#583)", () => {
  it("is empty and marked unconfigured without a challenge agent", async () => {
    const board = await getChallengeScoreboard({ agentId: null });
    expect(board.configured).toBe(false);
    expect(board.total).toEqual({ answered: 0, refused: 0, wrong: 0 });
    expect(board.examples).toEqual([]);
  });

  it("reads an agent id that matches no agent as not configured", async () => {
    const missing = `agt_missing_${RUN_ID}`;
    expect(
      (await getChallengeScoreboard({ agentId: missing })).configured,
    ).toBe(false);
    expect((await listChallengeReplies({ agentId: missing })).configured).toBe(
      false,
    );
  });

  it("counts only replies from the challenge start time", async () => {
    const startsAt = at(15);
    const board = await getChallengeScoreboard({ startsAt });
    expect(board.total).toEqual({ answered: 1, refused: 1, wrong: 0 });
    const list = await listChallengeReplies({ startsAt });
    expect(list.replies.map((reply) => reply.id)).toEqual([
      replies.second,
      replies.refused,
    ]);
    await expect(
      reviewChallengeReply({
        messageId: replies.answered,
        data: { dialect: "najdi", isWrong: false, hasConsent: false },
        reviewedBy: userIds[0]!,
        startsAt,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("counts the challenge agent's customer replies, untagged as other", async () => {
    const board = challengeScoreboardSchema.parse(
      await getChallengeScoreboard(),
    );
    expect(board.configured).toBe(true);
    expect(board.dialects.map((entry) => entry.dialect)).toEqual([
      "najdi",
      "hijazi",
      "arabizi",
      "other",
    ]);
    // The playground turn, the canned notice and the other agent's reply
    // do not count.
    expect(board.total).toEqual({ answered: 2, refused: 1, wrong: 0 });
    expect(totalsOf(board, "other")).toMatchObject({
      answered: 2,
      refused: 1,
      wrong: 0,
    });
    expect(totalsOf(board, "najdi")).toMatchObject({
      answered: 0,
      refused: 0,
      wrong: 0,
    });
    // Nothing has consent yet: no message is shown.
    expect(board.examples).toEqual([]);
  });

  it("lists challenge replies with their question to admins only", async () => {
    expect((await call(null, "/api/admin/challenge")).status).toBe(401);
    expect((await call(member, "/api/admin/challenge")).status).toBe(403);

    const res = await call(admin, "/api/admin/challenge");
    expect(res.status).toBe(200);
    const body = getChallengeRepliesResponseSchema.parse(await res.json());
    expect(body.configured).toBe(true);
    expect(body.replies.map((reply) => reply.id)).toEqual([
      replies.second,
      replies.refused,
      replies.answered,
    ]);
    expect(body.replies[2]).toMatchObject({
      question: expect.stringContaining("أوقات الدوام"),
      reply: "من ٩ الصبح إلى ٥ العصر",
      isRefusal: false,
      dialect: null,
      isWrong: false,
      hasConsent: false,
    });
  });

  it("moves a reply marked wrong out of answered, by its tagged dialect", async () => {
    const res = await call(admin, `/api/admin/challenge/${replies.answered}`, {
      dialect: "najdi",
      isWrong: true,
      hasConsent: false,
    });
    expect(res.status).toBe(200);

    const board = await getChallengeScoreboard();
    expect(board.total).toEqual({ answered: 1, refused: 1, wrong: 1 });
    expect(totalsOf(board, "najdi")).toMatchObject({
      answered: 0,
      refused: 0,
      wrong: 1,
    });
    expect(totalsOf(board, "other")).toMatchObject({
      answered: 1,
      refused: 1,
      wrong: 0,
    });
    expect(board.examples).toEqual([]);
  });

  it("shows a reply's words only with consent, contact details redacted", async () => {
    await call(admin, `/api/admin/challenge/${replies.answered}`, {
      dialect: "najdi",
      isWrong: true,
      hasConsent: true,
    });
    await call(admin, `/api/admin/challenge/${replies.second}`, {
      dialect: "arabizi",
      isWrong: false,
      hasConsent: false,
    });

    const board = await getChallengeScoreboard();
    expect(totalsOf(board, "arabizi")).toMatchObject({ answered: 1 });
    expect(board.examples).toEqual([
      {
        dialect: "najdi",
        outcome: "wrong",
        question: "وش أوقات الدوام؟ راسلني على ••• أو •••",
        reply: "من ٩ الصبح إلى ٥ العصر",
      },
    ]);
    // No message, visitor, conversation or workspace identifiers leave the API.
    expect(JSON.stringify(board)).not.toContain(replies.answered);
    expect(JSON.stringify(board)).not.toContain(ORG_ID);
    expect(JSON.stringify(board)).not.toContain("example.com");
  });

  it("lists every published reply so its consent can be revoked", async () => {
    const res = await call(admin, "/api/admin/challenge?published=true");
    expect(res.status).toBe(200);
    const body = getChallengeRepliesResponseSchema.parse(await res.json());
    expect(body.replies.map((reply) => reply.id)).toEqual([replies.answered]);

    await call(admin, `/api/admin/challenge/${replies.answered}`, {
      dialect: "najdi",
      isWrong: true,
      hasConsent: false,
    });
    expect((await getChallengeScoreboard()).examples).toEqual([]);
    const after = getChallengeRepliesResponseSchema.parse(
      await (await call(admin, "/api/admin/challenge?published=true")).json(),
    );
    expect(after.replies).toEqual([]);
  });

  it("refuses to mark a refusal wrong", async () => {
    const res = await call(admin, `/api/admin/challenge/${replies.refused}`, {
      dialect: "hijazi",
      isWrong: true,
      hasConsent: false,
    });
    expect(res.status).toBe(409);
    expect((await getChallengeScoreboard()).total.refused).toBe(1);
  });

  it("rejects replies outside the challenge and bad input", async () => {
    const valid = { dialect: "najdi", isWrong: false, hasConsent: false };
    for (const id of [replies.other, replies.play, replies.canned, "missing"]) {
      expect(
        (await call(admin, `/api/admin/challenge/${id}`, valid)).status,
      ).toBe(404);
    }
    expect(
      (
        await call(admin, `/api/admin/challenge/${replies.second}`, {
          ...valid,
          dialect: "egyptian",
        })
      ).status,
    ).toBe(422);
    expect(
      (await call(member, `/api/admin/challenge/${replies.second}`, valid))
        .status,
    ).toBe(403);
  });
});

describe("redactContactDetails", () => {
  it.each([
    ["Extended Arabic-Indic digits", "رقمي ۰۵۵۱۲۳۴۵۶۷ شكرا", "رقمي ••• شكرا"],
    ["dots", "call 055.123.4567 now", "call ••• now"],
    ["slashes", "call 055/123/4567 now", "call ••• now"],
    ["brackets", "call (055) 123-4567 now", "call ••• now"],
    ["a link with no scheme", "see shop.example.sa/p/1 ok", "see ••• ok"],
    ["a bare domain", "visit baynun.com today", "visit ••• today"],
    ["a handle", "dm @some_user.name please", "dm ••• please"],
    ["an Arabic handle", "تابعني @متجر_النخيل", "تابعني •••"],
  ])("hides %s", (_, input, output) => {
    expect(redactContactDetails(input)).toBe(output);
  });

  it("keeps ordinary numbers and words", () => {
    expect(redactContactDetails("12 items for 1,250 SAR, v2.5")).toBe(
      "12 items for 1,250 SAR, v2.5",
    );
  });

  it("hides emails, phone numbers and links, Arabic digits included", () => {
    expect(
      redactContactDetails(
        "a@b.co call +966 55 123 4567 or ٠٥٥١٢٣٤٥٦٧ https://x.example/p 12 items",
      ),
    ).toBe("••• call ••• or ••• ••• 12 items");
  });
});
