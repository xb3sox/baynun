"use client";

import { useState } from "react";

interface Row {
  id: string;
}

export interface HeldOrder<T extends Row> {
  rows: T[];
  /** The server's order differs from what is shown. */
  isStale: boolean;
}

/**
 * Keeps every shown row in its place while the list is in use (#1058): rows
 * get their latest content, a next page is added at the end, and anything
 * else that would move them (a new row, a new order, a row that left) waits.
 */
export function holdOrder<T extends Row>(
  held: readonly T[],
  next: readonly T[],
): HeldOrder<T> {
  const latest = new Map(next.map((row) => [row.id, row]));
  const known = new Set(held.map((row) => row.id));
  const lastKnown = next.findLastIndex((row) => known.has(row.id));
  const rows = [
    ...held.map((row) => latest.get(row.id) ?? row),
    ...next.slice(lastKnown + 1),
  ];
  return {
    rows,
    isStale:
      rows.length !== next.length ||
      rows.some((row, index) => row.id !== next[index]?.id),
  };
}

const isSame = <T>(a: readonly T[], b: readonly T[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

/** `holdOrder` over time. Another `listKey` (view, search, filter) starts over. */
export function useHeldOrder<T extends Row>(
  next: T[],
  { listKey, isHolding }: { listKey: string; isHolding: boolean },
): HeldOrder<T> & { release: () => void } {
  const [shown, setShown] = useState({ listKey, rows: next });
  const order =
    isHolding && shown.listKey === listKey
      ? holdOrder(shown.rows, next)
      : { rows: next, isStale: false };
  if (shown.listKey !== listKey || !isSame(shown.rows, order.rows)) {
    setShown({ listKey, rows: order.rows });
  }
  return { ...order, release: () => setShown({ listKey, rows: next }) };
}
