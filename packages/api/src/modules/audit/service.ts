import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { and, asc, desc, eq, gt, gte, lt, sql } from "@workspace/db";
import { auditEvent, organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode, NodeEnv } from "@workspace/shared/constants";
import { logger, safeErrorSummary } from "@workspace/shared/logger";
import { generateId, HttpException } from "@workspace/shared/utils";
import { getUploadUrl } from "@workspace/storage/server";

import { env } from "../../env";
import {
  extractClientIp,
  extractClientIpFromContext,
} from "../abuse/rate-limiter";
import { auditExportPath } from "./retention";

import type { SelectAuditEvent } from "@workspace/db/schema";
import type { Context } from "hono";

export const GENESIS_AUDIT_HASH = "0".repeat(64);
const VERIFY_BATCH_SIZE = 1000;
const WORKSPACE_ERASING_CODE = "audit.workspace_erasing";

export type AuditTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface AuditHashPayload {
  id: string;
  workspaceId: string;
  sequenceNumber: number;
  prevHash: string;
  actorType: "user" | "system" | "webhook";
  actorId?: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  diff?: Record<string, unknown> | null;
  createdAt: Date;
}

export interface RecordAuditEventInput {
  workspaceId: string;
  actorType?: "user" | "system" | "webhook";
  actorId?: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  diff?: Record<string, unknown> | null;
  /**
   * Baynun's staff did it (#1076): the workspace sees "Baynun support", also
   * after the person leaves. `onBehalfOf` is the user whose account support
   * was signed in to. Stored in the diff, and only from here.
   */
  support?: { onBehalfOf?: string };
}

const withSupportMark = ({ diff, support }: RecordAuditEventInput) => {
  if (!diff && !support) return null;
  const { isSupport: _mark, onBehalfOf: _user, ...details } = diff ?? {};
  return support ? { ...details, isSupport: true, ...support } : details;
};

export interface AuditChainFailure {
  eventId: string;
  sequenceNumber: number;
  reason: "sequence_gap" | "prev_hash_mismatch" | "entry_hash_mismatch";
  expectedSequenceNumber?: number;
  expectedPrevHash?: string;
  actualPrevHash?: string;
}

export interface AuditChainVerificationResult {
  workspaceId: string;
  valid: boolean;
  totalEvents: number;
  headSequenceNumber: number;
  headHash: string;
  firstFailure: AuditChainFailure | null;
  verifiedAt: string;
}

export interface ListAuditEventsInput {
  workspaceId: string;
  limit?: number;
  action?: string;
  resourceType?: string;
  /** A user: what the system did on their behalf is not theirs. */
  actorId?: string;
  /** Inclusive. */
  from?: Date;
  /** Exclusive. */
  to?: Date;
  order?: "asc" | "desc";
  cursorSequence?: number;
}

