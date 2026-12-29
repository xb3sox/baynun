import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent as agentTable,
  agentVersion,
  aiCostEvent,
  auditEvent,
  customer,
  dataSource,
  ingestionJob,
  organization,
  subscription,
  user,
  workspaceAbuseConfig,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  composeAgentTemplate,
  HttpStatusCode,
} from "@workspace/shared/constants";
import { generateId, HttpException } from "@workspace/shared/utils";

import { appRouter } from "../index";
import { resetAbuseServiceCaches } from "../modules/abuse/service";
import { AGENT_SLUG_PATTERN } from "../modules/agents/slug";
import { resolveWorkspaceEntitlements } from "../modules/billing/entitlements";
import {
  claimAndProcessNextJob,
  INGEST_REFUSED,
} from "../modules/knowledge/indexer";

// The URL-first flow queues the site through the crawl endpoint and the
// worker reads it. No outbound network in tests: the seed check skips DNS and
// the crawler is replaced with fixed pages (an unreachable site times out).
const crawlCalls = vi.hoisted(() => ({
  count: 0,
  lastSeed: "",
  lastMaxPages: undefined as number | undefined,
  /** Makes every reading of this seed time out. */
  failSeed: "",
}));
// Live (billable) embedding is switched on only for the spend-cap case.
const embeddingLive = vi.hoisted(() => ({ value: false }));
vi.mock("../modules/ai/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../modules/ai/provider")>()),
  isEmbeddingLive: () => embeddingLive.value,
}));
vi.mock("../modules/knowledge/crawler", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/knowledge/crawler")>();
  return {
    ...actual,
    // `.invalid` names go through the real seed check with a resolver that
    // answers like getaddrinfo for a name that does not exist (no real DNS).
    resolveCrawlSeed: async (seedUrl: string) =>
      new URL(seedUrl).hostname.endsWith(".invalid")
        ? actual.resolveCrawlSeed(seedUrl, {
            resolveDns: (hostname) =>
              Promise.reject(
                Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
                  code: "ENOTFOUND",
                }),
              ),
          })
        : {
            seedUrl: actual.canonicalizeUrl(seedUrl),
            origin: new URL(seedUrl).origin,
          },
    crawlWebsite: async ({
      seedUrl,
      maxPages,
    }: {
      seedUrl: string;
      maxPages?: number;
    }) => {
      crawlCalls.count += 1;
      crawlCalls.lastSeed = seedUrl;
      crawlCalls.lastMaxPages = maxPages;
      if (
        seedUrl.includes("down.example") ||
        (crawlCalls.failSeed !== "" && seedUrl === crawlCalls.failSeed)
      ) {
        throw new HttpException(HttpStatusCode.GATEWAY_TIMEOUT, {
          code: "http.timeout",
          message: "Request timed out",
        });
      }
      return {
        seedUrl,
        origin: new URL(seedUrl).origin,
        skippedCount: 1,
        pages: [
          {
            url: seedUrl,
            depth: 0,
            title: "Acme Dental | Riyadh clinic",
            textContent:
              "Acme Dental is open Sunday to Thursday from 9am to 9pm. Cleaning costs 250 SAR.",
            contentType: "text/html",
          },
          {
            url: `${seedUrl}pricing`,
            depth: 1,
            title: "Pricing",
            textContent: "Whitening starts at 900 SAR.",
            contentType: "text/html",
          },
        ],
      };
    },
  };
});

const ORIGIN = "http://localhost:3000";
const STARTER_MONTHLY_VARIANT = "starter-month-sar";
const GROWTH_MONTHLY_VARIANT = "growth-month-sar";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

