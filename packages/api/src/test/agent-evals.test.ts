/**
 * Issue #511: simulated-customer tests before publishing. Owners write
 * scenarios per agent; a run plays each one against the draft (latest)
 * version with the offline model (never a paid provider) and stores the
 * scores for that version; an owner setting blocks publishing until the
 * version's latest run passed. Also covers roles and cross-tenant ids.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, desc, eq, inArray } from "@workspace/db";
import {
  agent,
  agentEvalRun,
  agentEvalScenario,
  agentRelease,
  agentVersion,
  aiCostEvent,
  contact,
  conversation,
  message,
  messageFeedback,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { createDeterministicModelGateway } from "../modules/chat/model-gateway";
import { createScriptedCustomerSimulator } from "../modules/evaluations/scenario-play";
import {
  EVAL_RUN_STALE_MS,
  executeEvalRun,
  hasPassingEvalRun,
} from "../modules/evaluations/scenario-runner";
import { drainIngestionJobs } from "./knowledge-worker";

import type { IModelGateway } from "../modules/core/contracts";

// Tests never reach a paid provider: the chat side always runs offline.
vi.mock("../modules/ai/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../modules/ai/provider")>()),
  isChatLive: () => false,
}));

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);

const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

const actors: Record<
  "owner" | "admin" | "member" | "outsider",
  Actor | undefined
> = {
  owner: undefined,
  admin: undefined,
  member: undefined,
  outsider: undefined,
};

function as(role: keyof typeof actors): Actor {
  const actor = actors[role];
  if (!actor) throw new Error(`${role} is not signed in`);
  return actor;
}

let workspaceId = "";
let agentId = "";
let otherWorkspaceId = "";
let otherAgentId = "";
let otherScenarioId = "";
let otherRunId = "";

const runSchema = z.object({
  id: z.string(),
  versionId: z.string(),
  status: z.enum(["running", "passed", "failed", "errored"]),
  simulator: z.enum(["fake", "live"]),
  scenarioCount: z.number(),
  passedCount: z.number(),
});

const resultSchema = z.object({
  scenarioId: z.string(),
  expectedOutcome: z.string(),
  goalReached: z.boolean(),
  grounded: z.boolean(),
  handedOff: z.boolean(),
  passed: z.boolean(),
  transcript: z.array(
    z.object({ role: z.enum(["customer", "agent"]), content: z.string() }),
  ),
});

const evalsPath = (path = "", workspace = workspaceId, agentRef = agentId) =>
  `/api/organizations/${workspace}/agents/${agentRef}/evals${path}`;

async function call(
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return appRouter.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      cookie: actor.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
}

async function signIn(label: string): Promise<Actor> {
  const email = `evals-${label}-${RUN_ID}@example.com`;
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

async function createWorkspace(label: string, ownerId: string) {
  const created = await auth.api.createOrganization({
    body: {
      name: `Evals ${label} ${RUN_ID}`,
      slug: `evals-${label}-${RUN_ID}`,
      userId: ownerId,
    },
  });
  if (!created) throw new Error(`Failed to create workspace ${label}`);
  orgIds.push(created.id);
  return created.id;
}

const ANSWERED = {
  name: "Opening hours",
  persona: "A busy parent who wants a quick answer",
  dialect: "english",
  goal: "When does the store open?",
  expectedOutcome: "answered",
  expectedAnswer: "9am",
} as const;

const DECLINED = {
  name: "Off-topic question",
  persona: "A curious visitor",
  dialect: "saudi",
  goal: "وش رايك في مباراة الهلال امس؟",
  expectedOutcome: "declined",
} as const;

const HANDOFF = {
  name: "Wants a person",
  persona: "An upset customer whose order is late",
  dialect: "saudi",
  goal: "طلبي متأخر",
  expectedOutcome: "handed_off",
} as const;

async function createScenario(body: object): Promise<string> {
  const res = await call(as("admin"), "POST", evalsPath("/scenarios"), body);
  expect(res.status).toBe(201);
  const { scenario } = z
    .object({ scenario: z.object({ id: z.string() }) })
    .parse(await res.json());
  return scenario.id;
}

async function startRun(actor: Actor = as("admin")) {
  const res = await call(actor, "POST", evalsPath("/runs"));
  expect(res.status).toBe(202);
  return z.object({ run: runSchema }).parse(await res.json()).run;
}

/** Polls the run until it finished (the offline run takes milliseconds). */
async function waitForRun(runId: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const res = await call(as("member"), "GET", evalsPath(`/runs/${runId}`));
    expect(res.status).toBe(200);
    const { run } = z
      .object({
        run: runSchema.extend({ results: z.array(resultSchema) }),
      })
      .parse(await res.json());
    if (run.status !== "running") return run;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("The run did not finish");
}

