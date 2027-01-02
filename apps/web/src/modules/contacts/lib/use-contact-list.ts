"use client";

import {
  parseAsArrayOf,
  parseAsString,
  parseAsStringLiteral,
  useQueryStates,
} from "nuqs";
import { useEffect, useMemo, useState } from "react";

import { useDebouncedValue } from "~/modules/common/records/use-debounced-value";

import {
  EMPTY_ADDRESS,
  isBareAddress,
  isSameAddress,
  keepList,
  readList,
} from "./list-memory";
import { cleanFilter, CONTACT_CHANNELS, isSameFilter } from "./state";

import type { ContactListParams } from "./api";
import type { ListAddress, ListMemory } from "./list-memory";
import type { ContactFilter } from "./state";
import type { ContactSegment } from "./types";

const TYPING_MS = 300;

const ADDRESS = {
  segment: parseAsString,
  channel: parseAsStringLiteral(CONTACT_CHANNELS),
  label: parseAsArrayOf(parseAsString),
  whatsapp: parseAsStringLiteral(["out", "in"]),
};

type Local = Pick<ListMemory, "search" | "fields" | "edited">;

const EMPTY_LOCAL: Local = { search: "", fields: [], edited: undefined };

/**
 * The rules of the Contacts list. A segment opens with its saved rules; the
 * first change to them is held apart until it is saved or undone. An open
 * segment or the plain rules are in the address; the rest is in the memory of
 * the visit, and together they bring the list back after a contact.
 */
export function useContactList(
  organizationId: string,
  segments: readonly ContactSegment[] | undefined,
) {
  const [inAddress, setAddress] = useQueryStates(ADDRESS);
  // Another address than the one left behind is a link to a list of its own.
  const [local, setLocal] = useState<Local>(() => {
    const { address, search, fields, edited } = readList(organizationId);
    return isBareAddress(inAddress) || isSameAddress(inAddress, address)
      ? { search, fields, edited }
      : EMPTY_LOCAL;
  });
  // The contact page links here without the rules, so they come from memory.
  const [returning, setReturning] = useState<ListAddress | undefined>(() => {
    const { address } = readList(organizationId);
    return isBareAddress(inAddress) && !isBareAddress(address)
      ? address
      : undefined;
  });
  const [isTyping, setIsTyping] = useState(false);
  useEffect(() => {
    if (!returning) return;
    void setAddress(returning).then(() => setReturning(undefined));
  }, [returning, setAddress]);

  const address = returning ?? inAddress;
  useEffect(() => {
    keepList(organizationId, { address, ...local });
  }, [organizationId, address, local]);

  const segmentId = address.segment ?? undefined;
  const segment = segments?.find(({ id }) => id === segmentId);
  const saved = segment?.filter;
  const edited =
    segmentId && local.edited?.segmentId === segmentId
      ? local.edited.filter
      : undefined;

  const filter: ContactFilter = useMemo(
    () =>
      segmentId
        ? (edited ?? saved ?? {})
        : {
            q: local.search,
            channel: address.channel ?? undefined,
            labelIds: address.label ?? undefined,
            fields: [...local.fields],
            whatsappOptedOut:
              address.whatsapp === null
                ? undefined
                : address.whatsapp === "out",
          },
    [segmentId, edited, saved, address, local],
  );
  const isEdited = Boolean(edited && saved && !isSameFilter(edited, saved));
  const params: ContactListParams = useMemo(
    () =>
      segmentId && !isEdited
        ? { segmentId, filter: {} }
        : { segmentId: undefined, filter: cleanFilter(filter) },
    [segmentId, isEdited, filter],
  );
  // Words wait for the person to stop typing; a choice applies at once.
  const settled = useDebouncedValue(params, TYPING_MS);

  /** Changes rules; `isTyping` when it comes from a text field. */
  const change = (
    patch: ContactFilter,
    options: { isTyping?: boolean } = {},
  ) => {
    const next = { ...filter, ...patch };
    setIsTyping(options.isTyping ?? false);
    if (segmentId) {
      setLocal((current) => ({
        ...current,
        edited: { segmentId, filter: next },
      }));
      return;
    }
    setLocal((current) => ({
      ...current,
      search: next.q ?? "",
      fields: next.fields ?? [],
    }));
    void setAddress({
      channel: next.channel ?? null,
      label: next.labelIds?.length ? next.labelIds : null,
      whatsapp:
        next.whatsappOptedOut === undefined
          ? null
          : next.whatsappOptedOut
            ? "out"
            : "in",
    });
  };

  /** Opens a segment with its saved rules, or every contact without one. */
  const open = (id: string | undefined) => {
    setIsTyping(false);
    setLocal(EMPTY_LOCAL);
    void setAddress({ ...EMPTY_ADDRESS, segment: id ?? null });
  };

  return {
    segmentId,
    segment,
    filter,
    isEdited,
    /** What the list asks for now. */
    params: isTyping ? settled : params,
    isSettling: isTyping && settled !== params,
    change,
    open,
    /** Drops unsaved changes to the open segment. */
    undo: () => {
      setIsTyping(false);
      setLocal((current) => ({ ...current, edited: undefined }));
    },
  };
}
