import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

import {
  and,
  arrayContains,
  asc,
  eq,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
} from "@workspace/db";
import {
  conversation,
  outboxEvent,
  webhookEndpoint,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { BRAND, HttpStatusCode } from "@workspace/shared/constants";
import { generateId, HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import { isPrivateOrReservedIp, safeHttpRequest } from "../core/safe-http";
import { isZapierEnabled } from "../public-api/zapier-flag";
import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
} from "../tools/secrets-vault";

import type { SafeHttpDeps } from "../core/safe-http";
import type {
  SelectOutboxEvent,
  SelectWebhookEndpoint,
} from "@workspace/db/schema";

/** Business events integrators (Zapier, Make, n8n) subscribe to. */
export const SUBSCRIBABLE_WEBHOOK_EVENT_TYPES = [
  "message.created",
  "conversation.created",
  "conversation.handed_off",
  "conversation.resolved",
  "lead.created",
] as const;
export type SubscribableWebhookEventType =
  (typeof SUBSCRIBABLE_WEBHOOK_EVENT_TYPES)[number];

/** Event types an endpoint can subscribe to. */
export const WEBHOOK_EVENT_TYPES = [
  ...SUBSCRIBABLE_WEBHOOK_EVENT_TYPES,
  "webhook.test",
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

/** Endpoints per workspace, whether added in settings or over the API. */
export const MAX_WEBHOOK_ENDPOINTS_PER_WORKSPACE = 10;

/** After this many failed attempts an event is dead-lettered. */
export const MAX_WEBHOOK_ATTEMPTS = 8;
export const WEBHOOK_RETRY_BASE_DELAY_MS = 30_000;
export const WEBHOOK_RETRY_MAX_DELAY_MS = 6 * 60 * 60 * 1000;
const DELIVERY_TIMEOUT_MS = 10_000;
/** Per-row slack on top of the HTTP timeout (decrypt, DNS, DB writes). */
const DELIVERY_LEASE_MARGIN_MS = 5_000;
const DELIVERY_MAX_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_BATCH_SIZE = 10;
const MAX_ERROR_LENGTH = 300;

export const WEBHOOK_SIGNATURE_HEADER = "X-Baynun-Signature";
export const WEBHOOK_EVENT_ID_HEADER = "X-Baynun-Event-Id";
export const WEBHOOK_EVENT_TYPE_HEADER = "X-Baynun-Event-Type";

type Executor = Pick<typeof db, "select" | "insert">;
type UpdateExecutor = Pick<typeof db, "update">;

/**
 * A claimed batch is not claimed again for this long (crash safety). It
 * covers the worst case of delivering every row of the batch one after
 * another, so a slow batch is never picked up twice while it still runs.
 */
function claimLeaseMs(batchSize: number): number {
  return batchSize * (DELIVERY_TIMEOUT_MS + DELIVERY_LEASE_MARGIN_MS);
}

export interface WebhookDeliveryDeps {
  /** Injected transport (tests); defaults to the SSRF-safe client. */
  http?: SafeHttpDeps;
  now?: () => Date;
}

export interface WebhookDispatchResult {
  claimed: number;
  delivered: number;
  retry: number;
  dead: number;
}

/** Delay before the next attempt after `attempts` failed ones (1-based). */
export function webhookRetryDelayMs(attempts: number): number {
  const exponent = Math.max(attempts - 1, 0);
  return Math.min(
    WEBHOOK_RETRY_BASE_DELAY_MS * 2 ** exponent,
    WEBHOOK_RETRY_MAX_DELAY_MS,
  );
}

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString("base64url")}`;
}

function secretName(endpointId: string): string {
  return `webhook:${endpointId}`;
}

export function encryptWebhookSecret(
  workspaceId: string,
  endpointId: string,
  secret: string,
): string {
  return encryptWorkspaceSecret(workspaceId, secretName(endpointId), secret);
}

function decryptWebhookSecret(endpoint: SelectWebhookEndpoint): string {
  return decryptWorkspaceSecret(
    endpoint.workspaceId,
    secretName(endpoint.id),
    endpoint.encryptedSecret,
  );
}

/**
 * `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. Receivers recompute
 * it with their endpoint secret and reject stale timestamps.
 */
export function signWebhookBody(
  secret: string,
  body: string,
  timestampSeconds: number,
): string {
  const digest = createHmac("sha256", secret)
    .update(`${timestampSeconds}.${body}`)
    .digest("hex");
  return `t=${timestampSeconds},v1=${digest}`;
}

/**
 * How far a signature's timestamp may be from the receiver's clock. An older
 * (or future) one is a replay. Every attempt, retries included, is signed
 * afresh at send time, so a legitimate delivery is never stale.
 */
export const WEBHOOK_SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

export function verifyWebhookSignature(
  secret: string,
  body: string,
  header: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  const parts = new Map(
    header.split(",").map((part) => {
      const [key, ...rest] = part.split("=");
      return [key?.trim() ?? "", rest.join("=")] as const;
    }),
  );
  const timestamp = Number(parts.get("t"));
  const given = parts.get("v1");
  if (!Number.isInteger(timestamp) || !given) return false;
  if (Math.abs(nowSeconds - timestamp) > WEBHOOK_SIGNATURE_TOLERANCE_SECONDS) {
    return false;
  }
  const expected = signWebhookBody(secret, body, timestamp).split("v1=")[1];
  if (!expected || expected.length !== given.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

/**
 * Static checks for a webhook URL when it is saved: HTTPS, no credentials,
 * no local hostnames or private IP literals. DNS is checked (and pinned) on
 * every delivery by the SSRF-safe client, so a hostname that later resolves
 * to a private address is still refused.
 */
export function assertWebhookUrlAllowed(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw invalidUrl("Invalid webhook URL");
  }
  if (url.protocol !== "https:")
    throw invalidUrl("Webhook URLs must use HTTPS");
  if (url.username || url.password) {
    throw invalidUrl("Webhook URLs cannot contain credentials");
  }
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    (isIP(host) !== 0 && isPrivateOrReservedIp(host))
  ) {
    throw invalidUrl("Webhook URLs must point to a public host");
  }
  return url;
}

function invalidUrl(message: string): HttpException {
  return new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: "webhooks.invalid_url",
    message,
  });
}

