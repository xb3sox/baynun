import { describe, expect, it } from "vitest";

import { holdOrder } from "./held-order";

const rows = (...ids: string[]) => ids.map((id) => ({ id, text: `${id}-old` }));
const fresh = (...ids: string[]) =>
  ids.map((id) => ({ id, text: `${id}-new` }));
const ids = (list: { id: string }[]) => list.map((row) => row.id).join("");

/** #1058: rows do not move under the pointer or a focused row. */
describe("holdOrder", () => {
  it("keeps every row in place and shows its latest content", () => {
    const held = holdOrder(rows("a", "b", "c"), fresh("c", "a", "b"));
    expect(ids(held.rows)).toBe("abc");
    expect(held.rows.every((row) => row.text.endsWith("-new"))).toBe(true);
    expect(held.isStale).toBe(true);
  });

  it("holds a new row back instead of pushing the others down", () => {
    const held = holdOrder(rows("a", "b"), fresh("new", "a", "b"));
    expect(ids(held.rows)).toBe("ab");
    expect(held.isStale).toBe(true);
  });

  it("keeps the place of a row that left the list", () => {
    const held = holdOrder(rows("a", "b", "c"), fresh("a", "c"));
    expect(ids(held.rows)).toBe("abc");
    expect(held.isStale).toBe(true);
  });

  it("adds the next page after the held rows", () => {
    const held = holdOrder(rows("a", "b"), fresh("a", "b", "c", "d"));
    expect(ids(held.rows)).toBe("abcd");
    expect(held.isStale).toBe(false);
  });

  it("is not stale when nothing changed place", () => {
    expect(holdOrder(rows("a", "b"), fresh("a", "b")).isStale).toBe(false);
  });
});
