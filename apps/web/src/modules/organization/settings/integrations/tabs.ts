/**
 * The sections of Settings → Integrations: `?tab=stores`. Stores stand last:
 * where the server has no store app set up, there is nothing to do there.
 */
export const INTEGRATION_TABS = ["keys", "webhooks", "stores"] as const;

export type IntegrationTab = (typeof INTEGRATION_TABS)[number];

/** Stores are for the owner alone, like the API. */
export const integrationTabs = (isOwner: boolean): readonly IntegrationTab[] =>
  isOwner
    ? INTEGRATION_TABS
    : INTEGRATION_TABS.filter((tab) => tab !== "stores");

/** The tab an address names, or the first one this person may see. */
export function integrationTabOf(
  value: string | null,
  isOwner: boolean,
): IntegrationTab {
  const tabs = integrationTabs(isOwner);
  return tabs.find((tab) => tab === value) ?? "keys";
}

const STORES = ["salla", "zid"] as const;
const OUTCOMES = new Set(["connected", "cancelled", "failed"]);

/**
 * The tab in the address. The way back from a store's own page
 * (`?salla=connected`, or `cancelled` and `failed`) names none, and belongs to
 * the stores.
 */
export function namedTab(search: URLSearchParams): string | null {
  return (
    search.get("tab") ??
    (STORES.some((store) => OUTCOMES.has(search.get(store) ?? ""))
      ? "stores"
      : null)
  );
}