export interface ListAuditEventsResult {
  events: SelectAuditEvent[];
  nextCursorSequence: number | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalizeRecord(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const entry = record[key];
    if (entry !== undefined) {
      // defineProperty, not assignment: a "__proto__" key stays data.
      Object.defineProperty(sorted, key, {
        value: canonicalizeJsonValue(entry),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return sorted;
}

export function canonicalizeJsonValue(value: unknown): unknown {
  if (value === null) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  if (isPlainRecord(value)) {
    return canonicalizeRecord(value);
  }
  return null;
}

// Labels for the audit chain key (#48) and the `baynun-audit-v1:` canonical
// prefix (#28) are frozen ids: changing them after launch breaks every chain.
const AUDIT_KEY_SALT = "baynun-audit-chain";
const AUDIT_KEY_INFO = "baynun-audit-hmac-sha256-v1";
let auditKey: Buffer | null = null;

/**
 * Server-side HMAC key for the chain, derived from the same master secret as
 * the secrets vault (no fallback in production). Without it, someone with only
 * database access cannot forge a valid entry hash.
 */
function getAuditChainKey(): Buffer {
  if (auditKey) return auditKey;
  const masterKey =
    env.NODE_ENV === NodeEnv.PRODUCTION
      ? env.SECRETS_ENCRYPTION_KEY
      : (env.SECRETS_ENCRYPTION_KEY ?? env.BETTER_AUTH_SECRET);
  if (!masterKey || masterKey.length < 16) {
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
      code: "audit.key_unconfigured",
      message: "Audit chain key material is not configured",
    });
  }
  auditKey = Buffer.from(
    hkdfSync("sha256", masterKey, AUDIT_KEY_SALT, AUDIT_KEY_INFO, 32),
  );
  return auditKey;
}

function auditMac(message: string): string {
  return createHmac("sha256", getAuditChainKey()).update(message).digest("hex");
}

export function computeAuditEntryHash(entry: AuditHashPayload): string {
  const canonical = {
    id: entry.id,
    workspaceId: entry.workspaceId,
    sequenceNumber: entry.sequenceNumber,
    prevHash: entry.prevHash,
    actorType: entry.actorType,
    actorId: entry.actorId ?? null,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId,
    ipAddress: entry.ipAddress ?? null,
    userAgent: entry.userAgent ?? null,
    diff: canonicalizeJsonValue(entry.diff ?? null),
    createdAt: entry.createdAt.toISOString(),
  };

  return auditMac(`baynun-audit-v1:${JSON.stringify(canonical)}`);
}

export function extractRequestAuditMeta(input: Headers | Context): {
  ipAddress: string | null;
  userAgent: string | null;
} {
  const isHeaders = input instanceof Headers;
  const clientIp = isHeaders
    ? extractClientIp(input)
    : extractClientIpFromContext(input);
  const ipAddress = clientIp ? clientIp.slice(0, 128) : null;

  const rawUa =
    (isHeaders
      ? input.get("user-agent")
      : input.req.raw.headers.get("user-agent")
    )?.trim() ?? "";
  const userAgent = rawUa.length > 0 ? rawUa.slice(0, 256) : null;

  return { ipAddress, userAgent };
}

/**
 * The workspace's audit-chain lock (transaction-scoped, re-entrant). Every
 * audited write takes it before committing, so taking it earlier also
 * serialises a read-then-write against them (inbox auto-assignment).
 *
 * Lock order (#742): the workspace's erase gate, then its audit chain, then
 * its rows. A write may hold rows of the workspace before it audits (a
 * foreign-key insert holds the organization row FOR KEY SHARE); only
 * `eraseWorkspace` needs them all, and it takes the gate exclusively first.
 * So this takes the gate shared without waiting: while an erase holds or
 * waits for it, the write fails here (409) instead of waiting on the chain
 * the erase holds while the erase waits on its rows (40P01). The erase
 * itself, holding the gate, passes `holdsEraseGate`: Postgres can refuse
 * its own shared request against the gate it holds (PG16).
 */
export async function acquireWorkspaceAuditLock(
  executor: AuditTx,
  workspaceId: string,
  options: AuditLockOptions = {},
): Promise<void> {
  if (!options.holdsEraseGate) await shareEraseGate(executor, workspaceId);
  const lockKey = `audit_chain:${workspaceId}`;
  await executor.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
  );
}

export interface AuditLockOptions {
  /** Only `eraseWorkspace`, after `acquireWorkspaceEraseGate`. */
  holdsEraseGate?: boolean;
}

/**
 * For `eraseWorkspace` only, as its first lock: one erase of the workspace
 * at a time (a second waits here, holding nothing, then finds the workspace
 * gone), so at most one erase ever waits on the gate. Then the gate: waits
 * out every transaction that took the workspace's audit chain, and makes
 * each later one fail until the erase ends (see the lock order above).
 */
export async function acquireWorkspaceEraseGate(
  executor: AuditTx,
  workspaceId: string,
): Promise<void> {
  await executor.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`workspace_erase_turn:${workspaceId}`}, 0))`,
  );
  await executor.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${eraseGateKey(workspaceId)}, 0))`,
  );
}

