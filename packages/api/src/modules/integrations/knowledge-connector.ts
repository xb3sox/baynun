/**
 * Shared pieces of the knowledge connectors (issue #513: Notion, Google
 * Drive): one connection lock per workspace and connector, the vault rows,
 * and the sources a connector imported (`metadata.integration`).
 *
 * Connect and disconnect take the lock exclusively. An import takes it
 * shared in the transaction that adds its source (`connectorImportGuard`)
 * and checks the token is still there, so an import racing a disconnect
 * either commits before it (and is removed by it) or finds no token.
 */
import { and, eq, inArray, like, sql } from "@workspace/db";
import {
  dataSource,
  ingestionJob,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
  INTEGRATION_SECRET_PREFIX,
} from "../tools/secrets-vault";

import type { AuditTx } from "../audit/service";

/** A connector's identity, e.g. `notion` or `google_drive`. */
export interface KnowledgeConnector {
  /** The `metadata.integration` value on its sources. */
  integration: string;
  /** Its vault rows' prefix, e.g. `integration:notion:`. */
  secretPrefix: string;
  /** The vault row that proves the workspace is connected. */
  tokenSecret: string;
  /** Error code prefix, e.g. `notion`. */
  code: string;
}

export function knowledgeConnector(
  integration: string,
  tokenName: string,
): KnowledgeConnector {
  const secretPrefix = `${INTEGRATION_SECRET_PREFIX}${integration}:`;
  return {
    integration,
    secretPrefix,
    tokenSecret: `${secretPrefix}${tokenName}`,
    code: integration,
  };
}

type Reader = Pick<typeof db, "select">;

/**
 * The connectors' advisory locks use the two-key form under this class:
 * Postgres keeps two-key locks apart from the one-key locks the rest of the
 * app takes (`hashtext(...)`), so a hash collision with those cannot make
 * unrelated transactions wait on each other.
 */
const CONNECTOR_LOCK_CLASS = 513;

/** The workspace's sources imported by the connector. */
export const connectorSourceCondition = (
  connector: KnowledgeConnector,
  workspaceId: string,
) =>
  and(
    eq(dataSource.workspaceId, workspaceId),
    sql`${dataSource.metadata}->>'integration' = ${connector.integration}`,
  );

/** The connection lock: exclusive to connect or disconnect, shared to import. */
export async function lockConnector(
  tx: AuditTx,
  connector: KnowledgeConnector,
  workspaceId: string,
  mode: "exclusive" | "shared",
): Promise<void> {
  const key = `${connector.integration}-connection:${workspaceId}`;
  await tx.execute(
    mode === "exclusive"
      ? sql`select pg_advisory_xact_lock(${CONNECTOR_LOCK_CLASS}, hashtext(${key}))`
      : sql`select pg_advisory_xact_lock_shared(${CONNECTOR_LOCK_CLASS}, hashtext(${key}))`,
  );
}

export function connectorNotConnected(
  connector: KnowledgeConnector,
): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: `${connector.code}.not_connected`,
    message: "This knowledge connector is not connected for the workspace",
  });
}

/**
 * The connection an import works with: the token rows' values, read in one
 * statement (one snapshot), and the token row's ciphertext as its revision.
 * Every write encrypts with a fresh IV, so a reconnect (even after a
 * disconnect, to the same account) gives a new revision.
 */
export interface ConnectorGrant {
  values: ReadonlyMap<string, string>;
  token: string;
  revision: string;
}

/** Null when not connected, or the token cannot be decrypted. */
export async function readConnectorGrant(
  connector: KnowledgeConnector,
  workspaceId: string,
  extraNames: readonly string[] = [],
): Promise<ConnectorGrant | null> {
  const rows = await db
    .select({
      name: workspaceSecret.name,
      encryptedValue: workspaceSecret.encryptedValue,
    })
    .from(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        inArray(workspaceSecret.name, [connector.tokenSecret, ...extraNames]),
      ),
    );
  const values = new Map<string, string>();
  try {
    for (const row of rows) {
      values.set(
        row.name,
        decryptWorkspaceSecret(workspaceId, row.name, row.encryptedValue),
      );
    }
  } catch {
    return null;
  }
  const token = values.get(connector.tokenSecret);
  const revision = rows.find(
    (row) => row.name === connector.tokenSecret,
  )?.encryptedValue;
  return token && revision ? { values, token, revision } : null;
}

/**
 * Run first in the transaction that adds or removes an imported source:
 * holds the connection lock (shared) until it commits, and refuses unless
 * the workspace still holds the very grant (`revision`) the content was
 * fetched with. A disconnect takes the lock exclusively, so it either runs
 * after the commit (and removes the source) or before (and this refuses).
 * With `newItem`, also refuses (409) when another import of the same item
 * added its source meanwhile, so two imports at once add one source.
 */
export function connectorImportGuard(
  connector: KnowledgeConnector,
  workspaceId: string,
  options: {
    revision: string;
    newItem?: { agentId: string; externalId: string };
  },
): (tx: AuditTx) => Promise<void> {
  return async (tx) => {
    await lockConnector(tx, connector, workspaceId, "shared");
    const [row] = await tx
      .select({ encryptedValue: workspaceSecret.encryptedValue })
      .from(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.workspaceId, workspaceId),
          eq(workspaceSecret.name, connector.tokenSecret),
        ),
      );
    if (!row) throw connectorNotConnected(connector);
    if (row.encryptedValue !== options.revision) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: `${connector.code}.connection_changed`,
        message: "The connection changed during the import; import again",
      });
    }
    const { newItem } = options;
    if (!newItem) return;
    const key = `${connector.integration}-item:${newItem.agentId}:${newItem.externalId}`;
    await tx.execute(
      sql`select pg_advisory_xact_lock(${CONNECTOR_LOCK_CLASS}, hashtext(${key}))`,
    );
    const existing = await findConnectorSource(
      connector,
      { workspaceId, ...newItem },
      tx,
    );
    if (existing) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: `${connector.code}.already_imported`,
        message: "This item was imported meanwhile; import it again to update",
      });
    }
  };
}

