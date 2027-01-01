"use client";

import { useMemo } from "react";

import { api } from "~/lib/api/client";
import { unwrap } from "~/modules/common/records/errors";

import { StoreConnection } from "../store-connection";

import type { StoreApi } from "../store-connection";

const sallaRoute = () => api.organizations[":id"].integrations.salla;

/**
 * Settings → Integrations → Salla (issue #99): connect the store, read its
 * products into an agent's knowledge (refreshed on the source's schedule),
 * and disconnect, which also removes the synced products and stored orders
 * and abandoned carts. Owner only, like the API.
 */
export function SallaCard({ organizationId }: { organizationId: string }) {
  const store = useMemo((): StoreApi => {
    const param = { id: organizationId };
    return {
      load: () => unwrap(sallaRoute().$get({ param })),
      install: () => unwrap(sallaRoute().install.$post({ param })),
      sync: (agentId) =>
        unwrap(sallaRoute().sync.$post({ param, json: { agentId } })),
      disconnect: () => unwrap(sallaRoute().$delete({ param })),
    };
  }, [organizationId]);
  return (
    <StoreConnection
      organizationId={organizationId}
      store="salla"
      api={store}
    />
  );
}