/**
 * Takes the workspace's erase gate shared until the transaction ends, so an
 * erase that starts later waits holding none of its rows. Never waits: false
 * means an erase is running or queued. For a transaction that locks rows an
 * erase deletes and then needs the organization row (deleting a chat keeps
 * its usage, migration 0116): call it before the first row lock and leave
 * the workspace alone on false (#1237).
 */
export async function tryShareEraseGate(
  executor: AuditTx,
  workspaceId: string,
): Promise<boolean> {
  const [gate] = await executor.execute<{ isOpen: boolean }>(
    sql`SELECT pg_try_advisory_xact_lock_shared(hashtextextended(${eraseGateKey(workspaceId)}, 0)) AS "isOpen"`,
  );
  return gate?.isOpen ?? false;
}

/**
 * `tryShareEraseGate` for a write to one workspace: refuses with the 409 of
 * an audited write while the workspace is being erased (#1265).
 */
export async function shareEraseGate(
  executor: AuditTx,
  workspaceId: string,
): Promise<void> {
  if (await tryShareEraseGate(executor, workspaceId)) return;
  throw new HttpException(HttpStatusCode.CONFLICT, {
    code: WORKSPACE_ERASING_CODE,
    message: "The workspace is being erased",
  });
}

function eraseGateKey(workspaceId: string): string {
  return `workspace_erase:${workspaceId}`;
}

/**
 * For a transaction that audits several workspaces (a takeover from
 * another workspace): takes all their audit-chain locks in one order,
 * sorted by id, before its first audit event and before it locks any of
 * their organization rows (a trial claim; see the lock order below). Two
 * such transactions otherwise each take one chain, then wait on the
 * other's (40P01) (#692, #736). One workspace needs no order: its event
 * takes its lock.
 */
export async function acquireWorkspaceAuditLocks(
  executor: AuditTx,
  workspaceIds: Iterable<string>,
): Promise<void> {
  const sorted = [...new Set(workspaceIds)].sort();
  if (sorted.length < 2) return;
  for (const workspaceId of sorted) {
    await acquireWorkspaceAuditLock(executor, workspaceId);
  }
}

/**
 * Lock order (#736): a workspace's audit-chain lock first, then its
 * organization row. An audited write takes the chain, then the row FOR KEY
 * SHARE. So a transaction that locks the row (settings updates, trial
 * claims, `eraseWorkspace`) and audits must call `acquireWorkspaceAuditLock`
 * before it touches the row; the other order deadlocks with any audited
 * write on the same workspace (40P01). To change a setting, lock the row FOR
 * NO KEY UPDATE, not FOR UPDATE: it then does not wait on a transaction that
 * already holds the row FOR KEY SHARE (a foreign-key insert) and will audit.
 */
