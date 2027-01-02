/**
 * Messenger and Instagram DMs (issue #107), on the WhatsApp pipeline: the
 * same signed-webhook model, 24-hour window and handoff state machine.
 *
 * Connect: an admin picks the answering agent and goes through Meta's OAuth
 * dialog. The callback exchanges the code for a long-lived user token
 * (never stored) and reads the granted Pages with their tokens and linked
 * Instagram accounts; they wait, as one vault envelope, in a short-lived
 * selection bound to the workspace and the admin. The admin then ticks the
 * Pages to connect: only those are connected, so a Page disconnected here
 * stays disconnected even while Meta still grants it. Each ticked Page is
 * subscribed to the app's webhook first (a refusal writes nothing), then
 * stored, its token a vault envelope, with its audit event. A Page connected
 * to another workspace is left alone unless its token there is dead (the
 * connecting admin just proved access with a fresh one): then it moves. An
 * Instagram account follows Meta's fresh answer to the Page that now has
 * it. Disconnect unsubscribes the Page at Meta, then deletes the row and its
 * token.
 *
 * Inbound: one app-wide webhook, accepted only with a valid
 * `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with the app secret),
 * checked before the body is read. Each DM is routed ONLY by its entry's
 * Page id (Messenger) or Instagram account id, each unique platform-wide,
 * and stored once: its provider id is `meta:<channel>:<mid>`, unique, so a
 * redelivery stores and answers nothing. Threads are one per (Page,
 * platform, customer) and go through the shared handoff state machine.
 * Outbound replies are pushed by `outbound.ts`, inside Meta's 24-hour window
 * only; a Page whose token Meta refuses is disabled until reconnected.
 *
 * Simulator (local and e2e, never production): sandbox Pages are created
 * without Meta, and simulated DMs run the same store-and-answer path.
 */
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { and, desc, eq, gt, inArray, lt, ne, or, sql } from "@workspace/db";
import {
  agent,
  contact,
  conversation,
  message,
  metaChannel,
  metaOAuthSelection,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { generateId, HttpException } from "@workspace/shared/utils";

import { checkAndConsumeRateLimits } from "../../abuse/rate-limiter";
import { REACHABLE_AGENT_STATUSES } from "../../agents/status";
import {
  acquireWorkspaceAuditLocks,
  recordAuditEvent,
} from "../../audit/service";
import { claimTrialIdentities } from "../../billing/trial-identity";
import {
  assertAgentInWorkspace,
  executeGroundedChatTurn,
} from "../../chat/service";
import {
  AGENT_NOT_LIVE_REASON,
  handOffUnanswered,
  recordVisitorMessage,
} from "../../escalation/handoff";
import { handOffMediaOnly } from "../../escalation/notice";
import { recordMissionReply } from "../../missions/service";
import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
} from "../../tools/secrets-vault";
import { enqueueConversationCreated } from "../../webhooks/outbox";
import {
  safeErrorInfo,
  THREAD_CONTINUITY_MS,
  verifyMetaSignature,
} from "../../whatsapp/service";
import { isServiceWindowOpen } from "../../whatsapp/window";
import { applyStoredChannelKeyword, contactOfChat } from "../opt-out";
import { getMetaClient } from "./client";
import { getMetaAppConfig, metaRedirectUri } from "./config";
import { deliverPendingMetaReplies } from "./outbound";
import { parseMetaWebhook } from "./parse";
import {
  decryptPageToken,
  encryptPageToken,
  metaSelectionAad,
  metaThreadKey,
} from "./secrets";

import type { AuditTx, RecordAuditEventInput } from "../../audit/service";
import type { MetaClient, MetaPage } from "./client";
import type { MetaAppConfig, MetaOAuthState } from "./config";
import type { InboundMetaEvent } from "./parse";
import type { MetaChannelRow, MetaPlatform } from "./secrets";

type RecordedVisitorMessage = Awaited<ReturnType<typeof recordVisitorMessage>>;

const EVENTS_PER_CHANNEL_PER_MINUTE = 600;
/** How long the Pages of a sign-in wait for the admin's selection. */
const SELECTION_TTL_MS = 15 * 60 * 1000;
/** Most Pages one sign-in returns (5 Graph pages of 100). */
const MAX_SELECTION_PAGES = 500;

export interface MetaActor {
  workspaceId: string;
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

function isUniqueViolation(error: unknown): boolean {
  const code =
    (error as { code?: unknown; cause?: { code?: unknown } } | null)?.cause
      ?.code ?? (error as { code?: unknown } | null)?.code;
  return code === "23505";
}

function auditMeta(actor: MetaActor) {
  return {
    workspaceId: actor.workspaceId,
    actorType: "user" as const,
    actorId: actor.userId,
    resourceType: "meta_channel",
    ipAddress: actor.ipAddress ?? null,
    userAgent: actor.userAgent ?? null,
  };
}

/** Another workspace's audit trail: no actor or request of this one. */
function systemAudit(workspaceId: string) {
  return {
    workspaceId,
    actorType: "system" as const,
    actorId: null,
    resourceType: "meta_channel",
  };
}

function notFound(): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: "Page not found",
  });
}

