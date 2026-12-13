/**
 * Issue #54: handoff state machine — the AI pauses while a human handles the
 * conversation. Model gateway and retrieval are mocked so the tests can
 * assert that no AI work happens and can hold a stream open mid-generation.
 */
import { createHmac } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  aiCostEvent,
  auditEvent,
  chatwootMapping,
  conversation,
  lead,
  message,
  notification,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { env } from "../env";
import {
  executeConversationEscalation,
  executeGroundedChatTurn,
  executeVisitorMessageRetry,
} from "../modules/chat/service";
import {
  canTransition,
  HANDOFF_TRANSITIONS,
  HandoffTransitionError,
  transitionConversation,
} from "../modules/escalation/handoff";
import { createEscalationRouter } from "../modules/escalation/webhook";

import type {
  IEscalationProvider,
  StreamGenerationInput,
} from "../modules/core/contracts";
import type {
  ConversationStatus,
  HandoffEvent,
} from "../modules/escalation/handoff";

const AI_TEXT = "Our opening hours are 9 to 5.";

const spy = vi.hoisted(() => ({
  modelCalls: [] as StreamGenerationInput[],
  retrievalCalls: 0,
  // When set, the mocked stream waits on it before finishing (onFinish).
  hold: null as Promise<void> | null,
  // Runs inside the pipeline after the visitor message is stored.
  afterIngest: null as (() => Promise<void>) | null,
  // When set, the AI spend cap runs this and then rejects the turn.
  spendCapHit: null as (() => Promise<void>) | null,
}));

vi.mock("../modules/abuse/service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/abuse/service")>();
  return {
    ...actual,
    assertWorkspaceSpendCap: async (
      input: Parameters<typeof actual.assertWorkspaceSpendCap>[0],
    ) => {
      if (spy.spendCapHit) {
        await spy.spendCapHit();
        throw Object.assign(new Error("spend cap reached"), { status: 402 });
      }
      return actual.assertWorkspaceSpendCap(input);
    },
  };
});

vi.mock("../modules/billing/entitlements", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/billing/entitlements")>();
  return {
    ...actual,
    checkWorkspaceChatQuota: async (workspaceId: string) => {
      await spy.afterIngest?.();
      return actual.checkWorkspaceChatQuota(workspaceId);
    },
  };
});

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () => ({
      calculateCost: () => 0.001,
      streamText: async (input: StreamGenerationInput) => {
        spy.modelCalls.push(input);
        const hold = spy.hold;
        return {
          toUIMessageStreamResponse: () =>
            actual.createStaticStreamResponse(AI_TEXT, async () => {
              if (hold) await hold;
              await input.onFinish?.({
                model: input.model,
                text: AI_TEXT,
                promptTokens: 10,
                completionTokens: 5,
                durationMs: 1,
                ttftMs: 1,
              });
            }),
          textStream: (async function* () {
            yield AI_TEXT;
          })(),
          getMetrics: async () => ({
            promptTokens: 10,
            completionTokens: 5,
            estimatedCostUsd: 0.001,
            latencyMs: 1,
          }),
        };
      },
    }),
  };
});

vi.mock("../modules/retrieval/retrieval-service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../modules/retrieval/retrieval-service")
    >();
  return {
    ...actual,
    retrieveWorkspaceChunks: async () => {
      spy.retrievalCalls += 1;
      return {
        chunks: [
          {
            chunkId: "chunk-fake",
            score: 0.99,
            denseScore: 0.99,
            content: "Opening hours: 9 to 5.",
            sourceId: "src-fake",
          },
        ],
        maxDenseScore: 0.99,
        retrievalMs: 1,
      };
    },
  };
});

const RUN_ID = crypto.randomUUID().slice(0, 8);
const ORG_A = `i54-org-a-${RUN_ID}`;
const ORG_B = `i54-org-b-${RUN_ID}`;
const STAFF_1 = `i54-staff1-${RUN_ID}`;
const STAFF_2 = `i54-staff2-${RUN_ID}`;
const STATUSES: ConversationStatus[] = [
  "active",
  "waiting",
  "human_handling",
  "escalated",
  "closed",
];

let agentRow: typeof agent.$inferSelect;

// Post-response work (the completed turn's spend write is not awaited by the
// stream, issue #246) goes here, as production hands it to `after()`.
const background: Promise<unknown>[] = [];
const waitUntil = (task: Promise<unknown>) => {
  background.push(task);
};
async function drainBackground() {
  while (background.length > 0) {
    await Promise.allSettled(background.splice(0));
  }
}