async function insertChainedAuditEvent(
  executor: AuditTx,
  input: RecordAuditEventInput,
  options: AuditLockOptions,
): Promise<SelectAuditEvent> {
  await acquireWorkspaceAuditLock(executor, input.workspaceId, options);

  // No FK on workspace_id (rows outlive the workspace), so check it here. The
  // key-share lock holds off a concurrent workspace delete until this commits,
  // so the purge that follows the delete always sees (and exports) this row.
  const [workspace] = await executor
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, input.workspaceId))
    .for("key share");
  if (!workspace) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "audit.workspace_not_found",
      message: "Cannot record an audit event for a missing workspace",
    });
  }

  const [latest] = await executor
    .select({
      sequenceNumber: auditEvent.sequenceNumber,
      entryHash: auditEvent.entryHash,
    })
    .from(auditEvent)
    .where(eq(auditEvent.workspaceId, input.workspaceId))
    .orderBy(desc(auditEvent.sequenceNumber))
    .limit(1);

  const sequenceNumber = (latest?.sequenceNumber ?? 0) + 1;
  const prevHash = latest?.entryHash ?? GENESIS_AUDIT_HASH;
  const id = generateId();
  const createdAt = new Date();
  const actorType = input.actorType ?? "user";
  const actorId = input.actorId ?? null;
  const ipAddress = input.ipAddress ?? null;
  const userAgent = input.userAgent ?? null;
  const diff = withSupportMark(input);
  const normalizedDiff = diff && canonicalizeRecord(diff);

  const entryHash = computeAuditEntryHash({
    id,
    workspaceId: input.workspaceId,
    sequenceNumber,
    prevHash,
    actorType,
    actorId,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    ipAddress,
    userAgent,
    diff: normalizedDiff,
    createdAt,
  });

  const [inserted] = await executor
    .insert(auditEvent)
    .values({
      id,
      workspaceId: input.workspaceId,
      sequenceNumber,
      prevHash,
      entryHash,
      actorType,
      actorId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      ipAddress,
      userAgent,
      diff: normalizedDiff,
      createdAt,
    })
    .returning();

  if (!inserted) {
    throw new Error("Failed to insert audit event");
  }

  return inserted;
}

export async function recordAuditEvent(
  input: RecordAuditEventInput,
  tx?: AuditTx,
  options: AuditLockOptions = {},
): Promise<SelectAuditEvent> {
  if (tx) {
    return insertChainedAuditEvent(tx, input, options);
  }
  return db.transaction((innerTx) =>
    insertChainedAuditEvent(innerTx, input, options),
  );
}

/**
 * For an audit event recorded after its effect committed (an email already
 * sent): while the workspace is being erased (#742) it logs and records
 * nothing instead of throwing, so the caller does not answer with an error
 * that asks for a retry of what already happened. Returns null then.
 */
export async function recordCommittedAuditEvent(
  input: RecordAuditEventInput,
): Promise<SelectAuditEvent | null> {
  try {
    return await recordAuditEvent(input);
  } catch (error) {
    if (!isWorkspaceErasing(error)) throw error;
    logger.warn(
      {
        ...safeErrorSummary(error),
        action: input.action,
        workspaceId: input.workspaceId,
      },
      "Audit event skipped: the workspace is being erased",
    );
    return null;
  }
}

/** The 409 an audited write gets while its workspace is being erased. */
export function isWorkspaceErasing(error: unknown): boolean {
  return (
    error instanceof HttpException && error.code === WORKSPACE_ERASING_CODE
  );
}

type AuditChainRow = Pick<
  SelectAuditEvent,
  | "id"
  | "workspaceId"
  | "sequenceNumber"
  | "prevHash"
  | "entryHash"
  | "actorType"
  | "actorId"
  | "action"
  | "resourceType"
  | "resourceId"
  | "ipAddress"
  | "userAgent"
  | "diff"
  | "createdAt"
>;