// ---------------------------------------------------------------------------
// Connection management
// ---------------------------------------------------------------------------

/** Never exposes the Page token. */
export function serializeMetaChannel(row: MetaChannelRow) {
  return {
    id: row.id,
    status: row.status,
    disabledReason: row.disabledReason,
    agentId: row.agentId,
    pageId: row.pageId,
    pageName: row.pageName,
    instagramAccountId: row.instagramAccountId,
    instagramUsername: row.instagramUsername,
    sandbox: row.sandbox,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listMetaChannels(workspaceId: string) {
  return db
    .select()
    .from(metaChannel)
    .where(eq(metaChannel.workspaceId, workspaceId))
    .orderBy(desc(metaChannel.createdAt));
}

/** How connecting the ticked Pages went, page by page. */
export interface MetaConnectOutcome {
  status: "connected" | "none";
  connected: number;
  refreshed: number;
  /** Connected without their Instagram account (linked elsewhere). */
  messengerOnly: number;
  /** Pages connected to another workspace (left alone). */
  taken: number;
  /** Pages whose webhook subscription Meta refused (nothing kept). */
  failed: number;
}

/** What a finished Meta sign-in produced. */
export type MetaSignInOutcome =
  | { status: "select"; selectionId: string }
  | { status: "none" | "failed" };

function graphClient(): MetaClient {
  const client = getMetaClient();
  // Only a sandbox page selects a failure; the Graph client is always one.
  if ("ok" in client) throw new Error("Meta Graph client unavailable");
  return client;
}

const metaIdSchema = z.string().regex(/^\d{1,32}$/);

const storedPagesSchema = z
  .array(
    z.object({
      id: metaIdSchema,
      name: z.string().max(200).nullable(),
      accessToken: z.string().min(1).max(4096),
      instagram: z
        .object({ id: metaIdSchema, username: z.string().max(100).nullable() })
        .nullable(),
    }),
  )
  .max(MAX_SELECTION_PAGES);

type SelectionRow = typeof metaOAuthSelection.$inferSelect;

/** The selection's Pages with their tokens; null when unreadable. */
function readSelectionPages(row: SelectionRow): MetaPage[] | null {
  try {
    const parsed = storedPagesSchema.safeParse(
      JSON.parse(
        decryptWorkspaceSecret(
          row.workspaceId,
          metaSelectionAad(row.id),
          row.pagesEncrypted,
        ),
      ),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    logger.warn({ selectionId: row.id }, "Meta selection could not be read");
    return null;
  }
}

/** The actor's own live selection: bound to workspace and user. */
function selectionOf(actor: MetaActor, selectionId: string) {
  return and(
    eq(metaOAuthSelection.id, selectionId),
    eq(metaOAuthSelection.workspaceId, actor.workspaceId),
    eq(metaOAuthSelection.userId, actor.userId),
    gt(metaOAuthSelection.expiresAt, new Date()),
  );
}

/**
 * Finishes Meta's OAuth dialog for `state`'s workspace: the granted Pages
 * (with their tokens, encrypted) wait in a selection for the admin to tick.
 * The user token is used here and dropped.
 */
export async function startMetaPageSelection(
  config: MetaAppConfig,
  state: MetaOAuthState,
  input: { code: string },
): Promise<MetaSignInOutcome> {
  await assertAgentInWorkspace(state.workspaceId, state.agentId);
  const client = graphClient();
  const short = await client.exchangeCode({
    appId: config.appId,
    appSecret: config.appSecret,
    redirectUri: metaRedirectUri(config),
    code: input.code,
  });
  const long = short.ok
    ? await client.extendUserToken({
        appId: config.appId,
        appSecret: config.appSecret,
        accessToken: short.value.accessToken,
      })
    : short;
  const pages = long.ok ? await client.listPages(long.value.accessToken) : long;
  if (!pages.ok) {
    logger.warn({ code: pages.code }, "Meta OAuth could not be completed");
    return { status: "failed" };
  }
  if (pages.value.length === 0) return { status: "none" };

  const id = generateId();
  const now = new Date();
  await db.transaction(async (tx) => {
    // One selection per admin and workspace; expired ones go as well.
    await tx
      .delete(metaOAuthSelection)
      .where(
        or(
          lt(metaOAuthSelection.expiresAt, now),
          and(
            eq(metaOAuthSelection.workspaceId, state.workspaceId),
            eq(metaOAuthSelection.userId, state.userId),
          ),
        ),
      );
    await tx.insert(metaOAuthSelection).values({
      id,
      workspaceId: state.workspaceId,
      userId: state.userId,
      agentId: state.agentId,
      pagesEncrypted: encryptWorkspaceSecret(
        state.workspaceId,
        metaSelectionAad(id),
        JSON.stringify(pages.value.slice(0, MAX_SELECTION_PAGES)),
      ),
      expiresAt: new Date(now.getTime() + SELECTION_TTL_MS),
    });
  });
  return { status: "select", selectionId: id };
}

/**
 * The Pages of the actor's selection, never their tokens. Pages connected
 * to this workspace come ticked; any other one (a Page disconnected here
 * included) waits for the admin to tick it.
 */
export async function getMetaPageSelection(
  actor: MetaActor,
  selectionId: string,
) {
  const [row] = await db
    .select()
    .from(metaOAuthSelection)
    .where(selectionOf(actor, selectionId))
    .limit(1);
  const pages = row ? readSelectionPages(row) : null;
  if (!row || !pages) throw notFound();
  const here = pages.length
    ? await db
        .select({ pageId: metaChannel.pageId })
        .from(metaChannel)
        .where(
          and(
            eq(metaChannel.workspaceId, actor.workspaceId),
            inArray(
              metaChannel.pageId,
              pages.map((page) => page.id),
            ),
          ),
        )
    : [];
  const connected = new Set(here.map((r) => r.pageId));
  return {
    id: row.id,
    agentId: row.agentId,
    expiresAt: row.expiresAt,
    pages: pages.map((page) => ({
      pageId: page.id,
      pageName: page.name,
      instagramAccountId: page.instagram?.id ?? null,
      instagramUsername: page.instagram?.username ?? null,
      connected: connected.has(page.id),
    })),
  };
}

/** Drops the actor's selection unused. */
export async function discardMetaPageSelection(
  actor: MetaActor,
  selectionId: string,
): Promise<void> {
  const removed = await db
    .delete(metaOAuthSelection)
    .where(selectionOf(actor, selectionId))
    .returning({ id: metaOAuthSelection.id });
  if (removed.length === 0) throw notFound();
}

/**
 * Connects ONLY the ticked Pages of the actor's selection with its agent.
 * The selection is used once: deleted before anything is connected.
 */
export async function confirmMetaPageSelection(
  actor: MetaActor,
  selectionId: string,
  pageIds: readonly string[],
): Promise<MetaConnectOutcome> {
  const [row] = await db
    .delete(metaOAuthSelection)
    .where(selectionOf(actor, selectionId))
    .returning();
  const pages = row ? readSelectionPages(row) : null;
  if (!row || !pages) throw notFound();
  await assertAgentInWorkspace(actor.workspaceId, row.agentId);

  const ticked = new Set(pageIds);
  const outcome: MetaConnectOutcome = {
    status: "none",
    connected: 0,
    refreshed: 0,
    messengerOnly: 0,
    taken: 0,
    failed: 0,
  };
  const client = graphClient();
  for (const page of pages) {
    if (!ticked.has(page.id)) continue;
    const result = await connectGrantedPage(client, actor, row.agentId, page);
    outcome[result.kind] += 1;
    if (result.messengerOnly) outcome.messengerOnly += 1;
  }
  outcome.status =
    outcome.connected + outcome.refreshed > 0 ? "connected" : "none";
  return outcome;
}

interface GrantResult {
  kind: "connected" | "refreshed" | "taken" | "failed";
  /** Connected without the Page's Instagram account (linked elsewhere). */
  messengerOnly: boolean;
}

const TAKEN: GrantResult = { kind: "taken", messengerOnly: false };

/** True when Meta refuses the row's own Page token (revoked, Page lost). */
async function hasDeadToken(row: MetaChannelRow): Promise<boolean> {
  const token = decryptPageToken(row);
  if (!token) return true;
  const client = getMetaClient(row);
  if ("ok" in client) return false;
  const probe = await client.probePage(row.pageId, token);
  return !probe.ok && probe.code === "unauthorized";
}

async function connectGrantedPage(
  client: MetaClient,
  actor: MetaActor,
  agentId: string,
  page: MetaPage,
): Promise<GrantResult> {
  const [holder] = await db
    .select()
    .from(metaChannel)
    .where(eq(metaChannel.pageId, page.id))
    .limit(1);
  // Another workspace keeps its Page unless Meta refuses its token there.
  let releasable: ReleasableHolder | null = null;
  if (holder && holder.workspaceId !== actor.workspaceId) {
    if (!(await hasDeadToken(holder))) return TAKEN;
    releasable = {
      id: holder.id,
      pageTokenEncrypted: holder.pageTokenEncrypted,
    };
  }

  // Subscribed first: when Meta refuses, nothing is written.
  const subscribed = await client.subscribePage(page.id, page.accessToken);
  if (!subscribed.ok) {
    logger.warn(
      { code: subscribed.code },
      "Meta refused the Page webhook subscription",
    );
    return { kind: "failed", messengerOnly: false };
  }

  for (const withInstagram of [true, false]) {
    try {
      return await db.transaction((tx) =>
        writeGrantedPage(tx, actor, agentId, page, {
          withInstagram,
          releasable,
        }),
      );
    } catch (error) {
      // The Instagram account was linked to another Page meanwhile: the
      // Page connects for Messenger only.
      if (!isUniqueViolation(error)) throw error;
    }
  }
  return TAKEN;
}

/** The other workspace's row as it was when its token was probed dead. */
type ReleasableHolder = Pick<MetaChannelRow, "id" | "pageTokenEncrypted">;

/** Stores one granted Page with its audit trail, in one transaction. */
async function writeGrantedPage(
  tx: AuditTx,
  actor: MetaActor,
  agentId: string,
  page: MetaPage,
  options: { withInstagram: boolean; releasable: ReleasableHolder | null },
): Promise<GrantResult> {
  const instagram = options.withInstagram ? page.instagram : null;
  // Serialises connects of this Page (and of its Instagram account).
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`meta-page:${page.id}`}))`,
  );
  if (instagram) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`meta-ig:${instagram.id}`}))`,
    );
  }
  // The rows this connect may write (the Page's, the Instagram account's
  // old Page's), locked up front in one order: two workspaces moving each
  // other's accounts at once would otherwise each update the other's row,
  // then wait on each other (#692).
  await tx
    .select({ id: metaChannel.id })
    .from(metaChannel)
    .where(
      instagram
        ? or(
            eq(metaChannel.pageId, page.id),
            eq(metaChannel.instagramAccountId, instagram.id),
          )
        : eq(metaChannel.pageId, page.id),
    )
    .orderBy(metaChannel.id)
    .for("update");
  const [holder] = await tx
    .select()
    .from(metaChannel)
    .where(eq(metaChannel.pageId, page.id))
    .limit(1);
  // The audit events of what moves away, recorded once this connect's
  // writes are done (below).
  const otherAudits: RecordAuditEventInput[] = [];
  let moved = false;
  if (holder && holder.workspaceId !== actor.workspaceId) {
    // Only the row whose dead token was just seen moves: a reconnect there
    // since the probe (a fresh token) keeps the Page where it is.
    const probed = options.releasable;
    if (
      !probed ||
      holder.id !== probed.id ||
      holder.pageTokenEncrypted !== probed.pageTokenEncrypted
    ) {
      return TAKEN;
    }
    await tx.delete(metaChannel).where(eq(metaChannel.id, holder.id));
    otherAudits.push({
      ...systemAudit(holder.workspaceId),
      action: "meta.page_released",
      resourceId: holder.id,
      diff: { pageId: holder.pageId, reason: "token_revoked" },
    });
    moved = true;
  }
  const existing = holder && !moved ? holder : null;
  const id = existing?.id ?? generateId();

  // Meta's fresh answer links the Instagram account to this Page: it no
  // longer routes to the Page it was linked to before.
  let instagramMoved = false;
  if (instagram) {
    const [previous] = await tx
      .select()
      .from(metaChannel)
      .where(
        and(
          eq(metaChannel.instagramAccountId, instagram.id),
          ne(metaChannel.id, id),
        ),
      )
      .limit(1);
    if (previous) {
      await tx
        .update(metaChannel)
        .set({ instagramAccountId: null, instagramUsername: null })
        .where(eq(metaChannel.id, previous.id));
      otherAudits.push({
        ...(previous.workspaceId === actor.workspaceId
          ? auditMeta(actor)
          : systemAudit(previous.workspaceId)),
        action: "meta.instagram_moved",
        resourceId: previous.id,
        diff: {
          pageId: previous.pageId,
          instagramAccountId: instagram.id,
          reason: "linked_to_another_page",
        },
      });
      instagramMoved = true;
    }
  }

  const fields = {
    pageName: page.name,
    instagramAccountId: instagram?.id ?? null,
    instagramUsername: instagram?.username ?? null,
    pageTokenEncrypted: encryptPageToken(
      actor.workspaceId,
      id,
      page.accessToken,
    ),
    status: "connected" as const,
    disabledReason: null,
  };
  // A reconnect refreshes the token and Instagram link; the agent stays.
  const [row] = existing
    ? await tx
        .update(metaChannel)
        .set(fields)
        .where(
          and(
            eq(metaChannel.id, id),
            eq(metaChannel.workspaceId, actor.workspaceId),
          ),
        )
        .returning()
    : await tx
        .insert(metaChannel)
        .values({
          id,
          workspaceId: actor.workspaceId,
          agentId,
          pageId: page.id,
          ...fields,
          createdBy: actor.userId,
        })
        .returning();
  if (!row) throw new Error("Meta channel could not be written");
  // The audit chains in one order: another takeover (a Shopify, Salla or
  // Zid connect, another Page) may audit the same workspaces the other way
  // round (#692). Before the trial claim, which takes this workspace's
  // chain, then its row (#736).
  await acquireWorkspaceAuditLocks(tx, [
    actor.workspaceId,
    ...otherAudits.map((audit) => audit.workspaceId),
  ]);
  // Meta's OAuth granted the Page (and linked the Instagram account) and
  // took its webhook subscription: one trial per Page or account (#686).
  const trialEnded = await claimTrialIdentities(tx, actor.workspaceId, [
    { kind: "meta_page", id: page.id },
    ...(instagram
      ? [{ kind: "meta_instagram" as const, id: instagram.id }]
      : []),
  ]);
  for (const audit of otherAudits) {
    await recordAuditEvent(audit, tx);
  }
  await recordAuditEvent(
    {
      ...auditMeta(actor),
      action: "meta.page_connected",
      resourceId: row.id,
      diff: {
        agentId: row.agentId,
        pageId: row.pageId,
        pageName: row.pageName,
        instagramAccountId: row.instagramAccountId,
        instagramUsername: row.instagramUsername,
        reconnected: Boolean(existing),
        movedFromAnotherWorkspace: moved,
        instagramMoved,
        ...(trialEnded ? { trialEnded } : {}),
      },
    },
    tx,
  );
  return {
    kind: existing ? "refreshed" : "connected",
    messengerOnly: page.instagram !== null && instagram === null,
  };
}