async function seedConversation(status: ConversationStatus = "active") {
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId: ORG_A,
      agentId: agentRow.id,
      visitorId: `vis-${crypto.randomUUID().slice(0, 8)}`,
      channel: "widget",
      status,
      handlingMode: status === "active" || status === "closed" ? "ai" : "human",
    })
    .returning();
  return row!;
}

function chatTurnResponse(conversationId: string, content: string) {
  return executeGroundedChatTurn({
    foundAgent: agentRow,
    workspaceId: ORG_A,
    visitorId: "",
    channel: "widget",
    waitUntil,
    conversationId,
    messages: [{ role: "user", content }],
  });
}

async function chatTurn(conversationId: string, content: string) {
  const res = await executeGroundedChatTurn({
    foundAgent: agentRow,
    workspaceId: ORG_A,
    visitorId: "",
    channel: "widget",
    waitUntil,
    conversationId,
    messages: [{ role: "user", content }],
    locale: "en",
  });
  return { res, body: await res.text() };
}

function retryTurn(
  conversationId: string,
  retryOfMessageId: string,
  chatwootAdapter?: IEscalationProvider,
) {
  return executeVisitorMessageRetry({
    foundAgent: agentRow,
    workspaceId: ORG_A,
    visitorId: "",
    channel: "widget",
    waitUntil,
    locale: "en",
    conversationId,
    retryOfMessageId,
    chatwootAdapter,
  });
}

/** A Chatwoot adapter that records forwards; `failNext` fails one send. */
function recordingChatwoot(externalConversationId: string) {
  const state = { sent: [] as string[], failNext: false };
  const adapter: IEscalationProvider = {
    checkAvailability: async () => ({ available: true, onlineAgents: 1 }),
    createHandoff: async () => ({
      externalConversationId,
      inboxId: "inbox-1",
      status: "assigned",
      available: true,
    }),
    sendMessage: async (_ws, _ext, text) => {
      if (state.failNext) {
        state.failNext = false;
        throw new Error("Chatwoot unavailable");
      }
      state.sent.push(text);
    },
    verifyWebhookSignature: () => true,
  };
  return { adapter, state };
}

async function seedChatwootEscalation(tag: string) {
  const conv = await seedConversation("active");
  const cw = recordingChatwoot(`cw-${tag}-${RUN_ID}`);
  await executeConversationEscalation({
    workspaceId: ORG_A,
    agentId: agentRow.id,
    conversationId: conv.id,
    reason: "user_request",
    locale: "en",
    chatwootAdapter: cw.adapter,
  });
  return { conv, ...cw };
}

async function readConversation(id: string) {
  const [row] = await db
    .select()
    .from(conversation)
    .where(eq(conversation.id, id));
  return row!;
}

async function messagesOf(id: string) {
  return db
    .select()
    .from(message)
    .where(eq(message.conversationId, id))
    .orderBy(message.createdAt);
}

