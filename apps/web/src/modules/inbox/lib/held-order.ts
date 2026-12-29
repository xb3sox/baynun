"use client";

import { useState } from "react";

interface Row {
  id: string;
}

export interface HeldOrder<T extends Row> {
  rows: T[];
  /** The server's order differs from what is shown. */
  isStale: boolean;
  /** Shown rows the server no longer lists: their content is out of date. */
  gone: ReadonlySet<string>;
}

/**
 * The rows of all loaded pages. A row that changed place between two loads
 * (a customer taken over) is in both: it keeps its first place, with the
 * content of the later, fresher page.
 */
export function joinPages<T extends Row>(pages: readonly T[][]): T[] {
  const rows = new Map<string, T>();
  for (const row of pages.flat()) rows.set(row.id, row);
  return [...rows.values()];
}

/**
 * Whether the shown rows keep a waiting customer from the reader: missing, or
 * below someone who does not wait. A row above that waited `before` the hold
 * (just taken over) does not count: it moved nobody down.
 */
export function hidesWaiting<T extends Row>(
  { rows: shown, before }: { rows: readonly T[]; before: readonly T[] },
  next: readonly T[],
  isWaiting: (row: T) => boolean,
): boolean {
  const waited = new Set(before.filter(isWaiting).map((row) => row.id));
  const firstOther = shown.findIndex(
    (row) => !isWaiting(row) && !waited.has(row.id),
  );
  return next.filter(isWaiting).some((row) => {
    const place = shown.findIndex(({ id }) => id === row.id);
    return place === -1 || (firstOther !== -1 && place > firstOther);
  });
}

/**
 * Keeps every shown row in its place while the list is in use (#1058): rows
 * get their latest content, a next page is added at the end, and anything
 * else that would move them (a new row, a new order, a row that left) waits.
 * What follows the last held row is the next page, also when another held row
 * has moved to that page's end.
 */
export function holdOrder<T extends Row>(
  held: readonly T[],
  next: readonly T[],
): HeldOrder<T> {
  const latest = new Map(next.map((row) => [row.id, row]));
  const known = new Set(held.map((row) => row.id));
  const lastHeld = held.findLast((row) => latest.has(row.id));
  const lastPlace = next.findIndex((row) => row.id === lastHeld?.id);
  const rows = [
    ...held.map((row) => latest.get(row.id) ?? row),
    ...next.slice(lastPlace + 1).filter((row) => !known.has(row.id)),
  ];
  return {
    rows,
    gone: new Set([...known].filter((id) => !latest.has(id))),
    isStale:
      rows.length !== next.length ||
      rows.some((row, index) => row.id !== next[index]?.id),
  };
}

const NONE: ReadonlySet<string> = new Set();

const isSame = <T>(a: readonly T[], b: readonly T[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

/** `holdOrder` over time. Another `listKey` (view, search, filter) starts over. */
export function useHeldOrder<T extends Row>(
  next: T[],
  { listKey, isHolding }: { listKey: string; isHolding: boolean },
): HeldOrder<T> & {
  /** The rows as they were when the hold began. */
  before: T[];
  release: () => void;
} {
  const [shown, setShown] = useState({ listKey, rows: next, before: next });
  const isHeld = isHolding && shown.listKey === listKey;
  const order = isHeld
    ? holdOrder(shown.rows, next)
    : { rows: next, isStale: false, gone: NONE };
  const before = isHeld ? shown.before : next;
  if (
    shown.listKey !== listKey ||
    !isSame(shown.rows, order.rows) ||
    !isSame(shown.before, before)
  ) {
    setShown({ listKey, rows: order.rows, before });
  }
  return {
    ...order,
    before,
    release: () => setShown({ listKey, rows: next, before: next }),
  };
}