/**
 * Removes one imported source (its item became empty at the provider), in
 * one transaction behind the import guard. Its job is locked before it, the
 * order an indexing run takes them in. Returns whether it was removed.
 */
export async function removeConnectorSource(
  connector: KnowledgeConnector,
  input: {
    workspaceId: string;
    sourceId: string;
    revision: string;
    userId: string;
    auditMeta: { ipAddress: string | null; userAgent: string | null };
  },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await connectorImportGuard(connector, input.workspaceId, {
      revision: input.revision,
    })(tx);
    const owned = and(
      connectorSourceCondition(connector, input.workspaceId),
      eq(dataSource.id, input.sourceId),
    );
    await tx
      .select({ id: ingestionJob.id })
      .from(ingestionJob)
      .where(
        and(
          eq(ingestionJob.workspaceId, input.workspaceId),
          eq(ingestionJob.sourceId, input.sourceId),
        ),
      )
      .orderBy(ingestionJob.id)
      .for("update");
    const removed = await tx
      .delete(dataSource)
      .where(owned)
      .returning({ id: dataSource.id });
    if (removed.length === 0) return false;
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.userId,
        action: "knowledge.source_removed",
        resourceType: "data_source",
        resourceId: input.sourceId,
        ...input.auditMeta,
        diff: { integration: connector.integration, reason: "empty" },
      },
      tx,
    );
    return true;
  });
}

export async function upsertConnectorSecret(
  tx: AuditTx,
  input: { workspaceId: string; name: string; value: string; userId: string },
): Promise<void> {
  const encryptedValue = encryptWorkspaceSecret(
    input.workspaceId,
    input.name,
    input.value,
  );
  await tx
    .insert(workspaceSecret)
    .values({
      workspaceId: input.workspaceId,
      name: input.name,
      encryptedValue,
      keyVersion: 1,
      createdBy: input.userId,
    })
    .onConflictDoUpdate({
      target: [workspaceSecret.workspaceId, workspaceSecret.name],
      set: {
        encryptedValue,
        keyVersion: sql`${workspaceSecret.keyVersion} + 1`,
      },
    });
}

/** A vault value; null when missing or it cannot be decrypted. */
export async function readConnectorSecret(
  workspaceId: string,
  name: string,
  reader: Reader = db,
): Promise<string | null> {
  const [row] = await reader
    .select({ encryptedValue: workspaceSecret.encryptedValue })
    .from(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        eq(workspaceSecret.name, name),
      ),
    );
  if (!row) return null;
  try {
    return decryptWorkspaceSecret(workspaceId, name, row.encryptedValue);
  } catch {
    return null;
  }
}

/**
 * Deletes the connector's vault rows and imported sources (chunks and jobs
 * cascade) in the caller's transaction, which holds the connection lock.
 * Jobs are locked before sources, the order an indexing run takes them in.
 */
export async function removeConnectorData(
  tx: AuditTx,
  connector: KnowledgeConnector,
  workspaceId: string,
): Promise<{ secrets: number; sources: number }> {
  const secrets = await tx
    .delete(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        like(workspaceSecret.name, `${escapeLike(connector.secretPrefix)}%`),
      ),
    )
    .returning({ name: workspaceSecret.name });
  const imported = tx
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(connectorSourceCondition(connector, workspaceId));
  await tx
    .select({ id: ingestionJob.id })
    .from(ingestionJob)
    .where(
      and(
        eq(ingestionJob.workspaceId, workspaceId),
        inArray(ingestionJob.sourceId, imported),
      ),
    )
    .orderBy(ingestionJob.id)
    .for("update");
  await tx
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(connectorSourceCondition(connector, workspaceId))
    .orderBy(dataSource.id)
    .for("update");
  const sources = await tx
    .delete(dataSource)
    .where(connectorSourceCondition(connector, workspaceId))
    .returning({ id: dataSource.id });
  return { secrets: secrets.length, sources: sources.length };
}

/** The agent's source imported from this external item, if any. */
export async function findConnectorSource(
  connector: KnowledgeConnector,
  input: { workspaceId: string; agentId: string; externalId: string },
  reader: Reader = db,
): Promise<string | undefined> {
  const [row] = await reader
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(
      and(
        connectorSourceCondition(connector, input.workspaceId),
        eq(dataSource.agentId, input.agentId),
        sql`${dataSource.metadata}->>'externalId' = ${input.externalId}`,
      ),
    )
    .limit(1);
  return row?.id;
}

/** `_` and `%` match literally (Postgres' default escape is `\\`). */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** The external items the agent already has a source for, by this connector. */
export async function importedExternalIds(
  connector: KnowledgeConnector,
  input: { workspaceId: string; agentId: string },
): Promise<ReadonlySet<string>> {
  const rows = await db
    .select({
      externalId: sql<string | null>`${dataSource.metadata}->>'externalId'`,
    })
    .from(dataSource)
    .where(
      and(
        connectorSourceCondition(connector, input.workspaceId),
        eq(dataSource.agentId, input.agentId),
      ),
    );
  return new Set(
    rows.flatMap((row) => (row.externalId ? [row.externalId] : [])),
  );
}
