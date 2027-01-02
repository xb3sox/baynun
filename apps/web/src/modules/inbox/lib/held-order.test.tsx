// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  hidesWaiting,
  holdOrder,
  joinPages,
  useHeldOrder,
  useOpenRow,
} from "./held-order";
import { useRecentActivity } from "./use-recent-activity";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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
    expect([...held.gone]).toEqual(["b"]);
  });

  it("adds the next page after the held rows", () => {
    const held = holdOrder(rows("a", "b"), fresh("a", "b", "c", "d"));
    expect(ids(held.rows)).toBe("abcd");
    expect(held.isStale).toBe(false);
  });

  it("adds the next page when a held row moved to its end", () => {
    const held = holdOrder(rows("a", "b"), fresh("b", "c", "d", "a"));
    expect(ids(held.rows)).toBe("abcd");
    expect(held.isStale).toBe(true);
  });

  it("is not stale when nothing changed place", () => {
    expect(holdOrder(rows("a", "b"), fresh("a", "b")).isStale).toBe(false);
  });
});

type Held = ReturnType<typeof useHeldOrder<{ id: string }>>;

function HeldProbe({
  list,
  onRender,
  ...options
}: {
  list: { id: string }[];
  listKey: string;
  isHolding: boolean;
  onRender: (held: Held) => void;
}) {
  const held = useHeldOrder(list, options);
  useEffect(() => onRender(held));
  return null;
}

/** Renders the hook and returns what it shows after each change. */
const renderHeld = () => {
  const root = createRoot(document.createElement("div"));
  const onRender = vi.fn<(held: Held) => void>();
  const shown = () => {
    const held = onRender.mock.lastCall?.[0];
    return { rows: ids(held?.rows ?? []), isStale: held?.isStale };
  };
  return {
    show: (order: string, isHolding: boolean, listKey = "open") => {
      const list = rows(...order.split(""));
      act(() =>
        root.render(
          <HeldProbe
            list={list}
            listKey={listKey}
            isHolding={isHolding}
            onRender={onRender}
          />,
        ),
      );
      return shown();
    },
    before: () => ids(onRender.mock.lastCall?.[0].before ?? []),
    release: () => {
      act(() => onRender.mock.lastCall?.[0].release());
      return shown();
    },
  };
};

describe("useHeldOrder", () => {
  it("keeps the shown order only while it holds", () => {
    const { show } = renderHeld();
    expect(show("ab", false)).toEqual({ rows: "ab", isStale: false });
    expect(show("nba", true)).toEqual({ rows: "ab", isStale: true });
    expect(show("nba", false)).toEqual({ rows: "nba", isStale: false });
  });

  it("remembers the rows from before the hold", () => {
    const { show, before } = renderHeld();
    show("ab", false);
    show("ba", true);
    show("bac", true);
    expect(before()).toBe("ab");
    show("bac", false);
    expect(before()).toBe("bac");
  });

  it("starts over in another view, and when it is released", () => {
    const { show, release } = renderHeld();
    show("ab", true);
    expect(show("cd", true, "closed").rows).toBe("cd");
    expect(show("dc", true, "closed").rows).toBe("cd");
    expect(release()).toEqual({ rows: "dc", isStale: false });
  });
});

type Open = ReturnType<typeof useOpenRow<{ id: string }>>;

function OpenProbe({
  list,
  onRender,
  ...options
}: {
  list: { id: string }[];
  openId: string | undefined;
  open: { id: string } | undefined;
  listKey: string;
  isWholeList: boolean;
  onRender: (shown: Open) => void;
}) {
  const shown = useOpenRow(list, options);
  useEffect(() => onRender(shown));
  return null;
}

/** Renders the hook and returns the rows it shows, the kept one in brackets. */
const renderOpen = ({ isWholeList = true } = {}) => {
  const root = createRoot(document.createElement("div"));
  const onRender = vi.fn<(shown: Open) => void>();
  return (
    order: string,
    open: string | undefined,
    { listKey = "open", isLoaded = true } = {},
  ) => {
    const list = rows(...order.split(""));
    act(() =>
      root.render(
        <OpenProbe
          list={list}
          openId={open}
          open={open && isLoaded ? { id: open } : undefined}
          listKey={listKey}
          isWholeList={isWholeList}
          onRender={onRender}
        />,
      ),
    );
    const shown = onRender.mock.lastCall![0];
    return shown.rows
      .map(({ id }) => (id === shown.keptId ? `[${id}]` : id))
      .join("");
  };
};