/**
 * Transactional outbox: writes one pending delivery per enabled endpoint
 * subscribed to `type`. Pass the caller's transaction so the event commits
 * (or rolls back) with the change it describes. The event id and body are
 * fixed here and never change across retries.
 */
export async function enqueueWebhookEvent(
  executor: Executor,
  input: {
    workspaceId: string;
    type: WebhookEventType;
    data: Record<string, unknown>;
    /** Only this endpoint (test deliveries), whatever it subscribes to. */
    endpointId?: string;
    now?: Date;
  },
): Promise<{ eventId: string; enqueued: number }> {
  const eventId = `evt_${generateId()}`;
  const endpoints = await executor
    .select({ id: webhookEndpoint.id })
    .from(webhookEndpoint)
    .where(
      and(
        eq(webhookEndpoint.workspaceId, input.workspaceId),
        input.endpointId
          ? eq(webhookEndpoint.id, input.endpointId)
          : and(
              eq(webhookEndpoint.enabled, true),
              arrayContains(webhookEndpoint.events, [input.type]),
              // Hooks the Zapier app added get nothing while it is off.
              isZapierEnabled() ? undefined : ne(webhookEndpoint.origin, "api"),
            ),
      ),
    );
  if (endpoints.length === 0) return { eventId, enqueued: 0 };

  const createdAt = input.now ?? new Date();
  const body = JSON.stringify(
    {
      id: eventId,
      type: input.type,
      createdAt: createdAt.toISOString(),
      workspaceId: input.workspaceId,
      data: input.data,
    },
    // Text cut inside an emoji leaves half of it, which strict JSON readers
    // (Postgres `jsonb`, some receivers) refuse.
    (_key, value: unknown) =>
      typeof value === "string"
        ? value.replace(/\p{Surrogate}/gu, "\uFFFD")
        : value,
  );
  await executor.insert(outboxEvent).values(
    endpoints.map((endpoint) => ({
      workspaceId: input.workspaceId,
      endpointId: endpoint.id,
      eventId,
      type: input.type,
      body,
      nextAttemptAt: createdAt,
    })),
  );
  return { eventId, enqueued: endpoints.length };
}

/**
 * Channels whose new conversations are not announced: playground chats are
 * staff tests, and API conversations come from the integrator itself (a
 * "new conversation → send message" automation would otherwise loop).
 */
const SILENT_CONVERSATION_CHANNELS: ReadonlySet<string> = new Set([
  "playground",
  "api",
]);

/**
 * Playground chats are staff tests: none of their events (new conversation,
 * lead, handoff, resolve) reach subscribers, so a test cannot create a real
 * CRM lead or page the support team.
 */
export function isWebhookSilentChannel(channel: string): boolean {
  return channel === "playground";
}

/**
 * Queues `message.created` for a public API answer. The turn is over, so its
 * conversation may have been erased meanwhile (#1027): it is share-locked
 * first (an erase running now is waited for), and nothing is queued when it
 * is gone.
 */
