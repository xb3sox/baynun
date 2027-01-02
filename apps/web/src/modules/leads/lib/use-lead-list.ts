"use client";

import {
  createParser,
  parseAsString,
  parseAsStringLiteral,
  useQueryStates,
} from "nuqs";
import { useEffect, useState } from "react";

import { dayRangeToIso } from "~/modules/common/records/format";
import { useDebouncedValue } from "~/modules/common/records/use-debounced-value";
import { compactPhone } from "~/modules/contacts/lib/state";

import { LEAD_STATUSES } from "./state";

import type { LeadFilters } from "./api";
import type { LeadStatus } from "./state";

const TYPING_MS = 300;

/** A day as the date picker writes it. Anything else is no day at all. */
export const parseAsDay = createParser({
  parse: (value) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) && Date.parse(`${value}T00:00`)
      ? value
      : null,
  serialize: (value: string) => value,
});

const ADDRESS = {
  status: parseAsStringLiteral(LEAD_STATUSES),
  agent: parseAsString,
  from: parseAsDay,
  to: parseAsDay,
};

interface LeadAddress {
  readonly status: LeadStatus | null;
  readonly agent: string | null;
  readonly from: string | null;
  readonly to: string | null;
}

const EMPTY_ADDRESS: LeadAddress = {
  status: null,
  agent: null,
  from: null,
  to: null,
};

const isSameAddress = (a: LeadAddress, b: LeadAddress) =>
  a.status === b.status &&
  a.agent === b.agent &&
  a.from === b.from &&
  a.to === b.to;

interface LeadListMemory {
  readonly address: LeadAddress;
  readonly openLead: string | undefined;
  readonly search: string;
}

/**
 * The search words of each workspace's list when the person left it: names,
 * phones and emails of customers, so they never go in the address. Written
 * only from effects, so the server never holds anyone's. Gone on reload.
 */
const lists = new Map<string, LeadListMemory>();

/**
 * The rules of the Leads list. Filters are in the address, so Back and a
 * shared link bring them along; the search words come back only with the list
 * they were typed in, not with a link to one lead from another page.
 */
export function useLeadList(
  organizationId: string,
  openLead: string | undefined,
) {
  const [address, setAddress] = useQueryStates(ADDRESS);
  const [search, setSearch] = useState(() => {
    const left = lists.get(organizationId);
    return left &&
      isSameAddress(left.address, address) &&
      (!openLead || openLead === left.openLead)
      ? left.search
      : "";
  });
  useEffect(() => {
    lists.set(organizationId, { address, openLead, search });
  }, [organizationId, address, openLead, search]);

  const typed = compactPhone(search.trim());
  const settled = useDebouncedValue(typed, TYPING_MS);
  // Words wait for the person to stop typing; an emptied search applies now.
  const words = typed && settled;
  const params: LeadFilters = {
    status: address.status ?? undefined,
    agentId: address.agent ?? undefined,
    search: words,
    ...dayRangeToIso(address.from ?? "", address.to ?? ""),
  };

  return {
    address,
    search,
    /** What the list asks for now. */
    params,
    isSettling: words !== typed,
    /** Words, and no filter: only the search can be too narrow. */
    isSearchOnly: Boolean(typed) && isSameAddress(address, EMPTY_ADDRESS),
    isUnfiltered: !typed && isSameAddress(address, EMPTY_ADDRESS),
    change: (patch: Partial<LeadAddress>) => void setAddress(patch),
    setSearch,
    clear: () => {
      setSearch("");
      void setAddress(EMPTY_ADDRESS);
    },
  };
}
