import {
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import * as z from "zod";

import {
  auth,
  hasAcceptedAgreement,
  hasReachedWorkspaceLimit,
} from "@workspace/auth/server";
import { and, count, desc, eq, gte, inArray, or, sql } from "@workspace/db";
import {
  agent,
  agentVersion,
  aiCostEvent,
  dataSource,
  demoBot,
  documentChunk,
  ingestionJob,
  member,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getTranslation } from "@workspace/i18n/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { generateId, HttpException } from "@workspace/shared/utils";

import { env } from "../../env";
import { consumeDemoBotLimit } from "../../lib/contact-rate-limit";
import {
  checkAndConsumeRateLimits,
  rateLimitIpKey,
  throwRateLimitExceeded,
} from "../abuse/rate-limiter";
import { getAgentLanguageDefaults } from "../agents/defaults";
import {
  buildAgentSlug,
  insertWithGeneratedSlug,
  randomSlugSuffix,
} from "../agents/slug";
import { aiConfig } from "../ai/provider";
import { recordAuditEvent } from "../audit/service";
import { assertWorkspaceAgentQuota } from "../billing/entitlements";
import { resolveCrawlSeed, STORE_POLICIES_FOCUS } from "../knowledge/crawler";
import { insertActiveSourceJob } from "../knowledge/schedule";
import {
  DEMO_CHAT_TURNS_GLOBAL_PER_HOUR,
  DEMO_CHAT_TURNS_PER_BOT_PER_DAY,
  DEMO_CHAT_TURNS_PER_IP_PER_HOUR,
  DEMO_CREATE_DOMAIN_LIMIT_PER_DAY,
  DEMO_CRAWL_MAX_DEPTH,
  DEMO_CRAWL_MAX_PAGES,
  DEMO_SALES_BATCH_MAX,
  DEMO_TTL_MS,
  DEMO_WORKSPACE_ID,
  DEMO_WORKSPACE_NAME,
  DEMO_WORKSPACE_SLUG,
  demoDomain,
  demoIpBucket,
  demoStoreName,
  isDemoWorkspace,
} from "./config";
import { purgeDemoVisitorData } from "./retention";

import type { SafeHttpDeps } from "../core/safe-http";

/**
 * Demo bot from a store URL (issue #580): a visitor (or an admin, in sales
 * mode) pastes a store URL; an Arabic agent in the shared demo workspace
 * reads the store's FAQ, shipping and returns pages and answers with cited
 * sources on a link that works for 14 days. "Claim this bot" moves the agent
 * and its knowledge into the claimer's workspace.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type DemoOrigin = "public" | "sales";

export type DemoStatus =
  | "indexing"
  | "ready"
  | "failed"
  | "expired"
  | "claimed";

type DnsDeps = Pick<SafeHttpDeps, "resolveDns">;

const urlPart = (value: string, part: "hostname" | "port") => {
  try {
    return new URL(value)[part];
  } catch {
    return "";
  }
};

/** A dotted name or an IPv6 literal: a bare word ("hello") is a typo. */
const hasWebsiteHost = (value: string) => {
  const host = urlPart(value, "hostname").replace(/\.+$/, "");
  return host.includes(".") || host.startsWith("[");
};

/** A store address as typed: a scheme is optional ("mystore.com"). */
export const demoStoreUrlSchema = z
  .string()
  .trim()
  .min(3)
  .max(2048)
  .transform((value) =>
    /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`,
  )
  .pipe(z.string().url())
  .refine((value) => /^https?:\/\//i.test(value), {
    message: "Only http and https addresses",
  })
  .refine((value) => ["", "80", "443"].includes(urlPart(value, "port")), {
    message: "Only ports 80 and 443",
  })
  .refine(hasWebsiteHost, { message: "Not a website address" });

export const createDemoBotSchema = z.object({
  storeUrl: demoStoreUrlSchema,
});

export const createSalesDemoBotsSchema = z.object({
  urls: z.array(z.string()).min(1).max(DEMO_SALES_BATCH_MAX),
  locale: z.enum(["ar", "en"]).default("ar"),
  /** The same for a list sent again after its answer was lost. */
  batchId: z.string().min(16).max(64),
});

let demoWorkspaceReady = false;

/** Creates the shared demo workspace (no members) on first use. */
export const ensureDemoWorkspace = async () => {
  if (demoWorkspaceReady) return;
  await db
    .insert(organization)
    .values({
      id: DEMO_WORKSPACE_ID,
      name: DEMO_WORKSPACE_NAME,
      slug: DEMO_WORKSPACE_SLUG,
      createdAt: new Date(),
    })
    .onConflictDoNothing();
  const [row] = await db
    .select({ id: organization.id })
    .from(organization)
    .where(
      and(
        eq(organization.id, DEMO_WORKSPACE_ID),
        eq(organization.slug, DEMO_WORKSPACE_SLUG),
      ),
    );
  if (!row) {
    // Migration 0092 reserves the workspace; another one holding its slug
    // means demo bots cannot work until an operator frees it.
    logger.error(
      { workspaceId: DEMO_WORKSPACE_ID, slug: DEMO_WORKSPACE_SLUG },
      "Demo workspace missing or its slug is taken: demo bots are unavailable",
    );
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "demo.unavailable",
      message: "The demo workspace could not be created",
    });
  }
  demoWorkspaceReady = true;
};

const rateLimited = () =>
  new HttpException(HttpStatusCode.TOO_MANY_REQUESTS, {
    code: "demo.rate_limited",
    message: "Too many demo bots; try again later",
  });

interface CreateDemoInput {
  storeUrl: string;
  locale: string;
  origin: DemoOrigin;
  createdBy?: string | null;
  /** Sales mode: only this email may claim the demo. */
  invitedEmail?: string | null;
  /** Public form: demos one store domain may get a day (checked atomically). */
  domainLimit?: number;
  /**
   * Sales mode: names this demo in its batch. The same key gives the same
   * links, so a repeated request finds the demo instead of building another.
   */
  repeatKey?: string;
}

let repeatSecret: Buffer | null = null;

/** A link secret nobody can work out from the key: nothing more is stored. */
const secretFor = (use: "token" | "claim", repeatKey: string) => {
  repeatSecret ??= Buffer.from(
    hkdfSync(
      "sha256",
      env.BETTER_AUTH_SECRET,
      "baynun-demo-batch",
      "baynun-demo-batch-v1",
      32,
    ),
  );
  return createHmac("sha256", repeatSecret)
    .update(`${use}:${repeatKey}`)
    .digest("base64url");
};

const hashClaimToken = (claimToken: string) =>
  createHash("sha256").update(claimToken).digest();

/** Constant-time check of a claim secret against its stored hash. */
const claimTokenMatches = (storedHash: string, claimToken?: string | null) => {
  if (!claimToken || claimToken.length > 128) return false;
  const stored = Buffer.from(storedHash, "hex");
  const given = hashClaimToken(claimToken);
  return stored.length === given.length && timingSafeEqual(stored, given);
};

/**
 * Creates the demo agent, its website source and the queued reading. The
 * address is checked against the SSRF guard first (the worker checks every
 * page again). Returns the link token.
 */
const createDemoBot = async (
  input: CreateDemoInput,
  { now = new Date(), deps = {} }: { now?: Date; deps?: DnsDeps } = {},
) => {
  const seed = await resolveCrawlSeed(input.storeUrl, deps);
  const domain = demoDomain(seed.seedUrl);
  const storeName = demoStoreName(seed.seedUrl);
  await ensureDemoWorkspace();

  const defaults = await getAgentLanguageDefaults("ar");
  const { t } = await getTranslation({ locale: "ar", ns: "marketing" });
  const { repeatKey } = input;
  const token = repeatKey
    ? secretFor("token", repeatKey)
    : randomBytes(24).toString("base64url");
  // The claim secret: separate from the share link, shown only to the
  // creator. A sales demo with an invited email is claimed by that email.
  const invitedEmail = input.invitedEmail?.trim().toLowerCase() || null;
  const claimToken = repeatKey
    ? secretFor("claim", repeatKey)
    : randomBytes(24).toString("base64url");
  const expiresAt = new Date(now.getTime() + DEMO_TTL_MS);

  // A longer suffix: the hosted chat link of a demo is not guessable.
  await insertWithGeneratedSlug(
    storeName,
    (slug) =>
      db.transaction(async (tx) => {
        if (input.domainLimit !== undefined) {
          // One creation per store domain at a time: the count below and
          // this insert cannot interleave with a parallel request.
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`demo-bot:${domain}`}))`,
          );
          const [domainCount] = await tx
            .select({ created: count() })
            .from(demoBot)
            .where(
              and(
                eq(demoBot.domain, domain),
                eq(demoBot.origin, "public"),
                gte(demoBot.createdAt, new Date(now.getTime() - DAY_MS)),
              ),
            );
          if ((domainCount?.created ?? 0) >= input.domainLimit) {
            throw rateLimited();
          }
        }
        if (repeatKey) {
          // The first request may still be running when the list comes again.
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`demo-bot:${token}`}))`,
          );
          const [built] = await tx
            .select({ id: demoBot.id })
            .from(demoBot)
            .where(eq(demoBot.token, token));
          if (built) return;
        }
        const agentId = generateId();
        await tx.insert(agent).values({
          id: agentId,
          workspaceId: DEMO_WORKSPACE_ID,
          name: storeName.slice(0, 255),
          slug,
          status: "active",
          branding: { language: "ar" },
          suggestedPrompts: [
            t("demo.prompts.shipping"),
            t("demo.prompts.returns"),
            t("demo.prompts.payment"),
          ],
        });
        await tx.insert(agentVersion).values({
          agentId,
          versionNumber: 1,
          systemPrompt: defaults.systemPrompt,
          refusalPhrase: defaults.refusalPhrase,
          modelName: aiConfig.chatModel,
          createdBy: input.createdBy ?? null,
        });

        const sourceId = generateId();
        const contentHash = createHash("sha256")
          .update(`${DEMO_WORKSPACE_ID}:${sourceId}:${seed.seedUrl}`)
          .digest("hex");
        await tx.insert(dataSource).values({
          id: sourceId,
          workspaceId: DEMO_WORKSPACE_ID,
          agentId,
          type: "url",
          name: seed.seedUrl.slice(0, 255),
          status: "pending",
          contentHash,
          metadata: {
            contentType: "text/markdown",
            seedUrl: seed.seedUrl,
            requestUrl: input.storeUrl,
            origin: seed.origin,
            maxDepth: DEMO_CRAWL_MAX_DEPTH,
            maxPages: DEMO_CRAWL_MAX_PAGES,
            focus: STORE_POLICIES_FOCUS,
          },
        });
        await insertActiveSourceJob(tx, {
          workspaceId: DEMO_WORKSPACE_ID,
          sourceId,
          type: "crawl",
          payload: null,
          idempotencyKey: `${sourceId}:${contentHash}`,
        });

        await tx.insert(demoBot).values({
          token,
          claimTokenHash: hashClaimToken(claimToken).toString("hex"),
          invitedEmail,
          agentId,
          storeUrl: seed.seedUrl,
          domain,
          origin: input.origin,
          createdBy: input.createdBy ?? null,
          locale: input.locale,
          expiresAt,
          createdAt: now,
        });
      }),
    () => `${randomSlugSuffix()}${randomSlugSuffix()}`,
  );

  return {
    token,
    claimToken: invitedEmail ? null : claimToken,
    expiresAt,
    storeUrl: seed.seedUrl,
    domain,
  };
};

/**
 * The public form: limited per client (IPv6 per /64) and in total before
 * any DNS lookup or crawl, and per registrable store domain by the demos
 * actually created there in the last day. A refused request is a 429.
 */
export const createPublicDemoBot = async (
  input: { storeUrl: string; locale: string; headers: Headers },
  options: { now?: Date; deps?: DnsDeps } = {},
) => {
  const { storeUrl } = createDemoBotSchema.parse(input);
  const now = options.now ?? new Date();
  if (!(await consumeDemoBotLimit(input.headers, now.getTime()))) {
    throw rateLimited();
  }
  return createDemoBot(
    {
      storeUrl,
      locale: input.locale,
      origin: "public",
      domainLimit: DEMO_CREATE_DOMAIN_LIMIT_PER_DAY,
    },
    { ...options, now },
  );
};

const invitedEmailSchema = z.string().trim().toLowerCase().email().max(320);

/**
 * Sales mode: an admin turns a list of store URLs into demo links. Each
 * line is a store URL, optionally followed by the store owner's email: then
 * only that (verified) email may claim it; otherwise the returned claim
 * token is the key. No public limits (admin only); each address still
 * passes the SSRF guard. One failing line does not stop the others. A list
 * sent again with its `batchId` returns the demos it already built.
 */
export const createSalesDemoBots = async (
  input: {
    urls: string[];
    locale: string;
    userId: string;
    batchId?: string;
  },
  options: { now?: Date; deps?: DnsDeps } = {},
) => {
  const batchId = input.batchId ?? generateId();
  const results: {
    /** As typed, with its email: what goes back in the box to try again. */
    line: string;
    url: string;
    token: string | null;
    claimToken: string | null;
    invitedEmail: string | null;
    error: string | null;
  }[] = [];
  for (const line of new Set(input.urls.map((raw) => raw.trim()))) {
    const parts = line.split(/[\s,;]+/).filter(Boolean);
    const [url = "", email] = parts;
    if (!url) continue;
    const failed = (error: string) =>
      results.push({
        line,
        url,
        token: null,
        claimToken: null,
        invitedEmail: null,
        error,
      });
    const parsed = demoStoreUrlSchema.safeParse(url);
    if (!parsed.success || parts.length > 2) {
      failed("demo.invalid_url");
      continue;
    }
    const invited = email ? invitedEmailSchema.safeParse(email) : null;
    if (invited && !invited.success) {
      failed("demo.invalid_email");
      continue;
    }
    try {
      const created = await createDemoBot(
        {
          storeUrl: parsed.data,
          locale: input.locale,
          origin: "sales",
          createdBy: input.userId,
          invitedEmail: invited?.data ?? null,
          repeatKey: `${input.userId}:${batchId}:${line}`,
        },
        options,
      );
      results.push({
        line,
        url,
        token: created.token,
        claimToken: created.claimToken,
        invitedEmail: invited?.data ?? null,
        error: null,
      });
    } catch (error) {
      const code =
        error instanceof HttpException
          ? (error.code ?? "error.general")
          : "error.general";
      failed(code);
    }
  }
  return results;
};

const findDemo = async (token: string) => {
  if (!token || token.length > 128) return null;
  const [row] = await db
    .select()
    .from(demoBot)
    .where(eq(demoBot.token, token))
    .limit(1);
  return row ?? null;
};

const notFound = () =>
  new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "demo.not_found",
    message: "Demo not found",
  });

const sourceStatus = (statuses: string[]): DemoStatus => {
  if (statuses.includes("ready")) return "ready";
  if (statuses.length > 0 && statuses.every((s) => s === "failed")) {
    return "failed";
  }
  return "indexing";
};

/** What the public demo page shows: progress, then the chat. */
export const getDemoBotStatus = async (token: string, now = new Date()) => {
  const row = await findDemo(token);
  if (!row) throw notFound();

  const base = {
    storeUrl: row.storeUrl,
    domain: row.domain,
    expiresAt: row.expiresAt.toISOString(),
    agent: null as { name: string; slug: string; workspaceSlug: string } | null,
  };
  if (row.claimedAt) return { ...base, status: "claimed" as DemoStatus };
  if (!row.agentId || row.expiresAt <= now) {
    return { ...base, status: "expired" as DemoStatus };
  }

  const [found] = await db
    .select({ name: agent.name, slug: agent.slug })
    .from(agent)
    .where(
      and(eq(agent.id, row.agentId), eq(agent.workspaceId, DEMO_WORKSPACE_ID)),
    );
  if (!found) return { ...base, status: "expired" as DemoStatus };

  const sources = await db
    .select({ status: dataSource.status })
    .from(dataSource)
    .where(eq(dataSource.agentId, row.agentId));
  const status = sourceStatus(sources.map((s) => s.status));
  return {
    ...base,
    status,
    agent:
      status === "ready"
        ? { ...found, workspaceSlug: DEMO_WORKSPACE_SLUG }
        : null,
  };
};

const demoExpired = () =>
  new HttpException(HttpStatusCode.GONE, {
    code: "demo.expired",
    message: "This demo has expired",
  });

/**
 * Every public route of an agent in the demo workspace (config, hosted
 * page, chat): refused with 410 once its demo expired.
 */
export const assertDemoAgentLive = async (
  agentId: string,
  now = new Date(),
) => {
  const [row] = await db
    .select({
      id: demoBot.id,
      expiresAt: demoBot.expiresAt,
      firstChattedAt: demoBot.firstChattedAt,
    })
    .from(demoBot)
    .where(eq(demoBot.agentId, agentId))
    .limit(1);
  if (!row || row.expiresAt <= now) throw demoExpired();
  return row;
};

/**
 * One visitor turn with a demo agent (called by the public chat for agents
 * of the demo workspace): refused once the demo expired, limited per bot,
 * per client IP and in total. Records the first chat (funnel event).
 */
export const consumeDemoChatTurn = async ({
  agentId,
  clientIp,
  now = new Date(),
}: {
  agentId: string;
  clientIp: string | null;
  now?: Date;
}) => {
  const row = await assertDemoAgentLive(agentId, now);

  const ipKey = rateLimitIpKey(demoIpBucket(clientIp));
  const outcome = await checkAndConsumeRateLimits(
    [
      {
        scope: "session",
        key: `demo-chat:bot:${agentId}`,
        limit: DEMO_CHAT_TURNS_PER_BOT_PER_DAY,
        windowMs: DAY_MS,
      },
      {
        scope: "workspace",
        key: "demo-chat:all",
        limit: DEMO_CHAT_TURNS_GLOBAL_PER_HOUR,
        windowMs: HOUR_MS,
      },
      ...(ipKey
        ? [
            {
              scope: "ip" as const,
              key: `demo-chat:${ipKey}`,
              limit: DEMO_CHAT_TURNS_PER_IP_PER_HOUR,
              windowMs: HOUR_MS,
            },
          ]
        : []),
    ],
    now.getTime(),
    "closed",
  );
  if (!outcome.allowed && outcome.exceeded) {
    throwRateLimitExceeded(outcome.exceeded);
  }

  if (!row.firstChattedAt) {
    await db
      .update(demoBot)
      .set({ firstChattedAt: now })
      .where(
        and(eq(demoBot.id, row.id), sql`${demoBot.firstChattedAt} is null`),
      );
  }
};

const CLAIM_ROLES = new Set(["owner", "admin"]);

/** True when the user is an owner or admin of the workspace. */
const canClaimInto = async (userId: string, workspaceId: string) => {
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(
      and(eq(member.userId, userId), eq(member.organizationId, workspaceId)),
    )
    .limit(1);
  return (
    !!row && row.role.split(",").some((role) => CLAIM_ROLES.has(role.trim()))
  );
};

const ACTIVE_JOB_STATUSES = new Set(["queued", "processing"]);

const stillReading = () =>
  new HttpException(HttpStatusCode.CONFLICT, {
    code: "demo.indexing",
    message: "The store is still being read; claim it once it is ready",
  });

/** The demo agent's reading jobs (still in the demo workspace). */
const demoJobsQuery = (executor: typeof db | Transaction, agentId: string) =>
  executor
    .select({ id: ingestionJob.id, status: ingestionJob.status })
    .from(ingestionJob)
    .where(
      and(
        eq(ingestionJob.workspaceId, DEMO_WORKSPACE_ID),
        or(
          inArray(
            ingestionJob.sourceId,
            executor
              .select({ id: dataSource.id })
              .from(dataSource)
              .where(eq(dataSource.agentId, agentId)),
          ),
          eq(ingestionJob.agentId, agentId),
        ),
      ),
    );

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Whether this user may claim the demo now, checked before anything is
 * created (a new workspace included): it exists, is not claimed or expired,
 * the store is read, the account's email is verified, and the user holds
 * the claim secret (or is the invited email of a sales demo). The share
 * link alone never claims.
 */
const assertDemoClaimable = async ({
  token,
  userId,
  claimToken,
  now,
}: {
  token: string;
  userId: string;
  claimToken?: string | null;
  now: Date;
}) => {
  const demo = await findDemo(token);
  if (!demo) throw notFound();
  if (demo.claimedAt) throw alreadyClaimed();
  if (!demo.agentId || demo.expiresAt <= now) throw demoExpired();

  const [account] = await db
    .select({ email: user.email, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (!account?.emailVerified) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "demo.verify_email",
      message: "Verify your email before claiming a demo bot",
    });
  }
  const allowed = demo.invitedEmail
    ? account.email.toLowerCase() === demo.invitedEmail
    : claimTokenMatches(demo.claimTokenHash, claimToken);
  if (!allowed) throw claimForbidden();

  const jobs = await demoJobsQuery(db, demo.agentId);
  if (jobs.some((job) => ACTIVE_JOB_STATUSES.has(job.status))) {
    throw stillReading();
  }
  return demo;
};

const alreadyClaimed = () =>
  new HttpException(HttpStatusCode.CONFLICT, {
    code: "demo.already_claimed",
    message: "This demo bot was already claimed",
  });

const claimForbidden = () =>
  new HttpException(HttpStatusCode.FORBIDDEN, {
    code: "demo.claim_forbidden",
    message: "Only the demo's creator can claim it, into a workspace they own",
  });

/**
 * "Claim this bot": moves the demo agent and its knowledge (sources,
 * chunks, reading jobs) into the user's workspace, where they must be an
 * owner or admin. Visitors' chats with the demo stay behind and are deleted;
 * its AI costs stay with the demo workspace (its spend cap). A demo is
 * claimed once, only once its store is read; an expired one cannot be.
 */
export const claimDemoBot = async ({
  token,
  claimToken,
  userId,
  workspaceId,
  now = new Date(),
}: {
  token: string;
  claimToken?: string | null;
  userId: string;
  workspaceId: string;
  now?: Date;
}) => {
  const demo = await assertDemoClaimable({ token, userId, claimToken, now });
  if (
    isDemoWorkspace(workspaceId) ||
    !(await canClaimInto(userId, workspaceId))
  ) {
    throw claimForbidden();
  }
  await assertWorkspaceAgentQuota(workspaceId);

  const [found] = demo.agentId
    ? await db
        .select({ name: agent.name })
        .from(agent)
        .where(eq(agent.id, demo.agentId))
    : [];

  return insertWithGeneratedSlug(found?.name ?? demo.domain, (slug) =>
    db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(demoBot)
        .where(eq(demoBot.id, demo.id))
        .for("update");
      if (locked?.claimedAt) throw alreadyClaimed();
      const agentId = locked?.agentId;
      if (!agentId || locked.expiresAt <= now) throw demoExpired();

      // Locks the reading jobs: a worker cannot start one while the agent
      // moves, and a running or queued one refuses the claim (its chunks
      // would land in the demo workspace).
      const jobs = await demoJobsQuery(tx, agentId).for("update");
      if (jobs.some((job) => ACTIVE_JOB_STATUSES.has(job.status))) {
        throw stillReading();
      }

      await purgeDemoVisitorData(tx, agentId);
      // Cost records stay with the demo workspace without the agent, so
      // deleting the agent later cannot cascade them out of its spend cap.
      await tx
        .update(aiCostEvent)
        .set({ agentId: null })
        .where(
          and(
            eq(aiCostEvent.workspaceId, DEMO_WORKSPACE_ID),
            eq(aiCostEvent.agentId, agentId),
          ),
        );
      const moved = await tx
        .update(agent)
        .set({ workspaceId, slug })
        .where(
          and(eq(agent.id, agentId), eq(agent.workspaceId, DEMO_WORKSPACE_ID)),
        )
        .returning({ id: agent.id });
      if (moved.length === 0) throw demoExpired();
      await tx
        .update(ingestionJob)
        .set({ workspaceId })
        .where(
          inArray(
            ingestionJob.id,
            jobs.map((job) => job.id),
          ),
        );
      await tx
        .update(documentChunk)
        .set({ workspaceId })
        .where(eq(documentChunk.agentId, agentId));
      await tx
        .update(dataSource)
        .set({ workspaceId })
        .where(eq(dataSource.agentId, agentId));
      await tx
        .update(demoBot)
        .set({ claimedAt: now, claimedBy: userId })
        .where(eq(demoBot.id, demo.id));
      await recordAuditEvent(
        {
          workspaceId,
          actorType: "user",
          actorId: userId,
          action: "agent.demo_claimed",
          resourceType: "agent",
          resourceId: agentId,
          diff: { storeUrl: locked.storeUrl },
        },
        tx,
      );
      return { workspaceId, agentId };
    }),
  );
};

/** Workspaces the user may claim a demo into (owner or admin). */
export const listClaimTargets = async (userId: string) => {
  const rows = await db
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      role: member.role,
    })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId))
    .orderBy(organization.name);
  return rows
    .filter(
      (row) =>
        !isDemoWorkspace(row.id) &&
        row.role.split(",").some((role) => CLAIM_ROLES.has(role.trim())),
    )
    .map(({ id, name, slug }) => ({ id, name, slug }));
};

/**
 * The claim button: into one of the user's workspaces, or (no id) into a
 * new workspace named after the store, created through Better Auth with the
 * user's own session (its hooks run: saved replies, signup source).
 */
export const claimDemoBotForUser = async ({
  token,
  claimToken,
  userId,
  workspaceId,
  headers,
}: {
  token: string;
  claimToken?: string | null;
  userId: string;
  workspaceId: string | null;
  headers: Headers;
}) => {
  let targetId = workspaceId;
  if (!targetId) {
    // No workspace is created for a demo that cannot be claimed.
    const demo = await assertDemoClaimable({
      token,
      userId,
      claimToken,
      now: new Date(),
    });
    if (await hasReachedWorkspaceLimit(userId)) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "organization:error.maximumNumberOfOrganizations",
      });
    }
    if (!(await hasAcceptedAgreement(userId))) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "demo.agreement_required",
        message: "Accept the current agreement to create a workspace",
      });
    }
    const name = demoStoreName(demo.storeUrl);
    const created = await auth.api.createOrganization({
      body: {
        name,
        slug: buildAgentSlug(name, randomSlugSuffix()),
      },
      headers,
    });
    if (!created) throw notFound();
    targetId = created.id;
  }
  const claimed = await claimDemoBot({
    token,
    claimToken,
    userId,
    workspaceId: targetId,
  });
  const [target] = await db
    .select({ slug: organization.slug })
    .from(organization)
    .where(eq(organization.id, targetId));
  return { ...claimed, workspaceSlug: target?.slug ?? "" };
};

/** Demo links the admin page lists, newest first. */
export const DEMO_LIST_LIMIT = 200;

/** Sales mode list: every demo with its funnel state. */
export const listDemoBots = async () => {
  const rows = await db
    .select({
      id: demoBot.id,
      token: demoBot.token,
      storeUrl: demoBot.storeUrl,
      domain: demoBot.domain,
      origin: demoBot.origin,
      expiresAt: demoBot.expiresAt,
      firstChattedAt: demoBot.firstChattedAt,
      claimedAt: demoBot.claimedAt,
      createdAt: demoBot.createdAt,
      hasAgent: sql<boolean>`${demoBot.agentId} is not null`,
    })
    .from(demoBot)
    .orderBy(desc(demoBot.createdAt))
    .limit(DEMO_LIST_LIMIT);
  return { demos: rows };
};

/** Funnel events (#352) of demos created in the window. */
export const countDemoFunnel = async (since: Date) => {
  const [row] = await db
    .select({
      created: count(),
      chatted: count(demoBot.firstChattedAt),
      claimed: count(demoBot.claimedAt),
    })
    .from(demoBot)
    .where(gte(demoBot.createdAt, since));
  return {
    created: row?.created ?? 0,
    chatted: row?.chatted ?? 0,
    claimed: row?.claimed ?? 0,
  };
};