describe("useOpenRow", () => {
  it("keeps the row's last place after it left, until another one opens", () => {
    const show = renderOpen();
    expect(show("abc", "b")).toBe("abc");
    expect(show("bac", "b")).toBe("bac");
    expect(show("acb", "b")).toBe("acb");
    expect(show("nac", "b")).toBe("na[b]c");
    expect(show("nac", "c")).toBe("nac");
    expect(show("nac", undefined)).toBe("nac");
  });

  it("knows the place of one that left before it had loaded", () => {
    const show = renderOpen();
    show("abc", "b", { isLoaded: false });
    expect(show("ac", "b", { isLoaded: false })).toBe("ac");
    expect(show("ac", "b")).toBe("a[b]c");
  });

  it("stays at the end when the list got shorter", () => {
    const show = renderOpen();
    show("abcd", "d");
    expect(show("a", "d")).toBe("a[d]");
  });

  it("puts one opened from a link first, and only in the whole list", () => {
    expect(renderOpen()("abc", "x")).toBe("[x]abc");
    const show = renderOpen({ isWholeList: false });
    expect(show("abc", "x")).toBe("abc");
    // Seen in this view, then gone from it: it stays here as well.
    expect(show("xabc", "x")).toBe("xabc");
    expect(show("abc", "x")).toBe("[x]abc");
  });

  it("starts over in another view, and leaves an empty list empty", () => {
    const show = renderOpen({ isWholeList: false });
    show("abc", "b");
    expect(show("ac", "b", { listKey: "mine" })).toBe("ac");
    show("b", "b", { listKey: "waiting" });
    expect(show("", "b", { listKey: "waiting" })).toBe("");
  });
});

/** Capital letters wait. */
const queue = (text: string) =>
  text.split("").map((letter) => ({
    id: letter.toLowerCase(),
    waiting: letter === letter.toUpperCase(),
  }));
const hides = (shown: string, next: string, before = shown) =>
  hidesWaiting(
    { rows: queue(shown), before: queue(before) },
    queue(next),
    (row) => row.waiting,
  );

describe("hidesWaiting", () => {
  it("says when a waiting customer is missing or too low", () => {
    expect(hides("Ax", "ABx")).toBe(true);
    expect(hides("AxB", "ABx")).toBe(true);
    expect(hides("ABx", "ABx")).toBe(false);
    expect(hides("Axb", "Abx")).toBe(false);
  });

  it("does not count a customer below one who was just taken over", () => {
    expect(hides("aBc", "Bac", "ABc")).toBe(false);
    expect(hides("aBc", "BNac", "ABc")).toBe(true);
    expect(hides("abC", "Cab", "Abc")).toBe(true);
  });
});

describe("joinPages", () => {
  it("lists a customer taken over between two pages once, as the later page has them", () => {
    const taken = { id: "b", text: "human" };
    const joined = joinPages([rows("a", "b"), [taken, ...rows("c")]]);
    expect(ids(joined)).toBe("abc");
    expect(joined[1]).toBe(taken);
    // Held rows still get the new page.
    expect(ids(holdOrder(rows("a", "b"), joined).rows)).toBe("abc");
  });
});

type Activity = ReturnType<typeof useRecentActivity>;

function ActivityProbe({
  onRender,
}: {
  onRender: (activity: Activity) => void;
}) {
  const activity = useRecentActivity(5000);
  useEffect(() => onRender(activity));
  return null;
}

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("useRecentActivity", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("ends after a quiet time, and at once when stopped", () => {
    const onRender = vi.fn<(activity: Activity) => void>();
    const latest = () => onRender.mock.lastCall?.[0];
    act(() =>
      createRoot(document.createElement("div")).render(
        <ActivityProbe onRender={onRender} />,
      ),
    );
    act(() => latest()?.touch());
    wait(4000);
    act(() => latest()?.touch());
    wait(4000);
    expect(latest()?.isActive).toBe(true);
    wait(1000);
    expect(latest()?.isActive).toBe(false);
    act(() => latest()?.touch());
    act(() => latest()?.stop());
    expect(latest()?.isActive).toBe(false);
  });
});