function macEquals(actual: string, expected: string): boolean {
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Checks one row against the chain position it should hold. Pure, so the
 * live chain and an exported file are verified by the same rules. The
 * expected MAC is never returned: handing it out would let a caller with
 * database access repair a tampered row.
 */
function checkAuditChainRow(
  row: AuditChainRow,
  expectedSeq: number,
  expectedPrevHash: string,
): AuditChainFailure | null {
  if (row.sequenceNumber !== expectedSeq) {
    return {
      eventId: row.id,
      sequenceNumber: row.sequenceNumber,
      reason: "sequence_gap",
      expectedSequenceNumber: expectedSeq,
    };
  }
  if (row.prevHash !== expectedPrevHash) {
    return {
      eventId: row.id,
      sequenceNumber: row.sequenceNumber,
      reason: "prev_hash_mismatch",
      expectedPrevHash,
      actualPrevHash: row.prevHash,
    };
  }
  if (!macEquals(row.entryHash, computeAuditEntryHash(row))) {
    return {
      eventId: row.id,
      sequenceNumber: row.sequenceNumber,
      reason: "entry_hash_mismatch",
    };
  }
  return null;
}

export async function verifyWorkspaceAuditChain(
  workspaceId: string,
): Promise<AuditChainVerificationResult> {
  const [countRow] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(auditEvent)
    .where(eq(auditEvent.workspaceId, workspaceId));

  const totalEvents = countRow?.count ?? 0;
  let cursorSeq = -1;
  let expectedSeq = 1;
  let expectedPrevHash = GENESIS_AUDIT_HASH;
  let firstFailure: AuditChainFailure | null = null;
  let headSequenceNumber = 0;
  let headHash = GENESIS_AUDIT_HASH;

  while (true) {
    const batch = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, workspaceId),
          gt(auditEvent.sequenceNumber, cursorSeq),
        ),
      )
      .orderBy(asc(auditEvent.sequenceNumber), asc(auditEvent.id))
      .limit(VERIFY_BATCH_SIZE);

    if (batch.length === 0) {
      break;
    }

    for (const row of batch) {
      cursorSeq = row.sequenceNumber;
      headSequenceNumber = row.sequenceNumber;
      headHash = row.entryHash;

      firstFailure = checkAuditChainRow(row, expectedSeq, expectedPrevHash);
      if (firstFailure) break;

      expectedSeq += 1;
      expectedPrevHash = row.entryHash;
    }

    if (firstFailure || batch.length < VERIFY_BATCH_SIZE) {
      break;
    }
  }

  return {
    workspaceId,
    valid: firstFailure === null,
    totalEvents,
    headSequenceNumber,
    headHash,
    firstFailure,
    verifiedAt: new Date().toISOString(),
  };
}

const AUDIT_EXPORT_FORMAT = "baynun-audit-export-v1";

interface AuditExportManifest {
  format: string;
  workspaceId: string;
  exportedAt: string;
  eventCount: number;
  headSequenceNumber: number;
  headHash: string;
}

/** An export file as written by the purge (JSON: dates become ISO strings). */
export interface AuditExport extends AuditExportManifest {
  /** MAC over the manifest: pins the count and head, so a cut tail shows. */
  manifestMac: string;
  events: (Omit<AuditChainRow, "createdAt"> & { createdAt: Date | string })[];
}

function computeManifestMac(manifest: AuditExportManifest): string {
  return auditMac(
    `${AUDIT_EXPORT_FORMAT}:${JSON.stringify({
      format: manifest.format,
      workspaceId: manifest.workspaceId,
      exportedAt: manifest.exportedAt,
      eventCount: manifest.eventCount,
      headSequenceNumber: manifest.headSequenceNumber,
      headHash: manifest.headHash,
    })}`,
  );
}

function buildAuditExport(
  workspaceId: string,
  events: AuditChainRow[],
): AuditExport {
  const head = events[events.length - 1];
  const manifest: AuditExportManifest = {
    format: AUDIT_EXPORT_FORMAT,
    workspaceId,
    exportedAt: new Date().toISOString(),
    eventCount: events.length,
    headSequenceNumber: head?.sequenceNumber ?? 0,
    headHash: head?.entryHash ?? GENESIS_AUDIT_HASH,
  };
  return { ...manifest, manifestMac: computeManifestMac(manifest), events };
}

export interface AuditExportVerification {
  valid: boolean;
  reason:
    | "malformed"
    | "manifest_mismatch"
    | AuditChainFailure["reason"]
    | null;
  firstFailure: AuditChainFailure | null;
}

/** True when `canonicalizeJsonValue` would keep every part of `value`. */
function isExactJson(value: unknown): boolean {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isExactJson);
  return isPlainRecord(value) && Object.values(value).every(isExactJson);
}

