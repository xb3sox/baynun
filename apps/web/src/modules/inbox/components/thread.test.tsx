// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { inbox } from "../lib/api";
import { threadMessagesQuery } from "../lib/collision";
import { Thread } from "./thread";

import type { Root } from "react-dom/client";

// The API client reads the app env for its base URL; CI runs without one.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("~/lib/auth/client", () => ({ authClient: {} }));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
// Only the read acknowledgement is under test: the rest of the thread is not.
vi.mock("./composer", () => ({ Composer: () => null }));
vi.mock("./message-item", () => ({ MessageItem: () => null }));
vi.mock("./presence-indicator", () => ({ ThreadPresence: () => null }));
vi.mock("./shortcuts", () => ({
  useAnnounce: () => () => undefined,
  useInboxShortcuts: () => undefined,
}));
vi.mock("./template-composer", () => ({ TemplateComposer: () => null }));
vi.mock("./thread-header", () => ({
  ThreadBar: () => null,
  ThreadHeader: () => null,
}));
vi.mock("../lib/use-auto-translate", () => ({
  useAutoTranslate: () => undefined,
}));
vi.mock("../lib/use-presence", () => ({
  usePresenceAnnouncer: () => () => undefined,
}));
const sendRead = vi.hoisted(() =>
  vi.fn<
    (
      input: { throughMessageId: string | null },
      options?: { onError?: () => void },
    ) => void
  >(),
);
vi.mock("../lib/use-conversation-actions", () => ({
  useConversationActions: () => ({
    action: {},
    assign: {},
    markRead: { mutate: sendRead },
    send: {},
    retry: {},
    approveDraft: {},
    sendTemplate: {},
  }),
}));

describe("opening a thread (issue #1061)", () => {
  let host: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;
  let polledAt = 0;
  let messages: { id: string; senderType: string; createdAt: string }[];

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    sendRead.mockReset();
    // Nothing answers: the thread shows what is seeded below.
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined)),
    );
    // jsdom has none; the thread watches its own height with one.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    queryClient = new QueryClient();
    messages = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    queryClient.clear();
    host.remove();
    vi.unstubAllGlobals();
  });

  const show = (
    unreadCount: number,
    newestId: string | null,
    senderType: "visitor" | "human" | "system" = "visitor",
    unreadAlertId: string | null = null,
  ) =>
    act(async () => {
      if (newestId) {
        messages = [
          ...messages,
          {
            id: newestId,
            senderType,
            createdAt: "2026-01-01T00:00:00Z",
          },
        ];
      }
      queryClient.setQueryData(
        inbox.queries.conversation("org-1", "conv-1").queryKey,
        {
          conversation: {
            status: "human_handling",
            unreadCount,
            unreadAlertId,
          },
        } as never,
        { updatedAt: (polledAt += 1) },
      );
      queryClient.setQueryData(
        threadMessagesQuery("org-1", "conv-1").queryKey,
        {
          pages: [
            {
              messages,
              nextCursor: null,
            },
          ],
          pageParams: [undefined],
        } as never,
      );
      root.render(
        <QueryClientProvider client={queryClient}>
          <Thread
            organizationId="org-1"
            conversationId="conv-1"
            currentUserId="user-1"
            backHref="/inbox"
            canManage={false}
            panelOpen={false}
            onTogglePanel={() => undefined}
            onOpenSheet={() => undefined}
            panel={null}
          />
        </QueryClientProvider>,
      );
    });

  const readThrough = () =>
    sendRead.mock.calls.map(([input]) => input.throughMessageId);

  it("is acknowledged once when nothing is unread, so its alerts clear", async () => {
    await show(0, "message-1");
    expect(readThrough()).toEqual(["message-1"]);
    // An own reply is not something to acknowledge.
    await show(0, "message-2", "human");
    expect(readThrough()).toEqual(["message-1"]);
  });

  it("is acknowledged once without messages, then for the first customer message", async () => {
    await show(0, null);
    await show(0, null);
    expect(readThrough()).toEqual([null]);
    await show(1, "message-1");
    expect(readThrough()).toEqual([null, "message-1"]);
  });

  it("is acknowledged once more when the customer writes", async () => {
    await show(0, "message-1");
    await show(1, "message-2");
    await show(0, "message-3", "human");
    expect(readThrough()).toEqual(["message-1", "message-2"]);
  });

  it("is acknowledged when a teammate read the new message first", async () => {
    await show(0, "message-1");
    await show(0, "message-2");
    expect(readThrough()).toEqual(["message-1", "message-2"]);
  });

  /** The poll's answer about alerts, with the messages on screen unchanged. */
  const alerted = (unreadAlertId: string | null) =>
    show(0, null, "visitor", unreadAlertId);

  it("is acknowledged once for an assignment while it is open", async () => {
    await show(0, "message-1");
    await alerted("assigned");
    expect(readThrough()).toEqual(["message-1", "message-1"]);
    // The server may keep the alert: the same state is not sent again.
    await alerted("assigned");
    await alerted(null);
    await alerted("assigned");
    expect(readThrough()).toHaveLength(2);
    await alerted("assigned-again");
    expect(readThrough()).toHaveLength(3);
  });

  it("is acknowledged through a handoff once that is on screen", async () => {
    await show(0, "message-1");
    // The alert can arrive before the message; the server then keeps it.
    await alerted("handoff");
    await show(0, "handed-off", "system", "handoff");
    await show(0, null, "system", "handoff");
    expect(readThrough()).toEqual(["message-1", "message-1", "handed-off"]);
  });

  it("is acknowledged for an alert only when the end is on screen", async () => {
    await show(0, "message-1");
    const log = host.querySelector('[role="log"]')!;
    const scrollTo = (top: number) =>
      act(async () => {
        Object.defineProperties(log, {
          scrollHeight: { configurable: true, value: 2000 },
          clientHeight: { configurable: true, value: 500 },
        });
        log.scrollTop = top;
        log.dispatchEvent(new Event("scroll", { bubbles: true }));
      });
    await scrollTo(0);
    await show(1, "message-2", "visitor", "replied");
    expect(readThrough()).toEqual(["message-1"]);
    await scrollTo(1500);
    expect(readThrough()).toEqual(["message-1", "message-2"]);
  });

  it("is acknowledged for an alert only while the tab is visible", async () => {
    await show(0, "message-1");
    const tab = vi.spyOn(document, "visibilityState", "get");
    const switchTab = (state: DocumentVisibilityState) =>
      act(async () => {
        tab.mockReturnValue(state);
        document.dispatchEvent(new Event("visibilitychange"));
      });
    await switchTab("hidden");
    await alerted("assigned");
    expect(readThrough()).toEqual(["message-1"]);
    await switchTab("visible");
    expect(readThrough()).toEqual(["message-1", "message-1"]);
    tab.mockRestore();
  });

  it("is acknowledged again after a request that failed", async () => {
    await show(0, "message-1");
    await alerted("assigned");
    await act(async () => sendRead.mock.lastCall?.[1]?.onError?.());
    expect(readThrough()).toHaveLength(2);
    // The next poll finds the alert still there.
    await alerted("assigned");
    await alerted("assigned");
    expect(readThrough()).toHaveLength(3);
  });
});