export async function enqueueApiReply(input: {
  workspaceId: string;
  agentId: string;
  conversationId: string | null;
  messageId: string | null;
  text: string;
}): Promise<{ enqueued: number }> {
  const { workspaceId, ...reply } = input;
  return db.transaction(async (tx) => {
    if (reply.conversationId) {
      const [found] = await tx
        .select({ id: conversation.id })
        .from(conversation)
        .where(
          and(
            eq(conversation.id, reply.conversationId),
            eq(conversation.workspaceId, workspaceId),
          ),
        )
        .for("key share");
      if (!found) return { enqueued: 0 };
    }
    const { enqueued } = await enqueueWebhookEvent(tx, {
      workspaceId,
      type: "message.created",
      data: {
        agentId: reply.agentId,
        conversationId: reply.conversationId,
        messageId: reply.messageId,
        channel: "api",
        text: reply.text,
      },
    });
    return { enqueued };
  });
}

/** Queues `conversation.created` in the caller's transaction. */
export async function enqueueConversationCreated(
  executor: Executor,
  input: {
    workspaceId: string;
    conversationId: string;
    agentId: string;
    channel: string;
  },
): Promise<{ enqueued: number }> {
  if (SILENT_CONVERSATION_CHANNELS.has(input.channel)) return { enqueued: 0 };
  const { enqueued } = await enqueueWebhookEvent(executor, {
    workspaceId: input.workspaceId,
    type: "conversation.created",
    data: {
      conversationId: input.conversationId,
      agentId: input.agentId,
      channel: input.channel,
    },
  });
  return { enqueued };
}

/**
 * Re-queues the parked deliveries of an endpoint that was just enabled
 * again, so they go out on the next pass instead of after the long wait a
 * disabled endpoint gets. Rows leased by a running worker are left alone.
 */
export async function resumeWebhookDeliveries(
  executor: UpdateExecutor,
  endpointId: string,
  now: Date = new Date(),
): Promise<void> {
  await executor
    .update(outboxEvent)
    .set({ nextAttemptAt: now, lockedUntil: null })
    .where(
      and(
        eq(outboxEvent.endpointId, endpointId),
        eq(outboxEvent.status, "pending"),
        or(isNull(outboxEvent.lockedUntil), lt(outboxEvent.lockedUntil, now)),
      ),
    );
}

/** Claims due deliveries with SKIP LOCKED and a lease, so workers can share. */
async function claimDueEvents(
  now: Date,
  limit: number,
  workspaceId?: string,
): Promise<{ rows: SelectOutboxEvent[]; lockedUntil: Date }> {
  const lockedUntil = new Date(now.getTime() + claimLeaseMs(limit));
  const rows = await db.transaction(async (tx) => {
    const due = await tx
      .select({ id: outboxEvent.id })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.status, "pending"),
          lte(outboxEvent.nextAttemptAt, now),
          or(isNull(outboxEvent.lockedUntil), lt(outboxEvent.lockedUntil, now)),
          workspaceId ? eq(outboxEvent.workspaceId, workspaceId) : undefined,
        ),
      )
      .orderBy(asc(outboxEvent.nextAttemptAt))
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length === 0) return [];
    return tx
      .update(outboxEvent)
      .set({ lockedUntil })
      .where(
        inArray(
          outboxEvent.id,
          due.map((row) => row.id),
        ),
      )
      .returning();
  });
  return { rows, lockedUntil };
}

type AttemptOutcome =
  | { kind: "delivered"; statusCode: number }
  | { kind: "failed"; statusCode: number | null; error: string };

async function attemptDelivery(
  row: SelectOutboxEvent,
  endpoint: SelectWebhookEndpoint,
  deps: WebhookDeliveryDeps,
): Promise<AttemptOutcome> {
  try {
    // Signed at send time (not the pass's start): a pass sends rows one
    // after another, and receivers refuse stale signatures.
    const signature = signWebhookBody(
      decryptWebhookSecret(endpoint),
      row.body,
      Math.floor((deps.now?.() ?? new Date()).getTime() / 1000),
    );
    const response = await safeHttpRequest(
      {
        url: endpoint.url,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": `${BRAND.name}-Webhooks/1.0`,
          [WEBHOOK_EVENT_ID_HEADER]: row.eventId,
          [WEBHOOK_EVENT_TYPE_HEADER]: row.type,
          [WEBHOOK_SIGNATURE_HEADER]: signature,
        },
        body: row.body,
        timeoutMs: DELIVERY_TIMEOUT_MS,
        maxBytes: DELIVERY_MAX_RESPONSE_BYTES,
        maxRedirects: 0,
        requireHttps: true,
      },
      deps.http,
    );
    if (response.status >= 200 && response.status < 300) {
      return { kind: "delivered", statusCode: response.status };
    }
    return {
      kind: "failed",
      statusCode: response.status,
      error: `HTTP ${response.status}`,
    };
  } catch (error) {
    // Codes and messages only: never the payload or the secret.
    const message =
      error instanceof HttpException
        ? (error.code ?? error.message)
        : error instanceof Error
          ? error.name
          : "Error";
    return {
      kind: "failed",
      statusCode: null,
      error: message.slice(0, MAX_ERROR_LENGTH),
    };
  }
}