/** Canonical ISO timestamp only: anything else would MAC as the same date. */
const isoTimestamp = z.string().refine((value) => {
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
});

/**
 * The exact shape the purge writes. Strict: a missing, extra or retyped field
 * is "malformed", because the MAC maps some of them (missing nullable fields,
 * a date in another form) to the same canonical value.
 */
const auditExportSchema = z.strictObject({
  format: z.literal(AUDIT_EXPORT_FORMAT),
  workspaceId: z.string(),
  exportedAt: isoTimestamp,
  eventCount: z.number().int().nonnegative(),
  headSequenceNumber: z.number().int().nonnegative(),
  headHash: z.string(),
  manifestMac: z.string(),
  events: z.array(
    z.strictObject({
      id: z.string(),
      workspaceId: z.string(),
      sequenceNumber: z.number().int(),
      prevHash: z.string(),
      entryHash: z.string(),
      actorType: z.enum(["user", "system", "webhook"]),
      actorId: z.string().nullable(),
      action: z.string(),
      resourceType: z.string(),
      resourceId: z.string(),
      ipAddress: z.string().nullable(),
      userAgent: z.string().nullable(),
      // z.custom passes the object through untouched (z.record would rebuild
      // it and drop a "__proto__" key the MAC covers). Only values the
      // canonical form keeps as-is are accepted: e.g. a JSON 1e999 parses to
      // Infinity, which would MAC as null.
      diff: z.custom<Record<string, unknown> | null>(
        (value) =>
          value === null || (isPlainRecord(value) && isExactJson(value)),
      ),
      createdAt: isoTimestamp,
    }),
  ),
});

/**
 * Verifies an export written by `purgeWorkspaceAuditEvents` (the parsed JSON
 * file) with the same key, after its rows are gone from the database. A
 * corrupted file is reported as "malformed", never thrown.
 */
export function verifyAuditExport(input: unknown): AuditExportVerification {
  // Anything that throws (e.g. a stack overflow on absurd nesting, in the
  // schema or in canonicalization) is a malformed file, not a crash.
  try {
    const parsed = auditExportSchema.safeParse(input);
    if (!parsed.success) {
      return { valid: false, reason: "malformed", firstFailure: null };
    }
    return verifyParsedAuditExport(parsed.data);
  } catch {
    return { valid: false, reason: "malformed", firstFailure: null };
  }
}

function verifyParsedAuditExport(
  file: z.infer<typeof auditExportSchema>,
): AuditExportVerification {
  const head = file.events[file.events.length - 1];
  if (
    !macEquals(file.manifestMac, computeManifestMac(file)) ||
    file.events.length !== file.eventCount ||
    (head?.sequenceNumber ?? 0) !== file.headSequenceNumber ||
    (head?.entryHash ?? GENESIS_AUDIT_HASH) !== file.headHash
  ) {
    return { valid: false, reason: "manifest_mismatch", firstFailure: null };
  }

  let expectedPrevHash = GENESIS_AUDIT_HASH;
  for (const [index, event] of file.events.entries()) {
    const failure: AuditChainFailure | null =
      event.workspaceId === file.workspaceId
        ? checkAuditChainRow(
            { ...event, createdAt: new Date(event.createdAt) },
            index + 1,
            expectedPrevHash,
          )
        : {
            eventId: event.id,
            sequenceNumber: event.sequenceNumber,
            reason: "entry_hash_mismatch",
          };
    if (failure) {
      return { valid: false, reason: failure.reason, firstFailure: failure };
    }
    expectedPrevHash = event.entryHash;
  }
  return { valid: true, reason: null, firstFailure: null };
}

export type AuditExportUploader = (path: string, body: string) => Promise<void>;