describe("Issue #54: handoff state machine", () => {
  beforeAll(async () => {
    await db.insert(organization).values(
      [ORG_A, ORG_B].map((id) => ({
        id,
        name: `I54 ${id}`,
        slug: id,
        createdAt: new Date(),
      })),
    );
    await db.insert(user).values(
      [STAFF_1, STAFF_2].map((id) => ({
        id,
        name: id,
        email: `${id}@example.com`,
        emailVerified: true,
      })),
    );
    const [created] = await db
      .insert(agent)
      .values({ workspaceId: ORG_A, name: "Handoff Agent", slug: "handoff" })
      .returning();
    agentRow = created!;
  });

  afterAll(async () => {
    await db
      .delete(organization)
      .where(inArray(organization.id, [ORG_A, ORG_B]));
    await db.delete(user).where(inArray(user.id, [STAFF_1, STAFF_2]));
  });

  // No test's late spend write may land inside the next test.
  afterEach(drainBackground);

  beforeEach(() => {
    spy.modelCalls.length = 0;
    spy.retrievalCalls = 0;
    spy.hold = null;
    spy.afterIngest = null;
    spy.spendCapHit = null;
  });

  it("allows exactly the transitions in the table and rejects the rest", async () => {
    const events = Object.keys(HANDOFF_TRANSITIONS) as HandoffEvent[];
    for (const event of events) {
      for (const from of STATUSES) {
        const conv = await seedConversation(from);
        const attempt = transitionConversation({
          workspaceId: ORG_A,
          conversationId: conv.id,
          event,
          actor: { type: "user", id: STAFF_1 },
        });
        if (canTransition(from, event)) {
          const to = HANDOFF_TRANSITIONS[event].to;
          await expect(attempt).resolves.toEqual({ from, to });
          const row = await readConversation(conv.id);
          expect(row.status).toBe(to);
          expect(row.handlingMode).toBe(
            to === "active" || to === "closed" ? "ai" : "human",
          );
          const system = (await messagesOf(conv.id)).filter(
            (m) => m.senderType === "system",
          );
          expect(system).toHaveLength(1);
          const audits = await db
            .select()
            .from(auditEvent)
            .where(
              and(
                eq(auditEvent.workspaceId, ORG_A),
                eq(auditEvent.resourceId, conv.id),
                eq(auditEvent.action, `conversation.${event}`),
              ),
            );
          expect(audits).toHaveLength(1);
          expect(audits[0]?.diff).toMatchObject({ from, to });
        } else {
          await expect(attempt).rejects.toBeInstanceOf(HandoffTransitionError);
          const row = await readConversation(conv.id);
          expect(row.status).toBe(from);
          expect(await messagesOf(conv.id)).toHaveLength(0);
        }
      }
    }
    // Spot-check the table itself against the issue's state model.
    expect(canTransition("active", "escalate")).toBe(true);
    expect(canTransition("waiting", "takeover")).toBe(true);
    expect(canTransition("human_handling", "takeover")).toBe(false);
    expect(canTransition("human_handling", "resume_ai")).toBe(true);
    expect(canTransition("closed", "takeover")).toBe(false);
  });

  it("stores visitor messages and makes no AI call while a human handles the conversation", async () => {
    for (const status of ["waiting", "human_handling"] as const) {
      const conv = await seedConversation(status);
      const before = await readConversation(conv.id);

      const { res, body } = await chatTurn(conv.id, "Hello, anyone there?");

      expect(res.status).toBe(200);
      expect(res.headers.get("X-Escalated")).toBe("true");
      expect(body).toContain("A teammate will reply here shortly.");
      expect(spy.modelCalls).toHaveLength(0);
      expect(spy.retrievalCalls).toBe(0);

      const msgs = await messagesOf(conv.id);
      expect(msgs.map((m) => m.senderType)).toEqual(["visitor"]);
      const after = await readConversation(conv.id);
      expect(after.status).toBe(status);
      expect(after.unreadCount).toBe(before.unreadCount + 1);
      expect(after.lastMessageAt.getTime()).toBeGreaterThanOrEqual(
        before.lastMessageAt.getTime(),
      );
    }
    const spend = await db
      .select()
      .from(aiCostEvent)
      .where(eq(aiCostEvent.workspaceId, ORG_A));
    expect(spend).toHaveLength(0);
  });

  it("serves the Arabic notice for an Arabic visitor", async () => {
    const conv = await seedConversation("human_handling");
    const res = await executeGroundedChatTurn({
      foundAgent: agentRow,
      workspaceId: ORG_A,
      visitorId: "",
      channel: "widget",
      waitUntil,
      conversationId: conv.id,
      messages: [{ role: "user", content: "مرحبا" }],
      locale: "ar",
    });
    expect(await res.text()).toContain("سيرد عليك أحد أعضاء فريقنا");
    expect(spy.modelCalls).toHaveLength(0);
  });

  it("answers with the AI in AI mode, and resumes after staff hands back", async () => {
    const conv = await seedConversation("human_handling");
    await transitionConversation({
      workspaceId: ORG_A,
      conversationId: conv.id,
      event: "resume_ai",
      actor: { type: "user", id: STAFF_1 },
    });

    const { res } = await chatTurn(conv.id, "What are your opening hours?");
    expect(res.headers.get("X-Escalated")).toBeNull();
    expect(spy.modelCalls).toHaveLength(1);
    const agentReplies = (await messagesOf(conv.id)).filter(
      (m) => m.senderType === "agent",
    );
    expect(agentReplies.map((m) => m.content)).toEqual([AI_TEXT]);
  });

  it("discards an in-flight AI reply when staff takes over mid-stream", async () => {
    const conv = await seedConversation("active");
    let release!: () => void;
    spy.hold = new Promise<void>((resolve) => {
      release = resolve;
    });

    const res = await executeGroundedChatTurn({
      foundAgent: agentRow,
      workspaceId: ORG_A,
      visitorId: "",
      channel: "widget",
      waitUntil,
      conversationId: conv.id,
      messages: [{ role: "user", content: "What are your opening hours?" }],
    });
    expect(spy.modelCalls).toHaveLength(1);
    const spendOf = async () =>
      (
        await db
          .select()
          .from(aiCostEvent)
          .where(eq(aiCostEvent.agentId, agentRow.id))
      ).length;
    const spendBefore = await spendOf();
    const bodyPromise = res.text();

    await transitionConversation({
      workspaceId: ORG_A,
      conversationId: conv.id,
      event: "takeover",
      actor: { type: "user", id: STAFF_1 },
    });
    release();
    // The stream closes after onFinish; the spend write it started is owned
    // by waitUntil, so wait on exactly that write (#246).
    await bodyPromise;
    await drainBackground();
    // Tokens were spent, so spend is still recorded; the reply is not.
    expect(await spendOf()).toBe(spendBefore + 1);

    const msgs = await messagesOf(conv.id);
    expect(msgs.some((m) => m.senderType === "agent")).toBe(false);
    expect(msgs.map((m) => m.senderType)).toEqual(["visitor", "system"]);
    expect((await readConversation(conv.id)).status).toBe("human_handling");
  });

  it("aborts the generation once staff takes over mid-stream", async () => {
    const conv = await seedConversation("active");
    let release!: () => void;
    spy.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const res = await chatTurnResponse(conv.id, "What are your opening hours?");
    const signal = spy.modelCalls[0]?.abortSignal;
    expect(signal?.aborted).toBe(false);

    await transitionConversation({
      workspaceId: ORG_A,
      conversationId: conv.id,
      event: "takeover",
      actor: { type: "user", id: STAFF_1 },
    });
    await vi.waitFor(() => expect(signal?.aborted).toBe(true), {
      timeout: 3000,
    });
    release();
    await res.text();
  });

  it("discards an in-flight reply after takeover then resume (stale turn)", async () => {
    const conv = await seedConversation("active");
    let release!: () => void;
    spy.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const res = await chatTurnResponse(conv.id, "What are your opening hours?");
    for (const event of ["takeover", "resume_ai"] as const) {
      await transitionConversation({
        workspaceId: ORG_A,
        conversationId: conv.id,
        event,
        actor: { type: "user", id: STAFF_1 },
      });
    }
    release();
    await res.text();

    expect((await readConversation(conv.id)).status).toBe("active");
    const msgs = await messagesOf(conv.id);
    expect(msgs.map((m) => m.senderType)).toEqual([
      "visitor",
      "system",
      "system",
    ]);
  });

  it("skips retrieval and the model when a takeover lands right after ingest", async () => {
    const conv = await seedConversation("active");
    spy.afterIngest = async () => {
      spy.afterIngest = null;
      await transitionConversation({
        workspaceId: ORG_A,
        conversationId: conv.id,
        event: "takeover",
        actor: { type: "user", id: STAFF_2 },
      });
    };
    const { res, body } = await chatTurn(conv.id, "Opening hours?");
    expect(res.headers.get("X-Escalated")).toBe("true");
    expect(body).toContain("A teammate will reply here shortly.");
    expect(spy.retrievalCalls).toBe(0);
    expect(spy.modelCalls).toHaveLength(0);
  });

  it("does not let a Chatwoot 'resolved' webhook resume a built-in session", async () => {
    const secret = `i54-secret-${RUN_ID}`;
    const accountId = env.CHATWOOT_ACCOUNT_ID ?? "acct_default";
    const externalId = `cw-stale-${RUN_ID}`;
    const conv = await seedConversation("human_handling");
    await db.insert(chatwootMapping).values({
      workspaceId: ORG_A,
      conversationId: conv.id,
      chatwootAccountId: accountId,
      chatwootInboxId: "inbox-1",
      chatwootConversationId: externalId,
    });
    const payload = JSON.stringify({
      id: externalId,
      event: "conversation_status_changed",
      status: "resolved",
      account: { id: accountId },
      conversation: { id: externalId, status: "resolved" },
    });
    const res = await createEscalationRouter(secret).request(
      "http://localhost/webhooks/chatwoot",
      {
        method: "POST",
        headers: {
          "x-chatwoot-signature": `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`,
          "x-chatwoot-timestamp": String(Math.floor(Date.now() / 1000)),
        },
        body: payload,
      },
    );
    expect(res.status).toBe(200);
    expect((await readConversation(conv.id)).status).toBe("human_handling");
  });

  it("rejects a capped AI turn atomically but still delivers to a human who just took over", async () => {
    const capped = await seedConversation("active");
    spy.spendCapHit = async () => {};
    await expect(chatTurn(capped.id, "Hello?")).rejects.toThrow(
      "spend cap reached",
    );
    expect(await messagesOf(capped.id)).toHaveLength(0);

    const takenOver = await seedConversation("active");
    spy.spendCapHit = async () => {
      await transitionConversation({
        workspaceId: ORG_A,
        conversationId: takenOver.id,
        event: "takeover",
        actor: { type: "user", id: STAFF_1 },
      });
    };
    const { res } = await chatTurn(takenOver.id, "Hello?");
    expect(res.headers.get("X-Escalated")).toBe("true");
    const msgs = await messagesOf(takenOver.id);
    expect(msgs.map((m) => m.senderType)).toEqual(["system", "visitor"]);
    expect(spy.modelCalls).toHaveLength(0);
  });

  it("keeps concurrent Chatwoot escalations idempotent", async () => {
    const conv = await seedConversation("active");
    const chatwoot: IEscalationProvider = {
      checkAvailability: async () => ({ available: true, onlineAgents: 1 }),
      createHandoff: async () => ({
        externalConversationId: `cw-dup-${RUN_ID}`,
        inboxId: "inbox-1",
        status: "assigned",
        available: true,
      }),
      sendMessage: async () => {},
      verifyWebhookSignature: () => true,
    };
    const email = `lead-${RUN_ID}@example.com`;
    const results = await Promise.all(
      [undefined, email].map((visitorEmail) =>
        executeConversationEscalation({
          workspaceId: ORG_A,
          agentId: agentRow.id,
          conversationId: conv.id,
          reason: "user_request",
          visitorEmail,
          chatwootAdapter: chatwoot,
        }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(["escalated", "escalated"]);
    const row = await readConversation(conv.id);
    expect(row.status).toBe("escalated");
    expect(row.escalatedTo).toBe(email);
    expect(row.leadCaptured).toBe(true);
  });

  it("lets exactly one of two concurrent takeovers win", async () => {
    const conv = await seedConversation("waiting");
    const results = await Promise.allSettled(
      [STAFF_1, STAFF_2].map((id) =>
        transitionConversation({
          workspaceId: ORG_A,
          conversationId: conv.id,
          event: "takeover",
          actor: { type: "user", id },
        }),
      ),
    );
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r) => r.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      HandoffTransitionError,
    );

    const row = await readConversation(conv.id);
    expect(row.status).toBe("human_handling");
    const winner = results[0]?.status === "fulfilled" ? STAFF_1 : STAFF_2;
    expect(row.assignedUserId).toBe(winner);
    const system = (await messagesOf(conv.id)).filter(
      (m) => m.senderType === "system",
    );
    expect(system).toHaveLength(1);
  });

  it("refuses a transition from another workspace", async () => {
    const conv = await seedConversation("waiting");
    await expect(
      transitionConversation({
        workspaceId: ORG_B,
        conversationId: conv.id,
        event: "takeover",
        actor: { type: "user", id: STAFF_2 },
      }),
    ).rejects.toMatchObject({ status: 404 });
    const row = await readConversation(conv.id);
    expect(row.status).toBe("waiting");
    expect(row.assignedUserId).toBeNull();
    expect(await messagesOf(conv.id)).toHaveLength(0);
  });

  it("reopens a resolved conversation in AI mode on a new visitor message", async () => {
    const conv = await seedConversation("closed");
    const { res } = await chatTurn(conv.id, "What are your opening hours?");
    expect(res.status).toBe(200);
    expect(spy.modelCalls).toHaveLength(1);
    const row = await readConversation(conv.id);
    expect(row.status).toBe("active");
    expect(row.handlingMode).toBe("ai");
    const msgs = await messagesOf(conv.id);
    expect(msgs.map((m) => m.senderType)).toEqual([
      "system",
      "visitor",
      "agent",
    ]);
  });

  it("a retry of a stored message reopens a resolved conversation and answers it (#180)", async () => {
    const conv = await seedConversation("active");
    const [visitorMsg] = await db
      .insert(message)
      .values({
        conversationId: conv.id,
        senderType: "visitor",
        content: "What are your opening hours?",
      })
      .returning();
    // The stream broke; staff resolved the unanswered conversation.
    await transitionConversation({
      workspaceId: ORG_A,
      conversationId: conv.id,
      event: "close",
      actor: { type: "user", id: STAFF_1 },
    });

    const res = await retryTurn(conv.id, visitorMsg!.id);
    expect(res.headers.get("X-Escalated")).toBeNull();
    expect(await res.text()).toContain(AI_TEXT);
    expect(spy.modelCalls).toHaveLength(1);
    const row = await readConversation(conv.id);
    expect(row.status).toBe("active");
    expect(row.handlingMode).toBe("ai");
    const msgs = await messagesOf(conv.id);
    expect(msgs.map((m) => m.senderType)).toEqual([
      "visitor",
      "system",
      "system",
      "agent",
    ]);
    expect(msgs[3]?.metadata).toMatchObject({ replyTo: visitorMsg!.id });
  });

  it("answers a retry after staff takes over and hands back without replying (#180)", async () => {
    const conv = await seedConversation("active");
    const [visitorMsg] = await db
      .insert(message)
      .values({
        conversationId: conv.id,
        senderType: "visitor",
        content: "What are your opening hours?",
      })
      .returning();
    for (const event of ["takeover", "resume_ai"] as const) {
      await transitionConversation({
        workspaceId: ORG_A,
        conversationId: conv.id,
        event,
        actor: { type: "user", id: STAFF_1 },
      });
    }

    const res = await retryTurn(conv.id, visitorMsg!.id);
    expect(res.headers.get("X-Escalated")).toBeNull();
    expect(await res.text()).toContain(AI_TEXT);
    expect(spy.modelCalls).toHaveLength(1);
    const msgs = await messagesOf(conv.id);
    expect(msgs.map((m) => m.senderType)).toEqual([
      "visitor",
      "system",
      "system",
      "agent",
    ]);
    expect(msgs[3]?.metadata).toMatchObject({ replyTo: visitorMsg!.id });
  });

  it("refuses a retry of a message staff already answered and resolved (#180)", async () => {
    const conv = await seedConversation("human_handling");
    const [visitorMsg] = await db
      .insert(message)
      .values({
        conversationId: conv.id,
        senderType: "visitor",
        content: "What are your opening hours?",
      })
      .returning();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await db.insert(message).values({
      conversationId: conv.id,
      senderType: "human",
      content: "We open at 9.",
    });
    await transitionConversation({
      workspaceId: ORG_A,
      conversationId: conv.id,
      event: "close",
      actor: { type: "user", id: STAFF_1 },
    });

    await expect(retryTurn(conv.id, visitorMsg!.id)).rejects.toMatchObject({
      status: 409,
    });
    expect(spy.modelCalls).toHaveLength(0);
    const row = await readConversation(conv.id);
    expect(row.status).toBe("closed");
    expect(
      (await messagesOf(conv.id)).filter((m) => m.senderType === "agent"),
    ).toHaveLength(0);
  });

  it("refuses a retry of an older visitor message once a later turn exists (#180)", async () => {
    const conv = await seedConversation("active");
    const [older] = await db
      .insert(message)
      .values({
        conversationId: conv.id,
        senderType: "visitor",
        content: "First question",
      })
      .returning();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await db.insert(message).values({
      conversationId: conv.id,
      senderType: "visitor",
      content: "Second question",
    });

    await expect(retryTurn(conv.id, older!.id)).rejects.toMatchObject({
      status: 409,
    });
    expect(spy.modelCalls).toHaveLength(0);
  });

  it("stores one reply when a retry races the original generation (#180, #399)", async () => {
    const conv = await seedConversation("active");
    let release!: () => void;
    spy.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = await chatTurnResponse(
      conv.id,
      "What are your opening hours?",
    );
    const visitorMsg = (await messagesOf(conv.id)).find(
      (m) => m.senderType === "visitor",
    );
    // The client saw a broken stream; the original is still generating, so
    // the retry is refused without a second model call.
    await expect(retryTurn(conv.id, visitorMsg!.id)).rejects.toMatchObject({
      status: 409,
    });
    expect(spy.modelCalls).toHaveLength(1);
    release();
    await original.text();

    const replies = (await messagesOf(conv.id)).filter(
      (m) => m.senderType === "agent",
    );
    expect(replies).toHaveLength(1);
    expect(replies[0]?.metadata).toMatchObject({ replyTo: visitorMsg!.id });

    // Once answered, a retry gets the stored reply.
    const again = await retryTurn(conv.id, visitorMsg!.id);
    expect(await again.text()).toContain(AI_TEXT);
    expect(spy.modelCalls).toHaveLength(1);
  });

  it("built-in escalation (default) moves to waiting, records the reason and notifies staff", async () => {
    const conv = await seedConversation("active");
    const result = await executeConversationEscalation({
      workspaceId: ORG_A,
      agentId: agentRow.id,
      conversationId: conv.id,
      reason: "user_request",
      locale: "en",
    });
    expect(result).toMatchObject({
      status: "escalated",
      handoffStatus: "queued",
      externalConversationId: conv.id,
    });

    const row = await readConversation(conv.id);
    expect(row.status).toBe("waiting");
    expect(row.handlingMode).toBe("human");
    expect(row.escalationReason).toBe("user_request");
    const notes = await db
      .select()
      .from(notification)
      .where(eq(notification.resourceRef, conv.id));
    expect(notes).toHaveLength(1);
    expect(notes[0]?.type).toBe("escalation");
    const mappings = await db
      .select()
      .from(chatwootMapping)
      .where(eq(chatwootMapping.conversationId, conv.id));
    expect(mappings).toHaveLength(0);

    await chatTurn(conv.id, "Still waiting");
    expect(spy.modelCalls).toHaveLength(0);
  });

  it("a handoff that leaves an email creates the conversation's lead, once (#240)", async () => {
    const conv = await seedConversation("active");
    const escalate = (visitorEmail: string, visitorName?: string) =>
      executeConversationEscalation({
        workspaceId: ORG_A,
        agentId: agentRow.id,
        conversationId: conv.id,
        reason: "user_request",
        locale: "en",
        visitorEmail,
        visitorName,
      });
    await escalate("Huda@Example.com", "Huda");
    const leadsOf = () =>
      db
        .select()
        .from(lead)
        .where(
          and(eq(lead.workspaceId, ORG_A), eq(lead.conversationId, conv.id)),
        );
    const [first, ...rest] = await leadsOf();
    expect(rest).toHaveLength(0);
    expect(first).toMatchObject({
      email: "huda@example.com",
      name: "Huda",
      agentId: agentRow.id,
      metadata: { capturedBy: "handoff" },
    });
    expect((await readConversation(conv.id)).leadCaptured).toBe(true);

    // Asking again (already waiting) with the same details: still one lead.
    await escalate("huda@example.com", "Huda");
    expect(await leadsOf()).toHaveLength(1);
    // A corrected address updates the same lead.
    await escalate("huda.a@example.com");
    const after = await leadsOf();
    expect(after).toHaveLength(1);
    expect(after[0]?.id).toBe(first?.id);
    expect(after[0]?.email).toBe("huda.a@example.com");
  });

  it("a handoff without an email creates no lead", async () => {
    const conv = await seedConversation("active");
    await executeConversationEscalation({
      workspaceId: ORG_A,
      agentId: agentRow.id,
      conversationId: conv.id,
      reason: "user_request",
      locale: "en",
    });
    expect(
      await db.select().from(lead).where(eq(lead.conversationId, conv.id)),
    ).toHaveLength(0);
  });

  it("keeps the Chatwoot path unchanged when that provider is selected", async () => {
    const conv = await seedConversation("active");
    const sent: string[] = [];
    const chatwoot: IEscalationProvider = {
      checkAvailability: async () => ({ available: true, onlineAgents: 2 }),
      createHandoff: async () => ({
        externalConversationId: `cw-${RUN_ID}`,
        inboxId: "inbox-1",
        status: "assigned",
        available: true,
        onlineAgents: 2,
      }),
      sendMessage: async (_ws, _ext, text) => {
        sent.push(text);
      },
      verifyWebhookSignature: () => true,
    };

    const result = await executeConversationEscalation({
      workspaceId: ORG_A,
      agentId: agentRow.id,
      conversationId: conv.id,
      reason: "user_request",
      locale: "en",
      chatwootAdapter: chatwoot,
    });
    expect(result).toMatchObject({
      status: "escalated",
      handoffStatus: "assigned",
      externalConversationId: `cw-${RUN_ID}`,
    });
    expect(result.statusMessage).toContain("Connecting you with a human");
    expect((await readConversation(conv.id)).status).toBe("escalated");
    const [mapping] = await db
      .select()
      .from(chatwootMapping)
      .where(eq(chatwootMapping.conversationId, conv.id));
    expect(mapping?.chatwootConversationId).toBe(`cw-${RUN_ID}`);

    const res = await executeGroundedChatTurn({
      foundAgent: agentRow,
      workspaceId: ORG_A,
      visitorId: "",
      channel: "widget",
      waitUntil,
      conversationId: conv.id,
      messages: [{ role: "user", content: "Forward me please" }],
      chatwootAdapter: chatwoot,
    });
    expect(res.headers.get("X-Escalated")).toBe("true");
    expect(await res.text()).toContain(
      "Your message has been sent to our human support team.",
    );
    expect(sent).toEqual(["Forward me please"]);
    expect(spy.modelCalls).toHaveLength(0);
  });

  it("re-forwards a retried escalated message whose forward failed, once (#400)", async () => {
    const { conv, adapter, state } = await seedChatwootEscalation("refwd");
    state.failNext = true;
    await expect(
      executeGroundedChatTurn({
        foundAgent: agentRow,
        workspaceId: ORG_A,
        visitorId: "",
        channel: "widget",
        waitUntil,
        conversationId: conv.id,
        messages: [{ role: "user", content: "Is anyone there?" }],
        chatwootAdapter: adapter,
      }),
    ).rejects.toThrow("Chatwoot unavailable");
    expect(state.sent).toEqual([]);
    const stored = (await messagesOf(conv.id)).find(
      (m) => m.senderType === "visitor",
    );
    expect(stored?.metadata?.chatwootForwardedAt).toBeUndefined();

    const res = await retryTurn(conv.id, stored!.id, adapter);
    expect(res.headers.get("X-Escalated")).toBe("true");
    expect(await res.text()).toContain(
      "Your message has been sent to our human support team.",
    );
    expect(state.sent).toEqual(["Is anyone there?"]);
    const [forwarded] = await db
      .select()
      .from(message)
      .where(eq(message.id, stored!.id));
    expect(forwarded?.metadata?.chatwootForwardedAt).toEqual(
      expect.any(String),
    );

    // A second retry finds the stored acknowledgement: nothing is re-sent.
    const again = await retryTurn(conv.id, stored!.id, adapter);
    expect(await again.text()).toContain(
      "Your message has been sent to our human support team.",
    );
    expect(state.sent).toEqual(["Is anyone there?"]);
    const replies = (await messagesOf(conv.id)).filter(
      (m) => m.metadata?.replyTo === stored!.id,
    );
    expect(replies).toHaveLength(1);
    expect(spy.modelCalls).toHaveLength(0);
  });

  it("does not post an already forwarded message to Chatwoot again on retry (#400)", async () => {
    const { conv, adapter, state } = await seedChatwootEscalation("fwd");
    // Forwarded, but the acknowledgement was never stored (the request died).
    const [stored] = await db
      .insert(message)
      .values({
        conversationId: conv.id,
        senderType: "visitor",
        content: "Already with staff",
        metadata: { chatwootForwardedAt: new Date().toISOString() },
      })
      .returning();

    const res = await retryTurn(conv.id, stored!.id, adapter);
    expect(res.headers.get("X-Escalated")).toBe("true");
    expect(await res.text()).toContain(
      "Your message has been sent to our human support team.",
    );
    expect(state.sent).toEqual([]);
    expect(spy.modelCalls).toHaveLength(0);
  });

  it("stores no acknowledgement while another request is still forwarding (#400)", async () => {
    const { conv, adapter, state } = await seedChatwootEscalation("inflight");
    // The first request claimed it and is still waiting on Chatwoot.
    const [stored] = await db
      .insert(message)
      .values({
        conversationId: conv.id,
        senderType: "visitor",
        content: "Still sending",
        metadata: { chatwootForwardingAt: new Date().toISOString() },
      })
      .returning();

    await retryTurn(conv.id, stored!.id, adapter);
    expect(state.sent).toEqual([]);
    const acks = (await messagesOf(conv.id)).filter(
      (m) => m.metadata?.replyTo === stored!.id,
    );
    expect(acks).toHaveLength(0);

    // That send failed and released its claim: the next retry forwards it.
    await db
      .update(message)
      .set({ metadata: {} })
      .where(eq(message.id, stored!.id));
    const res = await retryTurn(conv.id, stored!.id, adapter);
    expect(await res.text()).toContain(
      "Your message has been sent to our human support team.",
    );
    expect(state.sent).toEqual(["Still sending"]);
    expect(spy.modelCalls).toHaveLength(0);
  });
});
