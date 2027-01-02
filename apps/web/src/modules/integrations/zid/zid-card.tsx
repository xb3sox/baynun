"use client";

import { useMemo } from "react";

import { api } from "~/lib/api/client";
import { unwrap } from "~/modules/common/records/errors";

import { StoreConnection } from "../store-connection";

import type { StoreApi } from "../store-connection";

const zidRoute = () => api.organizations[":id"].integrations.zid;

/**
 * Settings → Integrations → Zid (issue #100): connect the store, read its
 * products into an agent's knowledge (refreshed on the source's schedule),
 * and disconnect, which also removes the synced products. Order status
 * questions in chat are answered from the store once connected. Owner
 * only, like the API.
 */
export function ZidCard({ organizationId }: { organizationId: string }) {
  const store = useMemo((): StoreApi => {
    const param = { id: organizationId };
    return {
      load: () => unwrap(zidRoute().$get({ param })),
      install: () => unwrap(zidRoute().install.$post({ param })),
      sync: (agentId) =>
        unwrap(zidRoute().sync.$post({ param, json: { agentId } })),
      disconnect: () => unwrap(zidRoute().$delete({ param })),
    };
  }, [organizationId]);
  return (
    <StoreConnection organizationId={organizationId} store="zid" api={store} />
  );
}