async function signIn(label: string, options: { verified: boolean }) {
  const email = `create-flow-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  createdUserIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, signUp.user.id));
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!options.verified) {
    // Sign-in needs a verified email; flip it afterwards and skip the cookie
    // cache so the write gate reads the database row.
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
  return { userId: signUp.user.id, cookie };
}

async function createOrg(label: string, userId: string) {
  const org = await auth.api.createOrganization({
    body: {
      name: `Create Flow ${label} ${RUN_ID}`,
      slug: `create-flow-${label}-${RUN_ID}`,
      userId,
    },
  });
  if (!org) throw new Error("Failed to create organization");
  createdOrgIds.push(org.id);
  // These cases test the free plan: end the new workspace's trial (#71).
  await db
    .update(organization)
    .set({ trialEndsAt: null })
    .where(eq(organization.id, org.id));
  return org.id;
}

const call = (
  cookie: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
) =>
  appRouter.request(`${ORIGIN}/api/organizations${path}`, {
    method: init.method ?? "POST",
    headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
    body: init.method === "GET" ? undefined : JSON.stringify(init.body ?? {}),
  });

const createdSchema = z.object({
  agent: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    suggestedPrompts: z.array(z.string()).nullable(),
  }),
  version: z.object({ systemPrompt: z.string(), refusalPhrase: z.string() }),
});

const detailSchema = z.object({
  agent: z.object({
    name: z.string(),
    suggestedPrompts: z.array(z.string()).nullable(),
  }),
  latestVersion: z.object({
    systemPrompt: z.string(),
    refusalPhrase: z.string(),
  }),
  modelConfigured: z.boolean(),
  language: z.enum(["ar", "en"]).nullable(),
});

describe("URL-first agent creation API", () => {
  let owner = { userId: "", cookie: "" };
  let outsider = { userId: "", cookie: "" };
  let unverified = { userId: "", cookie: "" };
  let orgId = "";
  let otherOrgId = "";
  let unverifiedOrgId = "";

  beforeAll(async () => {
    owner = await signIn("owner", { verified: true });
    outsider = await signIn("outsider", { verified: true });
    unverified = await signIn("unverified", { verified: false });
    orgId = await createOrg("main", owner.userId);
    otherOrgId = await createOrg("other", outsider.userId);
    unverifiedOrgId = await createOrg("unverified", unverified.userId);
  }, 30_000);

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db
        .delete(customer)
        .where(inArray(customer.referenceId, createdOrgIds));
      await db
        .delete(organization)
        .where(inArray(organization.id, createdOrgIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(user).where(inArray(user.id, createdUserIds));
    }
  }, 30_000);

  // The free plan allows 3 agents per workspace: start every case empty.
  beforeEach(async () => {
    await db.delete(agentTable).where(eq(agentTable.workspaceId, orgId));
  });

  const create = async (body: Record<string, unknown>) => {
    const res = await call(owner.cookie, `/${orgId}/agents`, { body });
    expect(res.status).toBe(201);
    return createdSchema.parse(await res.json());
  };

  it("generates a valid slug for Arabic-only, mixed, emoji and very long names", async () => {
    const cases: Array<[string, RegExp]> = [
      ["مساعد خدمة العملاء", /^agent-[a-z0-9]{5}$/],
      ["مساعد Acme الذكي", /^acme-[a-z0-9]{5}$/],
      ["🤖✨", /^agent-[a-z0-9]{5}$/],
      ["x".repeat(100), /^x{40}-[a-z0-9]{5}$/],
    ];
    for (const [name, expected] of cases) {
      const { agent } = await create({ name });
      expect(agent.name).toBe(name);
      expect(agent.slug).toMatch(expected);
      expect(agent.slug).toMatch(AGENT_SLUG_PATTERN);
      await db.delete(agentTable).where(eq(agentTable.id, agent.id));
    }
  });

  it("gives duplicate names distinct slugs within a workspace", async () => {
    const slugs = new Set<string>();
    for (let i = 0; i < 3; i += 1) {
      const { agent } = await create({ name: "وكيل المبيعات" });
      slugs.add(agent.slug);
    }
    expect(slugs.size).toBe(3);
  });

  it("still honours an explicit slug and rejects a duplicate one with 409", async () => {
    const slug = `explicit-${RUN_ID}`;
    const { agent } = await create({ name: "Explicit", slug });
    expect(agent.slug).toBe(slug);
    const dup = await call(owner.cookie, `/${orgId}/agents`, {
      body: { name: "Explicit again", slug },
    });
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as { code: string }).code).toBe(
      "agent.slug_conflict",
    );
  });

  it("applies Arabic defaults (instructions, refusal, questions) for language ar", async () => {
    const { agent, version } = await create({
      name: "عيادة الابتسامة",
      language: "ar",
    });
    expect(version.systemPrompt).toMatch(/[؀-ۿ]/);
    expect(version.refusalPhrase).toMatch(/[؀-ۿ]/);
    expect(agent.suggestedPrompts).toHaveLength(3);
    for (const question of agent.suggestedPrompts ?? []) {
      expect(question).toMatch(/[؀-ۿ]/);
    }
  });

  it("starts from an industry template in the chosen language and tone", async () => {
    const { agent, version } = await create({
      name: "عيادة الابتسامة",
      language: "ar",
      template: "clinic",
      tone: "formal",
    });
    const expected = composeAgentTemplate("clinic", "formal", "ar");
    expect(version.systemPrompt).toBe(expected.systemPrompt);
    expect(agent.suggestedPrompts).toEqual(expected.suggestedPrompts);
    // The refusal phrase is still the language default.
    expect(version.refusalPhrase).toMatch(/[؀-ۿ]/);

    // An untouched template follows a language switch, tone included.
    await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { language: "en" },
    });
    const switched = detailSchema.parse(
      await (
        await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
          method: "GET",
        })
      ).json(),
    );
    const english = composeAgentTemplate("clinic", "formal", "en");
    expect(switched.latestVersion.systemPrompt).toBe(english.systemPrompt);
    expect(switched.agent.suggestedPrompts).toEqual(english.suggestedPrompts);
    expect(switched.language).toBe("en");
  });

  it("refuses a template without a language and an unknown template", async () => {
    const noLanguage = await call(owner.cookie, `/${orgId}/agents`, {
      body: { name: "Clinic", template: "clinic" },
    });
    expect(noLanguage.status).toBe(422);
    const unknown = await call(owner.cookie, `/${orgId}/agents`, {
      body: { name: "Clinic", language: "en", template: "casino" },
    });
    expect(unknown.status).toBe(422);
  });

  it("keeps the legacy English defaults when no language is given", async () => {
    const { agent, version } = await create({ name: "Legacy" });
    expect(version.refusalPhrase).toBe(
      "I could not verify that from the available sources.",
    );
    expect(agent.suggestedPrompts).toBeNull();
  });

  it("switches language defaults on PATCH but keeps custom instructions", async () => {
    const { agent } = await create({ name: "Switcher", language: "en" });

    const toArabic = await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { language: "ar" },
    });
    expect(toArabic.status).toBe(200);
    const afterSwitch = detailSchema.parse(
      await (
        await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
          method: "GET",
        })
      ).json(),
    );
    expect(afterSwitch.latestVersion.systemPrompt).toMatch(/[؀-ۿ]/);
    expect(afterSwitch.latestVersion.refusalPhrase).toMatch(/[؀-ۿ]/);
    expect(afterSwitch.agent.suggestedPrompts?.[0]).toMatch(/[؀-ۿ]/);
    expect(typeof afterSwitch.modelConfigured).toBe("boolean");
    expect(afterSwitch.language).toBe("ar");

    const custom = "Only talk about our cafe menu.";
    await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { systemPrompt: custom },
    });
    await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { language: "en" },
    });
    const afterBack = detailSchema.parse(
      await (
        await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
          method: "GET",
        })
      ).json(),
    );
    expect(afterBack.latestVersion.systemPrompt).toBe(custom);
    expect(afterBack.language).toBe("en");
    expect(afterBack.latestVersion.refusalPhrase).toBe(
      "I could not verify that from the available sources.",
    );
  });

  it("limits the model picker to the plan's models (issue #102)", async () => {
    const { agent } = await create({ name: "Model picker", language: "en" });

    const listed = await call(owner.cookie, `/${orgId}/agents/models`, {
      method: "GET",
    });
    expect(listed.status).toBe(200);
    const { plan, models, lockedModels, defaultModel } =
      (await listed.json()) as {
        plan: string;
        models: { model: string; creditMultiplier: number }[];
        lockedModels: { model: string; creditMultiplier: number }[];
        defaultModel: string;
      };
    expect(plan).toBe("free");
    // Issue #416: the picker shows models above the plan as locked, and the
    // model that answers when the stored one is off the plan.
    // Without another evaluated model there is nothing to lock (#136); the
    // locked list itself is covered in model-catalog.test.ts.
    expect(lockedModels).toEqual([]);
    expect(models.map((m) => m.model)).toContain(defaultModel);
    expect(models.map((m) => m.model)).toContain("gpt-6-luna");
    expect(models.map((m) => m.model)).not.toContain("gpt-4o");
    // A new agent is saved with the platform model, not the column's default.
    const [created] = await db
      .select({ modelName: agentVersion.modelName })
      .from(agentVersion)
      .where(eq(agentVersion.agentId, agent.id));
    expect(created?.modelName).toBe("gpt-6-luna");

    const refused = await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { modelName: "gpt-4o" },
    });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe(
      "agent.model_not_in_plan",
    );

    const allowed = await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { modelName: "gpt-6-luna" },
    });
    expect(allowed.status).toBe(200);

    // An agent saved before its model was retired (#136).
    await db
      .update(agentVersion)
      .set({ modelName: "gpt-4o-mini" })
      .where(eq(agentVersion.agentId, agent.id));

    // Unpublished: the latest version answers.
    const draftOnly = await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "GET",
    });
    expect(
      ((await draftOnly.json()) as { activeModelName: string | null })
        .activeModelName,
    ).toBe("gpt-4o-mini");

    // Published: a model change is a draft until the next release, so the
    // released version's model is the one that answers (PR #420 review).
    const published = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/releases`,
      { method: "POST", body: {} },
    );
    expect(published.status).toBe(201);
    const draft = await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { modelName: "gpt-6-luna" },
    });
    expect(draft.status).toBe(200);
    const afterDraft = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}`,
      {
        method: "GET",
      },
    );
    const detail = (await afterDraft.json()) as {
      activeModelName: string | null;
      latestVersion: { modelName: string };
    };
    expect(detail.latestVersion.modelName).toBe("gpt-6-luna");
    expect(detail.activeModelName).toBe("gpt-4o-mini");

    // Re-sending the agent's current model with another edit is not a model
    // change: it is never refused, even when the model is off the plan list.
    await db
      .update(agentVersion)
      .set({ modelName: "gpt-4-turbo" })
      .where(eq(agentVersion.agentId, agent.id));
    const unchanged = await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { modelName: "gpt-4-turbo", systemPrompt: "Be brief." },
    });
    expect(unchanged.status).toBe(200);
  });

  it("lists models with their provider and refuses unevaluated ones (issue #534)", async () => {
    const { agent } = await create({ name: "Providers", language: "en" });

    const listed = await call(owner.cookie, `/${orgId}/agents/models`, {
      method: "GET",
    });
    const { models } = (await listed.json()) as {
      models: { model: string; provider: string }[];
    };
    expect(models.find((m) => m.model === "gpt-6-luna")?.provider).toBe(
      "openai",
    );
    // No provider key and no recorded golden-set run here: never offered.
    expect(models.every((m) => m.provider === "openai")).toBe(true);
    const refused = await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { modelName: "anthropic:claude-haiku-5-5" },
    });
    expect(refused.status).toBe(403);

    // The qualified form of an OpenAI model is stored under its bare name.
    const qualified = await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { modelName: "openai:gpt-6-luna" },
    });
    expect(qualified.status).toBe(200);
    const { version } = (await qualified.json()) as {
      version: { modelName: string };
    };
    expect(version.modelName).toBe("gpt-6-luna");
  });

  it("keeps a deliberately empty question list when switching language", async () => {
    const { agent } = await create({ name: "No questions", language: "en" });
    await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { suggestedPrompts: [] },
    });
    await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { language: "ar" },
    });
    const after = detailSchema.parse(
      await (
        await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
          method: "GET",
        })
      ).json(),
    );
    expect(after.agent.suggestedPrompts).toEqual([]);
    expect(after.latestVersion.systemPrompt).toMatch(/[؀-ۿ]/);
  });

  it("remembers the chosen language even when nothing else changes", async () => {
    const { agent } = await create({ name: "All custom", language: "ar" });
    await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: {
        systemPrompt: "تعليمات مخصّصة",
        refusalPhrase: "رد مخصّص",
        suggestedPrompts: [],
      },
    });
    const read = async () =>
      detailSchema.parse(
        await (
          await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
            method: "GET",
          })
        ).json(),
      );
    expect((await read()).language).toBe("ar");
    await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { language: "en" },
    });
    const after = await read();
    expect(after.language).toBe("en");
    expect(after.latestVersion.systemPrompt).toBe("تعليمات مخصّصة");
  });

  it("applies a conditional rename only while the name is unchanged", async () => {
    const { agent } = await create({ name: "acme.example", language: "en" });
    const url = `/${orgId}/agents/${agent.id}`;
    await call(owner.cookie, url, {
      method: "PATCH",
      body: { name: "Acme Dental", ifNameEquals: "acme.example" },
    });
    await call(owner.cookie, url, { method: "PATCH", body: { name: "Mine" } });
    await call(owner.cookie, url, {
      method: "PATCH",
      body: { name: "Acme Dental", ifNameEquals: "acme.example" },
    });
    const after = detailSchema.parse(
      await (await call(owner.cookie, url, { method: "GET" })).json(),
    );
    expect(after.agent.name).toBe("Mine");
  });

  const queuedSchema = z.object({
    jobId: z.string(),
    sourceId: z.string(),
    status: z.literal("queued"),
  });

  const jobViewSchema = z.object({
    source: z.object({ status: z.string() }),
    job: z
      .object({
        id: z.string(),
        status: z.string(),
        error: z.string().nullable(),
      })
      .nullable(),
  });

  const sourceSchema = z.object({
    source: z.object({
      type: z.string(),
      status: z.string(),
      lastError: z.string().nullable(),
      metadata: z.record(z.string(), z.unknown()).nullable(),
    }),
  });

  it("refuses a website whose name does not resolve with a typed 4xx, storing nothing", async () => {
    const { agent } = await create({ name: "nowhere", language: "en" });
    const res = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/sources/crawl`,
      { body: { url: "https://no-such-site.invalid/" } },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      code: "ssrf.dns_resolution_failed",
    });
    const sources = await db
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(eq(dataSource.agentId, agent.id));
    expect(sources).toEqual([]);
  });

  it("queues the website reading without crawling in the request; the worker reads it", async () => {
    const { agent } = await create({ name: "acme.example", language: "en" });
    const crawlsBefore = crawlCalls.count;
    const res = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/sources/crawl`,
      { body: { url: "https://acme.example/" } },
    );
    expect(res.status).toBe(202);
    const queued = queuedSchema.parse(await res.json());
    expect(crawlCalls.count).toBe(crawlsBefore);

    const sourceUrl = `/${orgId}/agents/${agent.id}/sources/${queued.sourceId}`;
    const pending = sourceSchema.parse(
      await (await call(owner.cookie, sourceUrl, { method: "GET" })).json(),
    );
    expect(pending.source).toMatchObject({
      type: "url",
      status: "pending",
      metadata: { seedUrl: "https://acme.example/" },
    });

    const outcome = await claimAndProcessNextJob({}, { workspaceId: orgId });
    expect(outcome).toMatchObject({
      sourceId: queued.sourceId,
      status: "ready",
    });
    expect(crawlCalls.count).toBe(crawlsBefore + 1);

    const ready = sourceSchema.parse(
      await (await call(owner.cookie, sourceUrl, { method: "GET" })).json(),
    );
    expect(ready.source).toMatchObject({
      status: "ready",
      lastError: null,
      metadata: {
        seedUrl: "https://acme.example/",
        pagesCount: 2,
        skippedCount: 1,
        siteTitle: "Acme Dental | Riyadh clinic",
      },
    });
    const [job] = await db
      .select({ status: ingestionJob.status })
      .from(ingestionJob)
      .where(eq(ingestionJob.id, queued.jobId));
    expect(job?.status).toBe("completed");
    // The outcome is audited when the worker completes the reading.
    const audits = await db
      .select({ diff: auditEvent.diff, actorType: auditEvent.actorType })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgId),
          eq(auditEvent.action, "knowledge.website_crawled"),
          eq(auditEvent.resourceId, queued.sourceId),
        ),
      );
    expect(audits).toEqual([
      {
        actorType: "system",
        diff: {
          seedUrl: "https://acme.example/",
          pagesCount: 2,
          totalChunks: expect.any(Number),
        },
      },
    ]);

    // Reading the same site again refreshes the one source, once at a time.
    const again = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/sources/crawl`,
      { body: { url: "https://acme.example" } },
    );
    expect(again.status).toBe(202);
    const refresh = queuedSchema.parse(await again.json());
    expect(refresh.sourceId).toBe(queued.sourceId);
    // The source keeps serving (ready) while its new job waits: a caller
    // waiting on the refresh reads the job, not the source status.
    const refreshing = jobViewSchema.parse(
      await (await call(owner.cookie, sourceUrl, { method: "GET" })).json(),
    );
    expect(refreshing.source.status).toBe("ready");
    expect(refreshing.job).toEqual({
      id: refresh.jobId,
      status: "queued",
      error: null,
    });
    const listed = z
      .object({
        sources: z.array(
          z.object({
            id: z.string(),
            status: z.string(),
            latestJob: z
              .object({ status: z.string(), error: z.string().nullable() })
              .nullable(),
          }),
        ),
      })
      .parse(
        await (
          await call(owner.cookie, `/${orgId}/agents/${agent.id}/sources`, {
            method: "GET",
          })
        ).json(),
      );
    expect(listed.sources).toEqual([
      {
        id: queued.sourceId,
        status: "ready",
        latestJob: { status: "queued", error: null },
      },
    ]);
    // Asking again while it is queued answers with the same run.
    const joined = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/sources/crawl`,
      { body: { url: "https://acme.example/" } },
    );
    expect(joined.status).toBe(202);
    expect(queuedSchema.parse(await joined.json())).toEqual(refresh);
    await claimAndProcessNextJob({}, { workspaceId: orgId });
    const refreshed = jobViewSchema.parse(
      await (await call(owner.cookie, sourceUrl, { method: "GET" })).json(),
    );
    expect(refreshed.job?.status).toBe("completed");

    // A tab still polling the first reading (job A) after the refresh (job
    // B) also finished: the source now shows B's reading, so A is reported
    // superseded instead of passing B's counts and title off as its own.
    const supersededSchema = jobViewSchema.extend({ superseded: z.boolean() });
    const pollFirst = supersededSchema.parse(
      await (
        await call(owner.cookie, `${sourceUrl}?jobId=${queued.jobId}`, {
          method: "GET",
        })
      ).json(),
    );
    expect(pollFirst.job).toMatchObject({
      id: queued.jobId,
      status: "completed",
    });
    expect(pollFirst.superseded).toBe(true);
    const pollRefresh = supersededSchema.parse(
      await (
        await call(owner.cookie, `${sourceUrl}?jobId=${refresh.jobId}`, {
          method: "GET",
        })
      ).json(),
    );
    expect(pollRefresh.superseded).toBe(false);
  });

  it("adds a site once when the same reading is requested twice at the same time", async () => {
    const { agent } = await create({ name: "twice.example", language: "en" });
    const crawl = async () => {
      const res = await call(
        owner.cookie,
        `/${orgId}/agents/${agent.id}/sources/crawl`,
        { body: { url: "https://twice.example/" } },
      );
      expect(res.status).toBe(202);
      return queuedSchema.parse(await res.json());
    };
    const [first, second] = await Promise.all([crawl(), crawl()]);
    expect(second).toEqual(first);
    const rows = await db
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(eq(dataSource.agentId, agent.id));
    expect(rows).toHaveLength(1);
    const jobs = await db
      .select({ id: ingestionJob.id })
      .from(ingestionJob)
      .where(eq(ingestionJob.sourceId, first.sourceId));
    expect(jobs).toHaveLength(1);
    await claimAndProcessNextJob({}, { workspaceId: orgId });
  });

  it("gives a retried reading its queued run back even once storage is full", async () => {
    const { agent } = await create({ name: "retry.example", language: "en" });
    const crawl = () =>
      call(owner.cookie, `/${orgId}/agents/${agent.id}/sources/crawl`, {
        body: { url: "https://retry.example/" },
      });
    const first = await crawl();
    expect(first.status).toBe(202);
    const queued = queuedSchema.parse(await first.json());

    // Storage fills up while the reading waits for the worker.
    const fillerId = `cf_full_${RUN_ID}_${Date.now().toString(36)}`;
    await db.insert(dataSource).values({
      id: fillerId,
      workspaceId: orgId,
      agentId: agent.id,
      type: "text",
      name: "huge.txt",
      status: "ready",
      contentHash: `huge_${fillerId}`,
      metadata: { sizeBytes: 10 * 1024 ** 4 },
    });

    const retried = await crawl();
    expect(retried.status).toBe(202);
    expect(queuedSchema.parse(await retried.json())).toEqual(queued);
    // A new site is still refused.
    const other = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/sources/crawl`,
      { body: { url: "https://other.example/" } },
    );
    expect(other.status).toBe(402);
    await db.delete(dataSource).where(eq(dataSource.id, fillerId));
    await claimAndProcessNextJob({}, { workspaceId: orgId });
  });

  it("refuses a website reading in the worker once it would overfill storage", async () => {
    const { agent } = await create({ name: "full.example", language: "en" });
    const res = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/sources/crawl`,
      { body: { url: "https://full.example/" } },
    );
    expect(res.status).toBe(202);
    const queued = queuedSchema.parse(await res.json());
    // Another source filled the workspace after this one was queued: alone,
    // the reading fits the plan; with today's usage it does not. The worker
    // reads the plan limit and the usage live.
    const {
      limits: { maxStorageBytes },
    } = await resolveWorkspaceEntitlements(orgId);
    const [usage] = await db
      .select({
        bytes: sql<number>`COALESCE(SUM((${dataSource.metadata}->>'sizeBytes')::bigint), 0)::float8`,
      })
      .from(dataSource)
      .where(eq(dataSource.workspaceId, orgId));
    await db.insert(dataSource).values({
      id: `cf_fill_${RUN_ID}_${Date.now().toString(36)}`,
      workspaceId: orgId,
      agentId: agent.id,
      type: "text",
      name: "filler.txt",
      status: "ready",
      contentHash: `fill_${queued.sourceId}`,
      metadata: { sizeBytes: maxStorageBytes - (usage?.bytes ?? 0) - 20 },
    });

    const outcome = await claimAndProcessNextJob({}, { workspaceId: orgId });
    expect(outcome).toMatchObject({ status: "failed" });
    const [job] = await db
      .select({
        status: ingestionJob.status,
        attempts: ingestionJob.attempts,
        errorMessage: ingestionJob.errorMessage,
      })
      .from(ingestionJob)
      .where(eq(ingestionJob.id, queued.jobId));
    // A refusal is final (no retry storm); the person retries from the list.
    expect(job).toEqual({
      status: "failed",
      attempts: 1,
      errorMessage: INGEST_REFUSED.storage,
    });
  });

  it("refuses billable embedding in the worker once the spend cap was reached after queueing", async () => {
    const { agent } = await create({ name: "spend.example", language: "en" });
    await db
      .insert(workspaceAbuseConfig)
      .values({ workspaceId: orgId, monthlySpendCapUsd: "1" })
      .onConflictDoUpdate({
        target: workspaceAbuseConfig.workspaceId,
        set: { monthlySpendCapUsd: "1" },
      });
    resetAbuseServiceCaches();
    embeddingLive.value = true;
    try {
      // Under the cap: the request queues the reading.
      const res = await call(
        owner.cookie,
        `/${orgId}/agents/${agent.id}/sources/crawl`,
        { body: { url: "https://spend.example/" } },
      );
      expect(res.status).toBe(202);
      const queued = queuedSchema.parse(await res.json());

      // While it waits, another job spends the rest of the month's budget.
      await db.insert(aiCostEvent).values({
        workspaceId: orgId,
        agentId: agent.id,
        model: "text-embedding-3-small",
        promptTokens: 1,
        completionTokens: 0,
        estimatedCostUsd: "5",
      });

      let embedCalls = 0;
      const outcome = await claimAndProcessNextJob(
        {
          embedder: {
            getDimensions: () => 1536,
            async generateEmbeddings() {
              embedCalls += 1;
              throw new Error("billable embedding must not start");
            },
          },
        },
        { workspaceId: orgId },
      );
      expect(outcome).toMatchObject({ status: "failed" });
      expect(embedCalls).toBe(0);

      const [job] = await db
        .select({
          status: ingestionJob.status,
          attempts: ingestionJob.attempts,
          errorMessage: ingestionJob.errorMessage,
        })
        .from(ingestionJob)
        .where(eq(ingestionJob.id, queued.jobId));
      expect(job).toEqual({
        status: "failed",
        attempts: 1,
        errorMessage: INGEST_REFUSED.spendCap,
      });
      const failed = sourceSchema.parse(
        await (
          await call(
            owner.cookie,
            `/${orgId}/agents/${agent.id}/sources/${queued.sourceId}`,
            { method: "GET" },
          )
        ).json(),
      );
      expect(failed.source).toMatchObject({
        status: "failed",
        lastError: INGEST_REFUSED.spendCap,
      });
    } finally {
      embeddingLive.value = false;
      await db.delete(aiCostEvent).where(eq(aiCostEvent.agentId, agent.id));
      await db
        .delete(workspaceAbuseConfig)
        .where(eq(workspaceAbuseConfig.workspaceId, orgId));
      resetAbuseServiceCaches();
    }
  });

  it("has the worker fetch the address as asked for, not its stored canonical form", async () => {
    const { agent } = await create({ name: "slash.example", language: "en" });
    const res = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/sources/crawl`,
      { body: { url: "https://slash.example/docs//" } },
    );
    expect(res.status).toBe(202);
    await claimAndProcessNextJob({}, { workspaceId: orgId });
    expect(crawlCalls.lastSeed).toBe("https://slash.example/docs//");
  });

  it("reads a website again within today's plan page limit, not the saved one", async () => {
    const { agent } = await create({ name: "pages.example", language: "en" });
    const res = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/sources/crawl`,
      { body: { url: "https://pages.example/" } },
    );
    expect(res.status).toBe(202);
    const queued = queuedSchema.parse(await res.json());
    // The request keeps what was asked for (50 by default), not the plan
    // limit of the moment: the worker applies the plan when it reads, so an
    // upgrade while the job waits is honoured, and a downgrade too.
    const [row] = await db
      .select({ metadata: dataSource.metadata })
      .from(dataSource)
      .where(eq(dataSource.id, queued.sourceId));
    expect(row?.metadata).toMatchObject({ maxPages: 50 });
    await db
      .update(dataSource)
      .set({ metadata: { ...row?.metadata, maxPages: 50 } })
      .where(eq(dataSource.id, queued.sourceId));
    const {
      limits: { maxCrawlPages },
    } = await resolveWorkspaceEntitlements(orgId);
    expect(maxCrawlPages).toBeLessThan(50);

    await claimAndProcessNextJob({}, { workspaceId: orgId });
    expect(crawlCalls.lastMaxPages).toBe(maxCrawlPages);

    // A legacy source saved no limit: today's plan still applies.
    const { maxPages: _saved, ...legacy } = {
      ...row?.metadata,
      maxPages: 0,
    };
    await db
      .update(dataSource)
      .set({ metadata: legacy })
      .where(eq(dataSource.id, queued.sourceId));
    const again = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/sources/${queued.sourceId}/process`,
    );
    expect(again.status).toBe(202);
    crawlCalls.lastMaxPages = undefined;
    await claimAndProcessNextJob({}, { workspaceId: orgId });
    expect(crawlCalls.lastMaxPages).toBe(maxCrawlPages);
  });

  it("flags a failed refresh of a ready site until something changes the source", async () => {
    const { agent } = await create({ name: "flaky.example", language: "en" });
    const listUrl = `/${orgId}/agents/${agent.id}/sources`;
    const first = await call(owner.cookie, `${listUrl}/crawl`, {
      body: { url: "https://flaky.example/" },
    });
    const queued = queuedSchema.parse(await first.json());
    await claimAndProcessNextJob({}, { workspaceId: orgId });

    // The refresh fails for good (every attempt times out).
    crawlCalls.failSeed = "https://flaky.example/";
    try {
      const refresh = await call(
        owner.cookie,
        `${listUrl}/${queued.sourceId}/process`,
      );
      const refreshJob = queuedSchema.parse(await refresh.json());
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        await db
          .update(ingestionJob)
          .set({ nextAttemptAt: new Date(Date.now() - 1000) })
          .where(eq(ingestionJob.id, refreshJob.jobId));
        await claimAndProcessNextJob({}, { workspaceId: orgId });
      }
    } finally {
      crawlCalls.failSeed = "";
    }

    const listSchema = z.object({
      sources: z.array(
        z.object({
          status: z.string(),
          totalChunks: z.number(),
          refreshFailed: z.boolean(),
        }),
      ),
    });
    const list = async () =>
      listSchema.parse(
        await (await call(owner.cookie, listUrl, { method: "GET" })).json(),
      ).sources[0];
    // Failed refresh and nothing else: the source still serves, flagged.
    expect(await list()).toMatchObject({
      status: "ready",
      refreshFailed: true,
    });

    // A purge changes the source after the failed run: no longer flagged.
    const purge = await call(
      owner.cookie,
      `${listUrl}/${queued.sourceId}/resync`,
      { body: { purged: true } },
    );
    expect(purge.status).toBe(200);
    expect(await list()).toEqual({
      status: "ready",
      totalChunks: 0,
      refreshFailed: false,
    });

    // Even if the purge's write were stamped before the failed run ended
    // (transaction ordering), an empty source is never flagged.
    await db
      .update(dataSource)
      .set({ updatedAt: new Date(0) })
      .where(eq(dataSource.id, queued.sourceId));
    expect(await list()).toEqual({
      status: "ready",
      totalChunks: 0,
      refreshFailed: false,
    });
  });

  it("retries a failed website reading with backoff and keeps the reason of the last failure", async () => {
    const { agent } = await create({ name: "down.example", language: "en" });
    const res = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/sources/crawl`,
      { body: { url: "https://down.example/" } },
    );
    expect(res.status).toBe(202);
    const queued = queuedSchema.parse(await res.json());

    const before = Date.now();
    const outcome = await claimAndProcessNextJob({}, { workspaceId: orgId });
    expect(outcome).toMatchObject({ status: "failed" });

    const readJob = async () => {
      const [row] = await db
        .select()
        .from(ingestionJob)
        .where(eq(ingestionJob.id, queued.jobId));
      return row;
    };
    const retry = await readJob();
    expect(retry).toMatchObject({
      status: "queued",
      attempts: 1,
      errorMessage: "Website did not respond in time",
    });
    expect(retry?.nextAttemptAt?.getTime() ?? 0).toBeGreaterThan(
      before + 20_000,
    );
    // Backoff: nothing is claimable until the retry is due.
    expect(await claimAndProcessNextJob({}, { workspaceId: orgId })).toBeNull();
    const [source] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(eq(dataSource.id, queued.sourceId));
    expect(source?.status).toBe("pending");

    // The last attempt fails for good, with a reason the UI can show.
    for (let attempt = 2; attempt <= 3; attempt += 1) {
      await db
        .update(ingestionJob)
        .set({ nextAttemptAt: new Date(Date.now() - 1000) })
        .where(eq(ingestionJob.id, queued.jobId));
      await claimAndProcessNextJob({}, { workspaceId: orgId });
    }
    expect(await readJob()).toMatchObject({ status: "failed", attempts: 3 });
    const failed = sourceSchema.parse(
      await (
        await call(
          owner.cookie,
          `/${orgId}/agents/${agent.id}/sources/${queued.sourceId}`,
          { method: "GET" },
        )
      ).json(),
    );
    expect(failed.source).toMatchObject({
      status: "failed",
      lastError: "Website did not respond in time",
    });

    // Retrying queues it again and shows it as pending.
    const retried = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/sources/${queued.sourceId}/process`,
    );
    expect(retried.status).toBe(202);
    const [requeued] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(
        and(
          eq(dataSource.id, queued.sourceId),
          eq(dataSource.workspaceId, orgId),
        ),
      );
    expect(requeued?.status).toBe("pending");
  });

  it("queues an uploaded file for the worker instead of parsing it in the request", async () => {
    const { agent } = await create({ name: "Files", language: "en" });
    const sourceId = `cf_file_${RUN_ID}_${Date.now().toString(36)}`;
    await db.insert(dataSource).values({
      id: sourceId,
      workspaceId: orgId,
      agentId: agent.id,
      type: "file",
      name: "hours.txt",
      status: "pending",
      storagePath: `${orgId}/sources/${agent.id}/${sourceId}-hours.txt`,
      contentHash: `placeholder_${sourceId}`,
      metadata: { contentType: "text/plain", sizeBytes: 40 },
    });

    const res = await call(
      owner.cookie,
      `/${orgId}/agents/${agent.id}/sources/${sourceId}/process`,
    );
    expect(res.status).toBe(202);
    const queued = queuedSchema.parse(await res.json());
    const [job] = await db
      .select({ status: ingestionJob.status, attempts: ingestionJob.attempts })
      .from(ingestionJob)
      .where(eq(ingestionJob.id, queued.jobId));
    expect(job).toEqual({ status: "queued", attempts: 0 });

    let parsed = 0;
    const outcome = await claimAndProcessNextJob(
      {
        parser: {
          supportsContentType: () => true,
          async parse() {
            parsed += 1;
            const text = "We are open from 9am to 9pm.";
            return {
              text,
              totalPages: 1,
              extractedTablesCount: 0,
              contentHash: `hours_${sourceId}`,
              executionDurationMs: 1,
              chunks: [
                {
                  content: text,
                  pageNumber: 1,
                  heading: "Hours",
                  metadata: { chunkIndex: 0, tokenCount: 8 },
                },
              ],
            };
          },
        },
      },
      { workspaceId: orgId },
    );
    expect(parsed).toBe(1);
    expect(outcome).toMatchObject({
      sourceId,
      status: "ready",
      totalChunks: 1,
    });
  });

  it("isolates tenants: outsiders cannot create, read, rename or crawl", async () => {
    const { agent } = await create({ name: "Private", language: "en" });

    const createInOtherOrg = await call(outsider.cookie, `/${orgId}/agents`, {
      body: { name: "Intruder" },
    });
    expect(createInOtherOrg.status).toBe(403);

    const read = await call(outsider.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "GET",
    });
    expect(read.status).toBe(403);

    const rename = await call(outsider.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { name: "Hijacked", language: "ar" },
    });
    expect(rename.status).toBe(403);

    // Own workspace in the URL, someone else's agent id: not found.
    const crossAgent = await call(
      outsider.cookie,
      `/${otherOrgId}/agents/${agent.id}`,
      { method: "PATCH", body: { language: "ar" } },
    );
    expect(crossAgent.status).toBe(404);

    const crawl = await call(
      outsider.cookie,
      `/${orgId}/agents/${agent.id}/sources/crawl`,
      { body: { url: "https://acme.example/" } },
    );
    expect(crawl.status).toBe(403);

    const source = await call(
      outsider.cookie,
      `/${orgId}/agents/${agent.id}/sources/unknown-source`,
      { method: "GET" },
    );
    expect(source.status).toBe(403);
  });

  it("lets only the Growth plan hide the Powered by badge", async () => {
    const { agent } = await create({ name: "Badge", language: "en" });
    const hide = { branding: { showPoweredBy: false } };
    const publicBadge = async () => {
      const res = await appRouter.request(
        `${ORIGIN}/api/widget/by-workspace/create-flow-main-${RUN_ID}/${agent.slug}`,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        agent: { branding: { showPoweredBy?: boolean } };
      };
      return body.agent.branding.showPoweredBy;
    };

    const refused = await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: hide,
    });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe(
      "billing.powered_by_required",
    );
    // Showing it is always allowed.
    const shown = await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
      method: "PATCH",
      body: { branding: { showPoweredBy: true } },
    });
    expect(shown.status).toBe(200);

    // A value saved earlier (before a downgrade) cannot hide it on free.
    await db
      .update(agentTable)
      .set({ status: "active", branding: { showPoweredBy: false } })
      .where(eq(agentTable.id, agent.id));
    expect(await publicBadge()).toBe(true);

    const customerId = generateId();
    await db.insert(customer).values({
      id: customerId,
      referenceId: orgId,
      externalId: `cus_badge_${RUN_ID}`,
      provider: "stripe",
    });
    await db.insert(subscription).values({
      customerId,
      externalId: `sub_badge_${RUN_ID}`,
      variantId: STARTER_MONTHLY_VARIANT,
      status: "active",
      store: "stripe",
      periodStartsAt: new Date(Date.now() - 86_400_000),
      periodEndsAt: new Date(Date.now() + 29 * 86_400_000),
    });
    try {
      // Starter keeps the badge (#350).
      const onStarter = await call(
        owner.cookie,
        `/${orgId}/agents/${agent.id}`,
        { method: "PATCH", body: hide },
      );
      expect(onStarter.status).toBe(403);
      expect(await publicBadge()).toBe(true);

      await db
        .update(subscription)
        .set({ variantId: GROWTH_MONTHLY_VARIANT })
        .where(eq(subscription.customerId, customerId));
      const allowed = await call(owner.cookie, `/${orgId}/agents/${agent.id}`, {
        method: "PATCH",
        body: hide,
      });
      expect(allowed.status).toBe(200);
      expect(await publicBadge()).toBe(false);
    } finally {
      await db.delete(customer).where(eq(customer.id, customerId));
    }
  });

  it("blocks unverified users from creating agents in their own workspace", async () => {
    const res = await call(unverified.cookie, `/${unverifiedOrgId}/agents`, {
      body: { name: "مساعد", language: "ar" },
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe(
      "error.forbidden",
    );
  });
});