function randomDigits(length: number): string {
  let digits = "";
  for (let i = 0; i < length; i += 1) digits += String(randomInt(10));
  return digits;
}

/** Simulator: a sandbox Page (and Instagram account) made without Meta. */
export async function connectSimulatedPage(
  actor: MetaActor,
  input: { agentId: string; pageName?: string; withInstagram: boolean },
): Promise<MetaChannelRow> {
  await assertAgentInWorkspace(actor.workspaceId, input.agentId);
  const id = generateId();
  const pageName = input.pageName?.trim() || "Test Page";
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(metaChannel)
      .values({
        id,
        workspaceId: actor.workspaceId,
        agentId: input.agentId,
        // Real ids are numeric too; the 9 prefix keeps these recognisable.
        pageId: `9${randomDigits(15)}`,
        pageName,
        instagramAccountId: input.withInstagram ? `9${randomDigits(16)}` : null,
        instagramUsername: input.withInstagram ? "test.page" : null,
        pageTokenEncrypted: encryptPageToken(
          actor.workspaceId,
          id,
          `sim-${randomBytes(24).toString("base64url")}`,
        ),
        status: "connected",
        sandbox: true,
        createdBy: actor.userId,
      })
      .returning();
    if (!row) throw new Error("Simulated Page could not be created");
    await recordAuditEvent(
      {
        ...auditMeta(actor),
        action: "meta.page_connected",
        resourceId: row.id,
        diff: {
          agentId: row.agentId,
          pageId: row.pageId,
          pageName: row.pageName,
          instagramAccountId: row.instagramAccountId,
          sandbox: true,
        },
      },
      tx,
    );
    return row;
  });
}

