import {
  canQueueStoreProductResync,
  listStoreSources,
  queueStoreCatalogSync,
  requestStoreProductResync,
} from "../store-sync";
import { isZidConnected } from "./connection";
import { ZID_PRODUCT_EVENTS, ZID_SOURCE_INTEGRATION } from "./service";

import type { AuditTx } from "../../audit/service";
import type { QueuedStoreSync, StoreSyncPlatform } from "../store-sync";

/**
 * The Zid store catalog as an agent's knowledge source (issue #100); the
 * shared flow is in ../store-sync. The worker reads it (see
 * `readZidCatalogSource`).
 */

const ZID_PLATFORM: StoreSyncPlatform = {
  integration: ZID_SOURCE_INTEGRATION,
  placeholderName: "Zid store",
  notConnected: {
    code: "zid.not_connected",
    message: "Zid is not connected for this workspace",
  },
  isConnected: isZidConnected,
};

export function queueZidCatalogSync(input: {
  workspaceId: string;
  agentId: string;
  userId: string;
  auditMeta: { ipAddress: string | null; userAgent: string | null };
}): Promise<QueuedStoreSync> {
  return queueStoreCatalogSync(ZID_PLATFORM, input);
}

const PRODUCT_EVENTS = new Set<string>(ZID_PRODUCT_EVENTS);

export function isZidProductEventName(event: string): boolean {
  return PRODUCT_EVENTS.has(event);
}

export function canQueueZidProductResync(workspaceId: string) {
  return canQueueStoreProductResync(workspaceId, ZID_SOURCE_INTEGRATION);
}

export function requestZidProductResync(tx: AuditTx, workspaceId: string) {
  return requestStoreProductResync(tx, workspaceId, ZID_SOURCE_INTEGRATION);
}

export function listZidSources(workspaceId: string) {
  return listStoreSources(workspaceId, ZID_SOURCE_INTEGRATION);
}
