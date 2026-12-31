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
  vi.fn<(input: { throughMessageId: string | null }) => void>(),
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
  let messages: { id: string; senderType: string; createdAt: string }[];

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    sendRead.mockReset();
    // Nothing answers: the thread shows what is seeded below.
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined)),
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
    senderType: "visitor" | "human" = "visitor",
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
          conversation: { status: "human_handling", unreadCount },
        } as never,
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
});