async function latestVersionId(): Promise<string> {
  const [latest] = await db
    .select({ id: agentVersion.id })
    .from(agentVersion)
    .where(eq(agentVersion.agentId, agentId))
    .orderBy(desc(agentVersion.versionNumber))
    .limit(1);
  if (!latest) throw new Error("The agent has no version");
  return latest.id;
}

function publish() {
  return call(
    as("owner"),
    "POST",
    `/api/organizations/${workspaceId}/agents/${agentId}/releases`,
    {
      changelog: "Publish from the evals test",
    },
  );
}

/**
 * The offline gateway, plus a handoff: like a live model, it emits the
 * escalate directive when the customer asks for a person.
 */
function createEscalatingGateway(): IModelGateway {
  const offline = createDeterministicModelGateway();
  return {
    calculateCost: (...args) => offline.calculateCost(...args),
    async streamText(input) {
      const last = input.messages.at(-1)?.content ?? "";
      if (!/موظف|person/i.test(last)) return offline.streamText(input);
      const raw =
        "أبشر، بحولك لأحد الزملاء الحين.\n[[ESCALATE:CUSTOMER_REQUEST]]";
      await input.onFinish?.({
        model: input.model,
        text: raw,
        promptTokens: 1,
        completionTokens: 1,
        durationMs: 1,
        ttftMs: 1,
      });
      return {
        toUIMessageStreamResponse: () => new Response(null),
        textStream: (async function* () {
          yield "أبشر، بحولك لأحد الزملاء الحين.";
        })(),
        getMetrics: async () => ({
          promptTokens: 1,
          completionTokens: 1,
          estimatedCostUsd: 0,
          latencyMs: 1,
        }),
      };
    },
  };
}