/**
 * Disconnects a Page: unsubscribes it from the app's webhook (a revoked
 * token has nothing left to unsubscribe), then deletes the row with the
 * token. The row goes even when Meta cannot be reached; `unsubscribed`
 * says so.
 */
export async function disconnectMetaChannel(
  actor: MetaActor,
  channelId: string,
): Promise<{ unsubscribed: boolean }> {
  const [row] = await db
    .select()
    .from(metaChannel)
    .where(
      and(
        eq(metaChannel.id, channelId),
        eq(metaChannel.workspaceId, actor.workspaceId),
      ),
    )
    .limit(1);
  if (!row) throw notFound();

  const token = decryptPageToken(row);
  const client = getMetaClient(row);
  let unsubscribed = false;
  if (token && !("ok" in client)) {
    const removed = await client.unsubscribePage(row.pageId, token);
    unsubscribed = removed.ok || removed.code === "unauthorized";
  }

  await db.transaction(async (tx) => {
    await tx
      .delete(metaChannel)
      .where(
        and(
          eq(metaChannel.id, row.id),
          eq(metaChannel.workspaceId, actor.workspaceId),
        ),
      );
    await recordAuditEvent(
      {
        ...auditMeta(actor),
        action: "meta.page_disconnected",
        resourceId: row.id,
        diff: {
          pageId: row.pageId,
          pageName: row.pageName,
          instagramAccountId: row.instagramAccountId,
          unsubscribed,
        },
      },
      tx,
    );
  });
  return { unsubscribed };
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

/** Meta's GET handshake: the configured verify token, constant-time. */
export function verifyMetaWebhookSubscription(token: string): boolean {
  const expected = getMetaAppConfig()?.verifyToken;
  if (!expected) return false;
  const left = Buffer.from(token, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Post-ack work of one stored DM (the AI turn and the push). */
export type MetaTurn = (
  waitUntil: (task: Promise<unknown>) => void,
) => Promise<void>;

export interface MetaWebhookReceipt {
  turns: MetaTurn[];
  /** DMs that could not be stored (Meta should redeliver). */
  failed: number;
}

async function findRoutedChannel(
  platform: MetaPlatform,
  accountId: string,
): Promise<MetaChannelRow | null> {
  const [row] = await db
    .select()
    .from(metaChannel)
    .where(
      and(
        platform === "messenger"
          ? eq(metaChannel.pageId, accountId)
          : eq(metaChannel.instagramAccountId, accountId),
        ne(metaChannel.status, "disabled"),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Verifies, routes and stores one webhook delivery. The signature is
 * checked over the raw bytes before they are parsed. Unknown accounts, and
 * Pages over their per-minute limit, are acknowledged and dropped (Meta
 * would otherwise retry the whole batch, every other Page's DMs included).
 */
export async function receiveMetaWebhook(input: {
  rawBody: Buffer;
  signature: string;
}): Promise<MetaWebhookReceipt> {
  const config = getMetaAppConfig();
  if (!config) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "meta.not_configured",
      message: "The Meta webhook is not configured",
    });
  }
  if (!verifyMetaSignature(input.rawBody, input.signature, config.appSecret)) {
    throw new HttpException(HttpStatusCode.UNAUTHORIZED, {
      code: "meta.invalid_signature",
      message: "Invalid or missing webhook signature",
    });
  }
  let payload: unknown = null;
  try {
    payload = JSON.parse(input.rawBody.toString("utf8"));
  } catch {
    // Signed yet unreadable: nothing in it to store.
  }

  const receipt: MetaWebhookReceipt = { turns: [], failed: 0 };
  // Run last: their handoff would silence the AI for text in the same batch.
  const mediaTurns: MetaWebhookReceipt["turns"] = [];
  const channels = new Map<string, MetaChannelRow | null>();
  const dropped = new Map<string, number>();
  for (const event of parseMetaWebhook(payload)) {
    const routeKey = `${event.platform}:${event.accountId}`;
    if (!channels.has(routeKey)) {
      const found = await findRoutedChannel(event.platform, event.accountId);
      if (found) {
        const outcome = await checkAndConsumeRateLimits([
          {
            scope: "workspace",
            key: `meta:webhook:${found.id}`,
            limit: EVENTS_PER_CHANNEL_PER_MINUTE,
            windowMs: 60_000,
          },
        ]);
        if (!outcome.allowed) dropped.set(found.id, 0);
      }
      channels.set(routeKey, found);
    }
    const channel = channels.get(routeKey);
    if (!channel) continue;
    const droppedSoFar = dropped.get(channel.id);
    if (droppedSoFar !== undefined) {
      dropped.set(channel.id, droppedSoFar + 1);
      continue;
    }
    try {
      const stored = await storeMetaEvent(channel, event);
      if (stored) {
        (event.aiText ? receipt.turns : mediaTurns).push((waitUntil) =>
          runMetaTurn(channel, stored, waitUntil),
        );
      }
    } catch (error) {
      // Driver errors carry payload values: log the class only.
      logger.error(
        { ...safeErrorInfo(error), channelId: channel.id },
        "Meta DM could not be stored",
      );
      receipt.failed += 1;
    }
  }
  for (const [channelId, count] of dropped) {
    // Counts only: no ids of the customers or content.
    logger.warn(
      { channelId, dropped: count },
      "Meta webhook rate limited: the Page's DMs were dropped",
    );
  }
  receipt.turns.push(...mediaTurns);
  return receipt;
}

// ---------------------------------------------------------------------------
// Inbound
// ---------------------------------------------------------------------------

/** Provider id of a stored DM (unique: a redelivery fails on it). */
export function metaProviderKey(channelId: string, eventKey: string) {
  return `meta:${channelId}:${eventKey}`;
}

async function findOrCreateContact(
  workspaceId: string,
  channelId: string,
  event: InboundMetaEvent,
): Promise<string> {
  // PSIDs and IGSIDs are scoped to the Page / account that received them.
  const visitorId = `${event.platform === "messenger" ? "fb" : "ig"}:${event.senderId}`;
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`meta-contact:${workspaceId}:${visitorId}`}))`,
    );
    const chatContactId = await contactOfChat(tx, {
      workspaceId,
      channel: event.platform,
      threadKey: metaThreadKey(event.platform, channelId, event.senderId),
    });
    if (chatContactId) return chatContactId;
    const [found] = await tx
      .select({ id: contact.id })
      .from(contact)
      .where(
        and(
          eq(contact.workspaceId, workspaceId),
          eq(contact.channel, event.platform),
          eq(contact.visitorId, visitorId),
        ),
      )
      .limit(1);
    if (found) return found.id;
    const [created] = await tx
      .insert(contact)
      .values({ workspaceId, visitorId, channel: event.platform })
      .returning({ id: contact.id });
    if (!created) throw new Error("Meta contact could not be created");
    return created.id;
  });
}

/**
 * The customer's thread on this Page and platform: the latest one still
 * open, or closed less than 24h ago (it reopens on ingest); else a new one.
 */
async function findOrCreateConversation(
  channel: MetaChannelRow,
  contactId: string,
  event: InboundMetaEvent,
): Promise<string> {
  const threadKey = metaThreadKey(event.platform, channel.id, event.senderId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${threadKey}))`);
    const continuityStart = new Date(Date.now() - THREAD_CONTINUITY_MS);
    const [open] = await tx
      .select({ id: conversation.id })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, channel.workspaceId),
          eq(conversation.contactId, contactId),
          eq(conversation.visitorId, threadKey),
          eq(conversation.agentId, channel.agentId),
          eq(conversation.channel, event.platform),
          or(
            ne(conversation.status, "closed"),
            gt(conversation.lastMessageAt, continuityStart),
          ),
        ),
      )
      // A merged-away thread only when nothing else is left (as WhatsApp).
      .orderBy(
        desc(sql`${conversation.mergedIntoId} is null`),
        desc(conversation.lastMessageAt),
      )
      .limit(1);
    if (open) return open.id;

    const [created] = await tx
      .insert(conversation)
      .values({
        workspaceId: channel.workspaceId,
        agentId: channel.agentId,
        contactId,
        visitorId: threadKey,
        channel: event.platform,
        status: "active",
        handlingMode: "ai",
      })
      .returning({ id: conversation.id });
    if (!created) throw new Error("Meta conversation could not be created");
    // Webhook event (#495), committed with the new conversation.
    await enqueueConversationCreated(tx, {
      workspaceId: channel.workspaceId,
      conversationId: created.id,
      agentId: channel.agentId,
      channel: event.platform,
    });
    return created.id;
  });
}

