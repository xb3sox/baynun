import {
  canQueueStoreProductResync,
  listStoreSources,
  queueStoreCatalogSync,
  requestStoreProductResync,
} from "../store-sync";
import { isSallaConnected } from "./connection";
import { SALLA_SOURCE_INTEGRATION } from "./service";

import type { AuditTx } from "../../audit/service";
import type { QueuedStoreSync, StoreSyncPlatform } from "../store-sync";

/**
 * The Salla store catalog as an agent's knowledge source (issue #99); the
 * shared flow is in ../store-sync. The worker reads it (see
 * `readSallaCatalogSource`).
 */

const SALLA_PLATFORM: StoreSyncPlatform = {
  integration: SALLA_SOURCE_INTEGRATION,
  placeholderName: "Salla store",
  notConnected: {
    code: "salla.not_connected",
    message: "Salla is not connected for this workspace",
  },
  isConnected: isSallaConnected,
};

/**
 * Queues a sync of the workspace's store into the agent's knowledge,
 * creating the agent's Salla source the first time.
 */
export function queueSallaCatalogSync(input: {
  workspaceId: string;
  agentId: string;
  userId: string;
  auditMeta: { ipAddress: string | null; userAgent: string | null };
}): Promise<QueuedStoreSync> {
  return queueStoreCatalogSync(SALLA_PLATFORM, input);
}

/** Product changes that can hide, remove or change what the agent offers. */
const PRODUCT_EVENTS = new Set([
  "product.updated",
  "product.status.updated",
  "product.deleted",
]);

export function isSallaProductEventName(event: string): boolean {
  return PRODUCT_EVENTS.has(event);
}

/** See canQueueStoreProductResync. */
export function canQueueSallaProductResync(
  workspaceId: string,
): Promise<boolean> {
  return canQueueStoreProductResync(workspaceId, SALLA_SOURCE_INTEGRATION);
}

/** See requestStoreProductResync. */
export function requestSallaProductResync(
  tx: AuditTx,
  workspaceId: string,
): Promise<number> {
  return requestStoreProductResync(tx, workspaceId, SALLA_SOURCE_INTEGRATION);
}

/** The workspace's synced stores, one per agent, for the dashboard card. */
export function listSallaSources(workspaceId: string) {
  return listStoreSources(workspaceId, SALLA_SOURCE_INTEGRATION);
}