describe("simulated-customer tests (issue #511)", () => {
  beforeAll(async () => {
    actors.owner = await signIn("owner");
    actors.admin = await signIn("admin");
    actors.member = await signIn("member");
    actors.outsider = await signIn("outsider");
    workspaceId = await createWorkspace("a", as("owner").id);
    for (const role of ["admin", "member"] as const) {
      await auth.api.addMember({
        body: { userId: as(role).id, organizationId: workspaceId, role },
      });
    }

    const created = await call(
      as("owner"),
      "POST",
      `/api/organizations/${workspaceId}/agents`,
      { name: "Store helper", language: "en" },
    );
    if (created.status !== 201) {
      throw new Error(`Creating the agent failed: ${created.status}`);
    }
    agentId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await created.json()).agent.id;
    const source = await call(
      as("owner"),
      "POST",
      `/api/organizations/${workspaceId}/agents/${agentId}/sources/inline`,
      {
        name: "store-hours.md",
        type: "file",
        contentType: "text/markdown",
        content:
          "# Store hours\n\nThe store opens at 9am every day and closes at 10pm.",
      },
    );
    if (source.status !== 202) {
      throw new Error(`Adding the source failed: ${source.status}`);
    }
    const ingested = await drainIngestionJobs(workspaceId);
    if (
      ingested.length === 0 ||
      !ingested.every((job) => job.status === "ready")
    ) {
      throw new Error("The source did not become ready");
    }

    // Workspace B: an agent with a scenario and a run A must never reach.
    otherWorkspaceId = await createWorkspace("b", as("outsider").id);
    const [otherAgent] = await db
      .insert(agent)
      .values({
        workspaceId: otherWorkspaceId,
        name: "Other agent",
        slug: `evals-other-${RUN_ID}`,
      })
      .returning();
    otherAgentId = otherAgent!.id;
    const [otherVersion] = await db
      .insert(agentVersion)
      .values({
        agentId: otherAgentId,
        versionNumber: 1,
        systemPrompt: "Be helpful.",
        refusalPhrase: "I don't know.",
      })
      .returning();
    const [otherScenario] = await db
      .insert(agentEvalScenario)
      .values({
        workspaceId: otherWorkspaceId,
        agentId: otherAgentId,
        ...ANSWERED,
      })
      .returning();
    otherScenarioId = otherScenario!.id;
    const [otherRun] = await db
      .insert(agentEvalRun)
      .values({
        workspaceId: otherWorkspaceId,
        agentId: otherAgentId,
        versionId: otherVersion!.id,
        status: "passed",
        simulator: "fake",
      })
      .returning();
    otherRunId = otherRun!.id;
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length > 0) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  it("lets admins write scenarios and members read them", async () => {
    const refused = await call(
      as("member"),
      "POST",
      evalsPath("/scenarios"),
      ANSWERED,
    );
    expect(refused.status).toBe(403);
    const invalid = await call(as("admin"), "POST", evalsPath("/scenarios"), {
      ...ANSWERED,
      dialect: "klingon",
    });
    expect(invalid.status).toBe(422);
    const noRun = await call(as("admin"), "POST", evalsPath("/runs"));
    expect(noRun.status).toBe(422);
    expect(await noRun.json()).toMatchObject({ code: "eval.no_scenarios" });

    const id = await createScenario({ ...ANSWERED, name: "Draft" });
    const renamed = await call(
      as("admin"),
      "PATCH",
      evalsPath(`/scenarios/${id}`),
      { name: "Renamed", maxTurns: 2 },
    );
    expect(renamed.status).toBe(200);
    const list = await call(as("member"), "GET", evalsPath("/scenarios"));
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      scenarios: [{ id, name: "Renamed", maxTurns: 2, dialect: "english" }],
    });
    const removed = await call(
      as("admin"),
      "DELETE",
      evalsPath(`/scenarios/${id}`),
    );
    expect(removed.status).toBe(200);
    const after = await call(as("member"), "GET", evalsPath("/scenarios"));
    expect(await after.json()).toEqual({ scenarios: [] });
  });

  it("plays every scenario against the draft version offline and stores the scores for it", async () => {
    await createScenario(ANSWERED);
    await createScenario(DECLINED);
    const versionId = await latestVersionId();

    const memberRun = await call(as("member"), "POST", evalsPath("/runs"));
    expect(memberRun.status).toBe(403);
    const started = await startRun();
    expect(started).toMatchObject({
      status: "running",
      simulator: "fake",
      versionId,
      scenarioCount: 2,
    });
    const run = await waitForRun(started.id);

    expect(run.results.map((r) => r.expectedOutcome)).toEqual([
      "answered",
      "declined",
    ]);
    const [answered, declined] = run.results;
    expect(answered).toMatchObject({
      goalReached: true,
      grounded: true,
      handedOff: false,
      passed: true,
    });
    expect(answered?.transcript[0]).toEqual({
      role: "customer",
      content: ANSWERED.goal,
    });
    expect(answered?.transcript[1]?.content).toContain("9am");
    expect(declined).toMatchObject({ goalReached: true, passed: true });
    expect(run).toMatchObject({
      status: "passed",
      scenarioCount: 2,
      passedCount: 2,
    });

    const list = await call(as("member"), "GET", evalsPath("/runs"));
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      runs: [{ id: run.id, versionId, versionNumber: 1, status: "passed" }],
      latestVersion: { id: versionId, versionNumber: 1 },
      blockPublishOnFailedEval: false,
      latestVersionPassed: true,
    });
  });

  it("scores a handoff the agent version makes when the customer asks for a person", async () => {
    const scenarioId = await createScenario(HANDOFF);
    const [run] = await db
      .insert(agentEvalRun)
      .values({
        workspaceId,
        agentId,
        versionId: await latestVersionId(),
        simulator: "fake",
      })
      .returning();
    await executeEvalRun({
      runId: run!.id,
      gateway: createEscalatingGateway(),
    });
    const stored = await waitForRun(run!.id);
    const handoff = stored.results.find((r) => r.scenarioId === scenarioId);
    expect(handoff).toMatchObject({
      handedOff: true,
      goalReached: true,
      passed: true,
    });
    expect(handoff?.transcript.at(-2)?.content).toBe("ابي اكلم موظف لو سمحت");
    await db
      .delete(agentEvalScenario)
      .where(eq(agentEvalScenario.id, scenarioId));
  });

  it("stops a run closed while it plays without storing its scores", async () => {
    const [run] = await db
      .insert(agentEvalRun)
      .values({
        workspaceId,
        agentId,
        versionId: await latestVersionId(),
        simulator: "fake",
      })
      .returning();
    const scripted = createScriptedCustomerSimulator();
    let closed = false;
    await executeEvalRun({
      runId: run!.id,
      simulator: {
        async nextMessage(input) {
          if (!closed) {
            // As POST /runs does to a run gone quiet: another run takes over.
            closed = true;
            await db
              .update(agentEvalRun)
              .set({ status: "errored", completedAt: new Date() })
              .where(eq(agentEvalRun.id, run!.id));
          }
          return scripted.nextMessage(input);
        },
      },
    });
    const [stored] = await db
      .select()
      .from(agentEvalRun)
      .where(eq(agentEvalRun.id, run!.id));
    expect(stored).toMatchObject({ status: "errored", results: [] });
  });

  it("stops a live run at the workspace's spend cap", async () => {
    const [cost] = await db
      .insert(aiCostEvent)
      .values({
        workspaceId,
        agentId,
        model: "test-model",
        promptTokens: 1,
        completionTokens: 1,
        estimatedCostUsd: "9999.000000",
      })
      .returning({ id: aiCostEvent.id });
    try {
      const [run] = await db
        .insert(agentEvalRun)
        .values({
          workspaceId,
          agentId,
          versionId: await latestVersionId(),
          simulator: "live",
        })
        .returning();
      // Offline both sides: only the cap check is live here.
      await executeEvalRun({
        runId: run!.id,
        gateway: createDeterministicModelGateway(),
        simulator: createScriptedCustomerSimulator(),
      });
      const [stored] = await db
        .select()
        .from(agentEvalRun)
        .where(eq(agentEvalRun.id, run!.id));
      expect(stored).toMatchObject({ status: "errored", results: [] });
    } finally {
      await db.delete(aiCostEvent).where(eq(aiCostEvent.id, cost!.id));
    }
  });

  it("blocks publishing on a version without a passing run once the owner turns the gate on", async () => {
    const adminToggle = await call(as("admin"), "PUT", evalsPath("/settings"), {
      blockPublishOnFailedEval: true,
    });
    expect(adminToggle.status).toBe(403);
    const toggled = await call(as("owner"), "PUT", evalsPath("/settings"), {
      blockPublishOnFailedEval: true,
    });
    expect(toggled.status).toBe(200);
    expect(await toggled.json()).toEqual({ blockPublishOnFailedEval: true });

    // A new draft version: the passing run was for version 1.
    const edited = await call(
      as("owner"),
      "PATCH",
      `/api/organizations/${workspaceId}/agents/${agentId}`,
      { systemPrompt: "You help store customers. Be brief." },
    );
    expect(edited.status).toBe(200);
    const versionId = await latestVersionId();

    const neverRun = await publish();
    expect(neverRun.status).toBe(422);
    expect(await neverRun.json()).toMatchObject({
      code: "agent.eval_gate_failed",
    });

    // The version's latest finished run decides. Scenarios last changed
    // before these runs.
    const now = Date.now();
    const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000);
    await db
      .update(agentEvalScenario)
      .set({ updatedAt: minutesAgo(30) })
      .where(eq(agentEvalScenario.agentId, agentId));
    await db.insert(agentEvalRun).values({
      workspaceId,
      agentId,
      versionId,
      status: "passed",
      simulator: "fake",
      createdAt: minutesAgo(20),
      heartbeatAt: minutesAgo(19),
      completedAt: minutesAgo(19),
    });
    expect(await hasPassingEvalRun(agentId, versionId)).toBe(true);

    // A later run cut off mid-play (no heartbeat) counts as errored...
    await db.insert(agentEvalRun).values({
      workspaceId,
      agentId,
      versionId,
      simulator: "fake",
      createdAt: minutesAgo(15),
      heartbeatAt: new Date(now - EVAL_RUN_STALE_MS - 60_000),
    });
    expect(await hasPassingEvalRun(agentId, versionId)).toBe(false);

    // ...as a later failure does.
    await db.insert(agentEvalRun).values({
      workspaceId,
      agentId,
      versionId,
      status: "failed",
      simulator: "fake",
      createdAt: minutesAgo(1),
      heartbeatAt: minutesAgo(1),
      completedAt: minutesAgo(1),
    });
    const failed = await publish();
    expect(failed.status).toBe(422);

    // A fresh passing run closes the cut-off one and unblocks...
    const run = await waitForRun((await startRun(as("owner"))).id);
    expect(run).toMatchObject({ status: "passed", versionId });
    expect(await hasPassingEvalRun(agentId, versionId)).toBe(true);

    // ...until a scenario changes: its pass predates the new scenario.
    const [scenario] = await db
      .select({ id: agentEvalScenario.id })
      .from(agentEvalScenario)
      .where(eq(agentEvalScenario.agentId, agentId))
      .limit(1);
    const renamed = await call(
      as("admin"),
      "PATCH",
      evalsPath(`/scenarios/${scenario!.id}`),
      { name: "Opening hours (weekdays)" },
    );
    expect(renamed.status).toBe(200);
    const stale = await publish();
    expect(stale.status).toBe(422);
    expect(await stale.json()).toMatchObject({
      code: "agent.eval_gate_failed",
    });

    const rerun = await waitForRun((await startRun(as("owner"))).id);
    expect(rerun).toMatchObject({ status: "passed", versionId });
    const published = await publish();
    expect(published.status).toBe(201);

    const [stored] = await db
      .select({ gate: agent.blockPublishOnFailedEval })
      .from(agent)
      .where(eq(agent.id, agentId));
    expect(stored?.gate).toBe(true);
  });

  it("publishes freely with the gate off", async () => {
    const off = await call(as("owner"), "PUT", evalsPath("/settings"), {
      blockPublishOnFailedEval: false,
    });
    expect(off.status).toBe(200);
    await call(
      as("owner"),
      "PATCH",
      `/api/organizations/${workspaceId}/agents/${agentId}`,
      { systemPrompt: "You help store customers." },
    );
    expect((await publish()).status).toBe(201);
  });

  it("turns rated conversations into test cases and scores the draft against the live version (issue #611)", async () => {
    // The previous test published a release; edit the draft so they differ.
    const edited = await call(
      as("owner"),
      "PATCH",
      `/api/organizations/${workspaceId}/agents/${agentId}`,
      { systemPrompt: "You help store customers. Be brief." },
    );
    expect(edited.status).toBe(200);

    const [customer] = await db
      .insert(contact)
      .values({
        workspaceId,
        name: "Sara Al-Qahtani",
        email: "sara.q@example.com",
        phone: "+966501234567",
      })
      .returning();
    const conversationIn = async (workspace: string, agentRef: string) => {
      const [row] = await db
        .insert(conversation)
        .values({
          workspaceId: workspace,
          agentId: agentRef,
          contactId: workspace === workspaceId ? customer!.id : null,
          visitorId: `vis_611_${crypto.randomUUID().slice(0, 6)}`,
          channel: "widget",
        })
        .returning();
      return row!.id;
    };
    const rated = await conversationIn(workspaceId, agentId);
    const thumbed = await conversationIn(workspaceId, agentId);
    await db.insert(message).values([
      {
        conversationId: rated,
        senderType: "visitor",
        content: "Hi, I'm Sara. When does the store open?",
        createdAt: new Date(Date.now() - 3000),
      },
      {
        conversationId: rated,
        senderType: "agent",
        content: "I don't know.",
        createdAt: new Date(Date.now() - 2000),
      },
      {
        conversationId: rated,
        senderType: "visitor",
        content: "Email me at sara.q@example.com or call 0501234567",
        createdAt: new Date(Date.now() - 1000),
      },
    ]);
    const [thumbedReply] = await db
      .insert(message)
      .values([
        { conversationId: thumbed, senderType: "visitor", content: "Hours?" },
        { conversationId: thumbed, senderType: "agent", content: "9am [1]" },
      ])
      .returning();

    const save = (actor: Actor, conversationId: string) =>
      call(actor, "POST", evalsPath("/scenarios/from-conversation"), {
        conversationId,
        expectedOutcome: "answered",
        expectedAnswer: "9am",
      });

    // Nobody rated it yet: nothing to learn from.
    const unrated = await save(as("admin"), rated);
    expect(unrated.status).toBe(422);
    expect(await unrated.json()).toMatchObject({
      code: "eval.conversation_not_rated",
    });

    // Any member marks the AI's handling good or bad; it is stored per
    // conversation next to the customer's CSAT.
    const mark = await call(
      as("member"),
      "PATCH",
      `/api/organizations/${workspaceId}/inbox/conversations/${rated}`,
      { ownerRating: "down" },
    );
    expect(mark.status).toBe(200);
    expect(await mark.json()).toMatchObject({
      conversation: { ownerRating: "down", csatRating: null },
    });
    const [markedRow] = await db
      .select()
      .from(conversation)
      .where(eq(conversation.id, rated));
    expect(markedRow).toMatchObject({
      ownerRating: "down",
      ownerRatedBy: as("member").id,
    });
    expect(markedRow?.ownerRatedAt).toBeInstanceOf(Date);

    // Saving a case is an admin's job; personal data never reaches it.
    expect((await save(as("member"), rated)).status).toBe(403);
    const saved = await save(as("admin"), rated);
    expect(saved.status).toBe(201);
    const { scenario: savedCase, verdict } = z
      .object({
        scenario: z.object({
          id: z.string(),
          customerTurns: z.array(z.string()),
          sourceConversationId: z.string(),
          maxTurns: z.number(),
          dialect: z.string(),
          name: z.string(),
          persona: z.string(),
        }),
        verdict: z.enum(["good", "bad"]),
      })
      .parse(await saved.json());
    expect(verdict).toBe("bad");
    expect(savedCase).toMatchObject({
      customerTurns: [
        "Hi, I'm •••. When does the store open?",
        "Email me at ••• or call •••",
      ],
      sourceConversationId: rated,
      maxTurns: 2,
      dialect: "english",
    });
    expect(JSON.stringify(savedCase)).not.toMatch(/Sara|sara|0501234567/);

    // Once per conversation.
    expect((await save(as("admin"), rated)).status).toBe(409);

    // A customer's thumbs-down rates a conversation too.
    await db.insert(messageFeedback).values({
      workspaceId,
      agentId,
      conversationId: thumbed,
      messageId: thumbedReply!.id,
      rating: "down",
    });
    const fromThumbs = await save(as("admin"), thumbed);
    expect(fromThumbs.status).toBe(201);
    expect(await fromThumbs.json()).toMatchObject({ verdict: "bad" });

    // Another workspace's conversation is never reached.
    const otherConversation = await conversationIn(
      otherWorkspaceId,
      otherAgentId,
    );
    await db
      .update(conversation)
      .set({ ownerRating: "down" })
      .where(eq(conversation.id, otherConversation));
    expect((await save(as("admin"), otherConversation)).status).toBe(404);

    // The run plays each feedback case on the draft and on the live
    // release's version, and compares the two.
    const run = await waitForRun((await startRun()).id);
    const [live] = await db
      .select({ versionId: agentRelease.versionId })
      .from(agentRelease)
      .where(eq(agentRelease.agentId, agentId))
      .orderBy(desc(agentRelease.publishedAt))
      .limit(1);
    expect(run.versionId).not.toBe(live!.versionId);
    const res = await call(as("member"), "GET", evalsPath(`/runs/${run.id}`));
    expect(res.status).toBe(200);
    const detail = z
      .object({
        run: z.object({
          baselineVersionId: z.string().nullable(),
          results: z.array(
            resultSchema.extend({
              name: z.string(),
              baseline: z.object({ passed: z.boolean() }).optional(),
            }),
          ),
        }),
        feedbackComparison: z.object({
          baselineVersionNumber: z.number(),
          changedFields: z.array(z.string()),
          cases: z.number(),
          errored: z.number(),
          candidatePassed: z.number(),
          baselinePassed: z.number(),
          regressions: z.array(z.string()),
          fixes: z.array(z.string()),
        }),
      })
      .parse(await res.json());
    expect(detail.run.baselineVersionId).toBe(live!.versionId);
    expect(
      detail.feedbackComparison.cases + detail.feedbackComparison.errored,
    ).toBe(2);
    expect(detail.feedbackComparison.changedFields).toContain("systemPrompt");
    const replayed = detail.run.results.find(
      (result) => result.scenarioId === savedCase.id,
    );
    expect(replayed?.baseline).toBeDefined();
    // Privacy: the stored result keeps no name quoting the customer.
    expect(replayed?.name).toBe(`Feedback case ${savedCase.id.slice(0, 8)}`);
    // Privacy: a feedback case's chat is not kept with the run.
    expect(replayed?.transcript).toEqual([]);
    // Simulated scenarios are not compared.
    expect(
      detail.run.results.filter((result) => result.baseline === undefined),
    ).toHaveLength(detail.run.results.length - 2);

    // The replay follows the customer's messages: those inputs are fixed.
    const casePath = evalsPath(`/scenarios/${savedCase.id}`);
    const reopened = await call(as("admin"), "PATCH", casePath, {
      openingMessage: "Something the customer never said",
    });
    expect(reopened.status).toBe(422);
    expect(await reopened.json()).toMatchObject({
      code: "eval.feedback_case_replay_fixed",
    });
    expect(
      (
        await call(as("admin"), "PATCH", casePath, {
          name: "Opening hours (rated bad)",
          maxTurns: savedCase.maxTurns,
        })
      ).status,
    ).toBe(200);

    // Erasing the conversation erases its case.
    await db.delete(conversation).where(eq(conversation.id, rated));
    const left = await db
      .select({ id: agentEvalScenario.id })
      .from(agentEvalScenario)
      .where(eq(agentEvalScenario.id, savedCase.id));
    expect(left).toHaveLength(0);
  });

  it("refuses outsiders and never reaches another workspace's agent, scenarios or runs", async () => {
    const outsider = await call(as("outsider"), "GET", evalsPath("/scenarios"));
    expect(outsider.status).toBe(403);

    const otherAgentPaths = [
      ["GET", evalsPath("/scenarios", workspaceId, otherAgentId)],
      ["POST", evalsPath("/runs", workspaceId, otherAgentId)],
      ["GET", evalsPath("/runs", workspaceId, otherAgentId)],
      ["GET", evalsPath(`/runs/${otherRunId}`, workspaceId, otherAgentId)],
      ["PUT", evalsPath("/settings", workspaceId, otherAgentId)],
    ] as const;
    for (const [method, path] of otherAgentPaths) {
      const res = await call(as("owner"), method, path, {
        blockPublishOnFailedEval: false,
      });
      expect({ method, path, status: res.status }).toEqual({
        method,
        path,
        status: 404,
      });
    }

    // A's own agent with B's child ids.
    const ownAgentPaths = [
      [
        "PATCH",
        evalsPath(`/scenarios/${otherScenarioId}`),
        { name: "Hijacked" },
      ],
      ["DELETE", evalsPath(`/scenarios/${otherScenarioId}`), undefined],
      ["GET", evalsPath(`/runs/${otherRunId}`), undefined],
    ] as const;
    for (const [method, path, body] of ownAgentPaths) {
      const res = await call(as("owner"), method, path, body);
      expect({ method, status: res.status }).toEqual({ method, status: 404 });
    }

    const [scenario] = await db
      .select()
      .from(agentEvalScenario)
      .where(eq(agentEvalScenario.id, otherScenarioId));
    expect(scenario?.name).toBe(ANSWERED.name);
    const otherRuns = await db
      .select()
      .from(agentEvalRun)
      .where(
        and(
          eq(agentEvalRun.agentId, otherAgentId),
          eq(agentEvalRun.workspaceId, otherWorkspaceId),
        ),
      );
    expect(otherRuns).toHaveLength(1);
    const [otherAgent] = await db
      .select({ gate: agent.blockPublishOnFailedEval })
      .from(agent)
      .where(eq(agent.id, otherAgentId));
    expect(otherAgent?.gate).toBe(false);
  });
});