export interface StoredMetaEvent {
  conversationId: string;
  recorded: RecordedVisitorMessage;
  event: InboundMetaEvent;
}

/** Stores one DM for `channel`'s workspace; null for a redelivery. */
export async function storeMetaEvent(
  channel: MetaChannelRow,
  event: InboundMetaEvent,
): Promise<StoredMetaEvent | null> {
  const providerMessageId = metaProviderKey(channel.id, event.eventKey);
  const [dupe] = await db
    .select({ id: message.id })
    .from(message)
    .where(eq(message.providerMessageId, providerMessageId))
    .limit(1);
  const applyKeyword = (messageId: string) =>
    applyStoredChannelKeyword({
      workspaceId: channel.workspaceId,
      channel: event.platform,
      channelId: channel.id,
      messageId,
    });
  if (dupe) {
    // Delivered again when the consent write failed after the message was
    // stored: applied now, a no-op otherwise.
    await applyKeyword(dupe.id);
    return null;
  }

  const contactId = await findOrCreateContact(
    channel.workspaceId,
    channel.id,
    event,
  );
  const conversationId = await findOrCreateConversation(
    channel,
    contactId,
    event,
  );
  try {
    const recorded = await recordVisitorMessage({
      workspaceId: channel.workspaceId,
      conversationId,
      content: event.content,
      providerMessageId,
      metadata: {
        channel: event.platform,
        type: event.type,
        // Meta's send time: the 24-hour window counts from it.
        ...(event.sentAt ? { providerSentAt: event.sentAt.toISOString() } : {}),
        meta: {
          ...event.details,
          channelId: channel.id,
          accountId: event.accountId,
          senderId: event.senderId,
        },
      },
    });
    // A STOP or START keyword sets the customer's consent on this Page.
    await applyKeyword(recorded.messageId);
    // Makes the customer's open missions on this Page judge the reply.
    await recordMissionReply({
      workspaceId: channel.workspaceId,
      channel: event.platform,
      targetId: channel.id,
      contactId,
    });
    return { conversationId, recorded, event };
  } catch (error) {
    // A concurrent redelivery of the same DM won the unique index.
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

/**
 * Post-ack work for a stored DM: runs the AI on readable content while
 * Meta's 24-hour window is open (the chat pipeline applies the handoff
 * state), then pushes every pending reply of the conversation.
 */
export async function runMetaTurn(
  channel: MetaChannelRow,
  stored: StoredMetaEvent,
  /** Collects work that outlives the turn (usage writes). */
  waitUntil?: (task: Promise<unknown>) => void,
): Promise<void> {
  const { event } = stored;
  try {
    // A redelivery that arrives after the window closed is not answered.
    if (!isServiceWindowOpen(event.sentAt ?? new Date())) return;
    const [foundAgent] = await db
      .select()
      .from(agent)
      .where(
        and(
          eq(agent.id, channel.agentId),
          eq(agent.workspaceId, channel.workspaceId),
          inArray(agent.status, REACHABLE_AGENT_STATUSES),
        ),
      )
      .limit(1);
    // Paused: the chat turn tells the customer the team will reply.
    if (!foundAgent || (foundAgent.status === "paused" && !event.aiText)) {
      await handOffUnanswered({
        workspaceId: channel.workspaceId,
        conversationId: stored.conversationId,
        channel: event.platform,
        recorded: stored.recorded,
        reason: AGENT_NOT_LIVE_REASON,
      });
      return;
    }
    if (!event.aiText) {
      await handOffMediaOnly({
        workspaceId: channel.workspaceId,
        conversationId: stored.conversationId,
        channel: event.platform,
        recorded: stored.recorded,
        agentLanguage: foundAgent.branding?.language,
      });
      return;
    }

    const res = await executeGroundedChatTurn({
      foundAgent,
      workspaceId: channel.workspaceId,
      visitorId: "",
      channel: event.platform,
      conversationId: stored.conversationId,
      recordedVisitorMessage: stored.recorded,
      messages: [{ role: "user", content: event.aiText }],
      waitUntil,
    });
    // The reply is stored (`pending`) when the stream completes.
    await res.text();
  } finally {
    await deliverPendingMetaReplies({
      workspaceId: channel.workspaceId,
      conversationId: stored.conversationId,
    }).catch((error: unknown) => {
      logger.error(
        { ...safeErrorInfo(error), channelId: channel.id },
        "Meta replies could not be delivered",
      );
    });
  }
}

/**
 * Simulator: a customer DM to a sandbox Page, through the webhook's parser,
 * store and turn; answers with the stored reply once the turn has run.
 */
export async function simulateMetaMessage(input: {
  workspaceId: string;
  channelId: string;
  platform: MetaPlatform;
  senderId?: string;
  text: string;
}) {
  const [channel] = await db
    .select()
    .from(metaChannel)
    .where(
      and(
        eq(metaChannel.id, input.channelId),
        eq(metaChannel.workspaceId, input.workspaceId),
        eq(metaChannel.sandbox, true),
        ne(metaChannel.status, "disabled"),
      ),
    )
    .limit(1);
  const accountId =
    input.platform === "messenger"
      ? channel?.pageId
      : channel?.instagramAccountId;
  if (!channel || !accountId) throw notFound();

  const [event] = parseMetaWebhook({
    object: input.platform === "messenger" ? "page" : "instagram",
    entry: [
      {
        id: accountId,
        time: Date.now(),
        messaging: [
          {
            sender: { id: input.senderId ?? `8${randomDigits(15)}` },
            recipient: { id: accountId },
            timestamp: Date.now(),
            message: { mid: `m_sim_${generateId()}`, text: input.text },
          },
        ],
      },
    ],
  });
  if (!event) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "meta.invalid_message",
      message: "Invalid simulated message",
    });
  }
  const stored = await storeMetaEvent(channel, event);
  if (!stored) throw new Error("Simulated message id collided");
  await runMetaTurn(channel, stored);

  const [reply] = await db
    .select({
      id: message.id,
      content: message.content,
      deliveryStatus: message.deliveryStatus,
    })
    .from(message)
    .where(
      and(
        eq(message.conversationId, stored.conversationId),
        eq(message.senderType, "agent"),
        sql`${message.createdAt} > (select m.created_at from message m where m.id = ${stored.recorded.messageId})`,
      ),
    )
    .orderBy(desc(message.createdAt))
    .limit(1);
  return {
    conversationId: stored.conversationId,
    messageId: stored.recorded.messageId,
    senderId: event.senderId,
    reply: reply ?? null,
  };
}
