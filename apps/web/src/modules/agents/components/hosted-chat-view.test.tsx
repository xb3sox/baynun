// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HostedChatView } from "./hosted-chat-view";

// The bundler turns the svg imports into components; vitest does not.
vi.mock("@workspace/ui-web/icons", () => ({
  Icons: new Proxy({}, { get: () => () => null }),
}));

const KEY = "baynun_session_hosted_agent-1";
const TYPED = "Where is my order?";

const device = new Map<string, string>();
const mismatch = () =>
  Response.json({ code: "widget.identity_mismatch" }, { status: 409 });

/** The conversation each message was sent to, or undefined for a new one. */
let sentTo: unknown[] = [];
let sentText: string[] = [];
let isRefused = false;
let host: HTMLElement;
let root: Root;

const answer = (conversationId: string) =>
  new Response(
    [
      { type: "start", messageId: "a1" },
      { type: "text-start", id: "t" },
      { type: "text-delta", id: "t", delta: "On its way" },
      { type: "text-end", id: "t" },
      { type: "finish" },
    ]
      .map((part) => `data: ${JSON.stringify(part)}\n\n`)
      .join(""),
    {
      headers: {
        "content-type": "text/event-stream",
        "X-Conversation-Id": conversationId,
        "X-Visitor-Token": `token-${conversationId}`,
      },
    },
  );

const api = async (url: string, init?: { body?: string }) => {
  if (url.includes("/chat/stream")) {
    const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
    sentTo.push(body.conversationId);
    sentText.push(JSON.stringify(body.messages));
    return body.conversationId === "conv-1" ? mismatch() : answer("conv-2");
  }
  if (isRefused && url.includes("/conv-1/")) return mismatch();
  return Response.json({ status: "active", messages: [] });
};

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

const type = (text: string) =>
  act(async () => {
    const box = host.querySelector("textarea");
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set?.call(box, text);
    box?.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("hosted chat after staff link the visitor to a signed-in customer (#1025)", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => device.get(key) ?? null,
        setItem: (key: string, value: string) => void device.set(key, value),
        removeItem: (key: string) => void device.delete(key),
      },
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Object.assign(Element.prototype, { scrollTo: () => undefined });
    vi.stubGlobal("fetch", vi.fn(api));
    sentTo = [];
    sentText = [];
    isRefused = false;
    device.clear();
    device.set(
      KEY,
      JSON.stringify({
        conversationId: "conv-1",
        token: "token-1",
        savedAt: Date.now(),
      }),
    );
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () =>
      root.render(
        <HostedChatView
          slug="bot"
          workspaceSlug="shop"
          initialAgent={{ id: "agent-1", name: "Bot", slug: "bot" }}
        />,
      ),
    );
    await settle();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("sends the refused message again in a new conversation", async () => {
    await type(TYPED);
    await act(async () => {
      host
        .querySelector("textarea")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
    });
    await settle(100);
    expect(sentTo).toEqual(["conv-1", undefined]);
    expect(sentText[1]).toContain(TYPED);
    expect(device.get(KEY)).toContain("conv-2");
  });

  it("forgets the conversation when a read is refused, and keeps the draft", async () => {
    await type(TYPED);
    isRefused = true;
    await settle(16_000);
    expect(device.has(KEY)).toBe(false);
    expect(host.querySelector("textarea")?.value).toBe(TYPED);
  });
});
