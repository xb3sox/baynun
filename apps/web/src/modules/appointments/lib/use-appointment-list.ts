"use client";

import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";

import { dayRangeToIso } from "~/modules/common/records/format";
import { parseAsDay } from "~/modules/leads/lib/use-lead-list";

import { APPOINTMENT_STATUSES } from "./state";

import type { AppointmentFilters } from "./api";
import type { AppointmentStatus } from "./state";

const ADDRESS = {
  status: parseAsStringLiteral(APPOINTMENT_STATUSES),
  agent: parseAsString,
  from: parseAsDay,
  to: parseAsDay,
};

interface AppointmentAddress {
  readonly status: AppointmentStatus | null;
  readonly agent: string | null;
  readonly from: string | null;
  readonly to: string | null;
}

const EMPTY_ADDRESS: AppointmentAddress = {
  status: null,
  agent: null,
  from: null,
  to: null,
};

/** The filters of the list, in the address: Back and a link bring them along. */
export function useAppointmentList() {
  const [address, setAddress] = useQueryStates(ADDRESS);
  const params: AppointmentFilters = {
    status: address.status ?? undefined,
    agentId: address.agent ?? undefined,
    ...dayRangeToIso(address.from ?? "", address.to ?? ""),
  };
  return {
    address,
    params,
    isUnfiltered: Object.values(address).every((value) => value === null),
    change: (patch: Partial<AppointmentAddress>) => void setAddress(patch),
    clear: () => void setAddress(EMPTY_ADDRESS),
  };
}