const HTTP_GONE = 410;

/** Deletes a REST hook whose URL answered 410 Gone, audited as the system. */
async function removeGoneHook(endpoint: SelectWebhookEndpoint): Promise<void> {
  await db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(webhookEndpoint)
      .where(
        and(
          eq(webhookEndpoint.id, endpoint.id),
          eq(webhookEndpoint.origin, "api"),
        ),
      )
      .returning({ id: webhookEndpoint.id });
    if (!deleted) return;
    await recordAuditEvent(
      {
        workspaceId: endpoint.workspaceId,
        actorType: "system",
        actorId: null,
        action: "webhook_endpoint.deleted",
        resourceType: "webhook_endpoint",
        resourceId: endpoint.id,
        diff: { url: endpoint.url, reason: "gone" },
      },
      tx,
    );
  });
}

/**
 * One worker pass: delivers due events, schedules retries with exponential
 * backoff and dead-letters events that used every attempt. Deliveries to a
 * disabled endpoint are parked (no attempt is spent); enabling it again
 * re-queues them at once (`resumeWebhookDeliveries`).
 */
export async function dispatchDueWebhookEvents(
  options: { workspaceId?: string; limit?: number } = {},
  deps: WebhookDeliveryDeps = {},
): Promise<WebhookDispatchResult> {
  const now = deps.now?.() ?? new Date();
  const { rows: claimed, lockedUntil } = await claimDueEvents(
    now,
    options.limit ?? DEFAULT_BATCH_SIZE,
    options.workspaceId,
  );
  // Final writes only land while this pass still holds the row's lease, so a
  // worker whose lease was taken over cannot overwrite the newer state.
  const heldByThisPass = (id: string) =>
    and(eq(outboxEvent.id, id), eq(outboxEvent.lockedUntil, lockedUntil));
  const result: WebhookDispatchResult = {
    claimed: claimed.length,
    delivered: 0,
    retry: 0,
    dead: 0,
  };
  if (claimed.length === 0) return result;

  const endpoints = await db
    .select()
    .from(webhookEndpoint)
    .where(
      inArray(webhookEndpoint.id, [
        ...new Set(claimed.map((row) => row.endpointId)),
      ]),
    );
  const endpointById = new Map(endpoints.map((e) => [e.id, e]));
  // REST hook subscriptions removed in this pass (their URL answered 410).
  const removedEndpointIds = new Set<string>();

  for (const row of claimed) {
    // Its rows went with the endpoint (cascade): nothing left to send.
    if (removedEndpointIds.has(row.endpointId)) continue;
    const endpoint = endpointById.get(row.endpointId);
    // Hooks the Zapier app added are parked too while it is off, including
    // events queued before the flag turned off (issue #771).
    const isHeld =
      !endpoint?.enabled || (endpoint.origin === "api" && !isZapierEnabled());
    if (isHeld) {
      await db
        .update(outboxEvent)
        .set({
          lockedUntil: null,
          nextAttemptAt: new Date(now.getTime() + WEBHOOK_RETRY_MAX_DELAY_MS),
        })
        .where(heldByThisPass(row.id));
      continue;
    }

    const outcome = await attemptDelivery(row, endpoint, deps);
    const attempts = row.attempts + 1;
    if (outcome.kind === "delivered") {
      result.delivered += 1;
      await db
        .update(outboxEvent)
        .set({
          status: "delivered",
          attempts,
          lockedUntil: null,
          lastAttemptAt: now,
          lastStatusCode: outcome.statusCode,
          lastError: null,
          deliveredAt: now,
        })
        .where(heldByThisPass(row.id));
      continue;
    }

    // 410 Gone from a REST hook (Zapier: the Zap is deleted or off): the
    // subscription is dead, so it is removed instead of retried. This also
    // frees its endpoint slot when the unsubscribe call never arrived.
    // Endpoints added in settings keep the normal retries.
    if (outcome.statusCode === HTTP_GONE && endpoint.origin === "api") {
      result.dead += 1;
      removedEndpointIds.add(endpoint.id);
      await removeGoneHook(endpoint);
      continue;
    }

    const isDead = attempts >= MAX_WEBHOOK_ATTEMPTS;
    if (isDead) result.dead += 1;
    else result.retry += 1;
    await db
      .update(outboxEvent)
      .set({
        status: isDead ? "dead" : "pending",
        attempts,
        lockedUntil: null,
        lastAttemptAt: now,
        lastStatusCode: outcome.statusCode,
        lastError: outcome.error,
        ...(isDead
          ? {}
          : {
              nextAttemptAt: new Date(
                now.getTime() + webhookRetryDelayMs(attempts),
              ),
            }),
      })
      .where(heldByThisPass(row.id));
  }

  return result;
}
