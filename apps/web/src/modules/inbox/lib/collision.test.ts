import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

vi.mock("~/config/app", () => ({ appConfig: {} }));
vi.mock("~/config/paths", () => ({ pathsConfig: {} }));
vi.mock("~/lib/api/client", () => ({ api: {} }));
vi.mock("~/lib/auth/client", () => ({ authClient: {} }));

import {
  collisionFields,
  isBaselineReady,
  replyBaselineOf,
  threadMessagesQuery,
} from "./collision";

import type { InboxMessage } from "./types";

type Row = Pick<InboxMessage, "id" | "senderType" | "metadata">;

const row = (
  id: string,
  senderType: Row["senderType"] = "visitor",
  metadata: Row["metadata"] = null,
): Row => ({ id, senderType, metadata });
const draft = (id: string, state: "draft" | "sending" | "sent") =>
  row(id, "agent", { email: { state, to: "a@b.co" } });

describe("reply collision baseline (#517)", () => {
  it("is the newest message on screen and the email drafts still awaiting approval", () => {
    expect(replyBaselineOf([])).toBeNull();
    expect(
      replyBaselineOf([
        draft("d1", "draft"),
        draft("d2", "sent"),
        draft("d3", "sending"),
        row("n1", "note", { email: { state: "draft" } }),
        draft("d4", "draft"),
        row("v1"),
      ]),
    ).toEqual({ seenThroughMessageId: "v1", pendingDraftIds: ["d1", "d4"] });
  });

  it("sends nothing to check until there is a baseline", () => {
    expect(collisionFields(null)).toEqual({});
    expect(collisionFields(null, true)).toEqual({ acceptCollision: true });
    expect(
      collisionFields({ seenThroughMessageId: "m1", pendingDraftIds: [] }),
    ).toEqual({ seenThroughMessageId: "m1" });
    expect(
      collisionFields(
        { seenThroughMessageId: "m1", pendingDraftIds: ["d1"] },
        true,
      ),
    ).toEqual({
      seenThroughMessageId: "m1",
      pendingDraftIds: ["d1"],
      acceptCollision: true,
    });
  });

  it("never takes the baseline from pages cached on an earlier visit", async () => {
    // The app's default: data stays fresh for a minute.
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 60_000, retry: false } },
    });
    // The thread's own options, with message rows trimmed to what matters.
    const { queryKey, refetchOnMount } = threadMessagesQuery("org-1", "conv-1");
    const key = [...queryKey];
    const page = (ids: string[]) => ({
      messages: ids.map((id) => row(id)),
      nextCursor: null,
    });
    // Left the thread a moment ago; a teammate has replied since.
    client.setQueryData(key, {
      pages: [page(["m1"])],
      pageParams: [undefined],
    });
    let release: (() => void) | undefined;
    const served = new Promise<void>((resolve) => {
      release = resolve;
    });
    const observer = new InfiniteQueryObserver(client, {
      queryKey: key,
      refetchOnMount,
      initialPageParam: undefined as string | undefined,
      getNextPageParam: () => undefined,
      queryFn: async () => {
        await served;
        return page(["m1", "teammate-reply"]);
      },
    });
    const newest = () => {
      const result = observer.getCurrentResult();
      return isBaselineReady(result)
        ? replyBaselineOf(result.data?.pages[0]?.messages ?? [])
        : null;
    };

    const unsubscribe = observer.subscribe(() => undefined);
    // The cached pages show at once, but they are not a baseline...
    expect(observer.getCurrentResult().data?.pages[0]?.messages).toHaveLength(
      1,
    );
    expect(newest()).toBeNull();
    // ...the fetch made on opening is.
    release?.();
    await vi.waitFor(() =>
      expect(newest()?.seenThroughMessageId).toBe("teammate-reply"),
    );
    unsubscribe();
  });

  it("waits for a successful fetch when the one on opening fails", () => {
    expect(
      isBaselineReady({ isFetchedAfterMount: false, isSuccess: true }),
    ).toBe(false);
    expect(
      isBaselineReady({ isFetchedAfterMount: true, isSuccess: false }),
    ).toBe(false);
    expect(
      isBaselineReady({ isFetchedAfterMount: true, isSuccess: true }),
    ).toBe(true);
  });
});
