import type { ContactFilter } from "./state";

/**
 * What the Contacts list looked like when the person left it. Search words and
 * field values are customers' names, phones and emails, so they stay here and
 * never go in the address. Gone on reload.
 */
export interface ListMemory {
  /** The rules that also show in the address. */
  readonly address: ListAddress;
  readonly search: string;
  readonly fields: NonNullable<ContactFilter["fields"]>;
  /** Changes to an open segment that were not saved. */
  readonly edited: { segmentId: string; filter: ContactFilter } | undefined;
  /** The contact that was opened, and where the page stood. */
  readonly opened: { contactId: string; scrollY: number } | undefined;
}

export interface ListAddress {
  readonly segment: string | null;
  readonly channel: ContactFilter["channel"] | null;
  readonly label: string[] | null;
  readonly whatsapp: "out" | "in" | null;
}

export const EMPTY_ADDRESS: ListAddress = {
  segment: null,
  channel: null,
  label: null,
  whatsapp: null,
};

const EMPTY_MEMORY: ListMemory = {
  address: EMPTY_ADDRESS,
  search: "",
  fields: [],
  edited: undefined,
  opened: undefined,
};

// Written only from effects and events, so the server never holds anyone's list.
const lists = new Map<string, ListMemory>();

export const readList = (organizationId: string): ListMemory =>
  lists.get(organizationId) ?? EMPTY_MEMORY;

export const keepList = (organizationId: string, patch: Partial<ListMemory>) =>
  lists.set(organizationId, { ...readList(organizationId), ...patch });

export const isBareAddress = (address: ListAddress) =>
  !address.segment &&
  !address.channel &&
  !address.label?.length &&
  !address.whatsapp;

export const isSameAddress = (a: ListAddress, b: ListAddress) =>
  a.segment === b.segment &&
  a.channel === b.channel &&
  a.whatsapp === b.whatsapp &&
  (a.label ?? []).join() === (b.label ?? []).join();