async function uploadAuditExportToStorage(
  path: string,
  body: string,
): Promise<void> {
  const bytes = Buffer.from(body, "utf8");
  const contentType = "application/json";
  const { url } = await getUploadUrl({
    path,
    contentType,
    contentLength: bytes.byteLength,
  });
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      "content-type": contentType,
      "content-length": String(bytes.byteLength),
    },
    body: new Uint8Array(bytes),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "audit.export_failed",
      message: `Failed to store the audit export (${res.status})`,
    });
  }
}

export interface PurgeWorkspaceAuditResult {
  eventCount: number;
  exportPath: string | null;
}

/**
 * The retention path, and the only way audit rows are deleted. For a
 * workspace that no longer exists: write every row plus a MAC'd manifest to
 * object storage, then delete the rows. The delete runs only after the upload
 * succeeded, under the transaction-local `baynun.audit_purge` flag that the
 * append-only trigger accepts for DELETE (never for UPDATE). Deleting a
 * workspace or a user leaves its audit rows in place; this purge is a
 * separate, explicit step.
 */
export async function purgeWorkspaceAuditEvents(
  workspaceId: string,
  upload: AuditExportUploader = uploadAuditExportToStorage,
): Promise<PurgeWorkspaceAuditResult> {
  return db.transaction(async (tx) => {
    await acquireWorkspaceAuditLock(tx, workspaceId);

    const [liveWorkspace] = await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, workspaceId))
      .limit(1);
    if (liveWorkspace) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "audit.purge_workspace_exists",
        message: "Audit rows are purged only after the workspace is deleted",
      });
    }

    const events = await tx
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.workspaceId, workspaceId))
      .orderBy(asc(auditEvent.sequenceNumber), asc(auditEvent.id));
    if (events.length === 0) {
      return { eventCount: 0, exportPath: null };
    }

    const file = buildAuditExport(workspaceId, events);
    const exportPath = auditExportPath(workspaceId, file.exportedAt);
    await upload(exportPath, JSON.stringify(file));

    await tx.execute(sql`SELECT set_config('baynun.audit_purge', 'on', true)`);
    const deleted = await tx
      .delete(auditEvent)
      .where(eq(auditEvent.workspaceId, workspaceId))
      .returning({ id: auditEvent.id });
    if (deleted.length !== events.length) {
      throw new Error(
        "Audit purge deleted a different row count than exported",
      );
    }

    return { eventCount: events.length, exportPath };
  });
}

export async function listWorkspaceAuditEvents(
  input: ListAuditEventsInput,
): Promise<ListAuditEventsResult> {
  const limit = input.limit ?? 50;
  const order = input.order ?? "desc";
  const conditions = [eq(auditEvent.workspaceId, input.workspaceId)];

  if (input.action) {
    conditions.push(eq(auditEvent.action, input.action));
  }
  if (input.resourceType) {
    conditions.push(eq(auditEvent.resourceType, input.resourceType));
  }
  if (input.actorId) {
    conditions.push(
      eq(auditEvent.actorType, "user"),
      eq(auditEvent.actorId, input.actorId),
    );
  }
  if (input.from) conditions.push(gte(auditEvent.createdAt, input.from));
  if (input.to) conditions.push(lt(auditEvent.createdAt, input.to));
  if (input.cursorSequence !== undefined) {
    conditions.push(
      order === "asc"
        ? gt(auditEvent.sequenceNumber, input.cursorSequence)
        : lt(auditEvent.sequenceNumber, input.cursorSequence),
    );
  }

  const orderByClause =
    order === "asc"
      ? [asc(auditEvent.sequenceNumber), asc(auditEvent.id)]
      : [desc(auditEvent.sequenceNumber), desc(auditEvent.id)];

  const rows = await db
    .select()
    .from(auditEvent)
    .where(and(...conditions))
    .orderBy(...orderByClause)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const events = hasMore ? rows.slice(0, limit) : rows;
  const lastEvent = events[events.length - 1];

  return {
    events,
    nextCursorSequence: hasMore && lastEvent ? lastEvent.sequenceNumber : null,
  };
}
