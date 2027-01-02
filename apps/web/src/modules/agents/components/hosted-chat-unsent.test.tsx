// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HostedChatView } from "./hosted-chat-view";

// The bundler turns the svg imports into components; vitest does not.
vi.mock("@workspace/ui-web/icons", () => ({
  Icons: new Proxy({}, { get: () => () => null }),
}));

const POLL_MS = 15_000;
const OLD_QUESTION = "When are you open?";
const QUESTION = "Do you deliver to Jeddah?";

interface Stored {
  id: string;
  senderType: "visitor" | "agent";
  content: string;
  messageKey?: string;
}

interface Sent {
  text: string;
  retryOf: unknown;
  /** Sent by the button that asks for a person. */
  forPerson?: true;
}

const device = new Map<string, string>();
const tab = new Map<string, string>();
/** Conversations the business has. */
let chats = 0;
let stored: Stored[] = [];
let sent: Sent[] = [];
/** Who each message said it was from. */
let visitors: string[] = [];
/** How the next messages end; reads work whenever the network does. */
let network: "up" | "down" | "answer-lost" | "busy" | "in-flight" = "up";
let isHistoryBusy = false;
/** Holds reads back until it resolves. */
let gate: Promise<void> | undefined;
let host: HTMLElement;
let root: Root;

/** As the server does: a key it knows is the message it has already. */
const store = (content: string, key: string) => {
  const messageKey = key.slice(0, 16);
  const known = stored.find((m) => m.messageKey === messageKey);
  if (known) return known.id;
  const id = `stored-${stored.length}`;
  stored.push({ id, senderType: "visitor", content, messageKey });
  return id;
};

const storageOf = (items: Map<string, string>) => ({
  configurable: true,
  value: {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  },
});

const open = async () => {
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
};

const close = async () => {
  await act(async () => root.unmount());
  host.remove();
};

const reload = async () => {
  await close();
  await open();
};

/** A visitor who has not reached the business before. */
const openAsNew = async () => {
  device.clear();
  stored = [];
  chats = 0;
  await reload();
};

const boxText = () => host.querySelector("textarea")?.value;

const questions = () =>
  stored.filter((m) => m.senderType === "visitor").map((m) => m.content);

const api = async (url: string, init?: { body?: string }) => {
  if (network === "down") throw new TypeError("Failed to fetch");
  if (!url.includes("/chat/stream")) {
    await gate;
    if (isHistoryBusy) return new Response("{}", { status: 503 });
    return Response.json({ status: "active", messages: stored });
  }
  const body = JSON.parse(init?.body ?? "{}") as {
    messages: { parts: { text: string }[] }[];
    retryOfMessageId?: string;
    conversationId?: string;
    messageKey: string;
    visitorId: string;
    requestHandoff?: true;
  };
  const text = body.messages[0]?.parts[0]?.text ?? "";
  if (network === "busy") return new Response("{}", { status: 503 });
  visitors.push(body.visitorId);
  sent.push({
    text,
    retryOf: body.retryOfMessageId,
    ...(body.requestHandoff ? { forPerson: true } : {}),
  });
  const before = stored.length;
  const id = body.retryOfMessageId ?? store(text, body.messageKey);
  if (!body.conversationId && stored.length > before) chats += 1;
  if (network === "in-flight") {
    return Response.json(
      { code: "chat.retry_in_flight" },
      {
        status: 409,
        headers: {
          "X-Conversation-Id": "conv-1",
          "X-Visitor-Token": "token-1",
          "X-Visitor-Message-Id": id,
        },
      },
    );
  }
  if (network === "answer-lost") {
    network = "down";
    throw new TypeError("Failed to fetch");
  }
  stored.push({
    id: `stored-${stored.length}`,
    senderType: "agent",
    content: `Answer to: ${text}`,
  });
  return new Response(
    [
      { type: "start", messageId: "a1" },
      { type: "text-start", id: "t" },
      { type: "text-delta", id: "t", delta: `Answer to: ${text}` },
      { type: "text-end", id: "t" },
      { type: "finish" },
    ]
      .map((part) => `data: ${JSON.stringify(part)}\n\n`)
      .join(""),
    {
      headers: {
        "content-type": "text/event-stream",
        "X-Conversation-Id": "conv-1",
        "X-Visitor-Token": "token-1",
        "X-Visitor-Message-Id": id,
      },
    },
  );
};

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

const type = async (text: string) => {
  const box = host.querySelector("textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set?.call(box, text);
    box?.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const write = async (text: string) => {
  await type(text);
  await act(async () => {
    host
      .querySelector("textarea")
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
  });
  await settle();
};

const reconnect = async () => {
  network = "up";
  await act(async () => void window.dispatchEvent(new Event("online")));
  await settle();
};

const timesShown = (text: string) =>
  (host.querySelector('[data-slot="hosted-chat-body"]')?.textContent ?? "")
    .replaceAll(`Answer to: ${text}`, "")
    .split(text).length - 1;

const tryAgain = async () => {
  const button = [...host.querySelectorAll("button")].find((entry) =>
    /retry|try again/i.test(entry.textContent ?? ""),
  );
  await act(async () => button?.click());
  await settle();
};

describe("a message that did not reach the business", () => {
  beforeEach(async () => {
    gate = undefined;
    isHistoryBusy = false;
    vi.useFakeTimers();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    Object.defineProperty(window, "localStorage", storageOf(device));
    Object.defineProperty(window, "sessionStorage", storageOf(tab));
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
    network = "up";
    sent = [];
    visitors = [];
    stored = [
      { id: "old-1", senderType: "visitor", content: OLD_QUESTION },
      { id: "old-2", senderType: "agent", content: "Every day" },
    ];
    tab.clear();
    device.clear();
    device.set(
      "baynun_session_hosted_agent-1",
      JSON.stringify({
        conversationId: "conv-1",
        token: "token-1",
        savedAt: Date.now(),
      }),
    );
    await open();
  });

  afterEach(async () => {
    await close();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("stays on screen, and Try again sends it, not the one before", async () => {
    network = "down";
    await write(QUESTION);
    network = "up";
    await settle(POLL_MS * 2);
    expect(timesShown(QUESTION)).toBe(1);

    await tryAgain();
    expect(sent).toEqual([{ text: QUESTION, retryOf: undefined }]);
    expect(timesShown(QUESTION)).toBe(1);
  });

  it("is sent by itself when the connection is back", async () => {
    network = "down";
    await write(QUESTION);
    await reconnect();

    expect(sent).toEqual([{ text: QUESTION, retryOf: undefined }]);
    expect(host.textContent).toContain(`Answer to: ${QUESTION}`);
  });

  it("is not stored twice when only the answer was lost", async () => {
    network = "answer-lost";
    await write(QUESTION);
    await reconnect();

    expect(sent).toEqual([
      { text: QUESTION, retryOf: undefined },
      { text: QUESTION, retryOf: "stored-2" },
    ]);
    expect(stored.filter((m) => m.content === QUESTION)).toHaveLength(1);
    expect(timesShown(QUESTION)).toBe(1);
  });

  it("stays one message when asking for its lost answer fails too", async () => {
    network = "answer-lost";
    await write(QUESTION);
    network = "up";
    await settle(POLL_MS);
    network = "busy";
    await tryAgain();
    stored.push({ id: "late", senderType: "agent", content: "Yes, we do" });
    await settle(POLL_MS);

    expect(timesShown(QUESTION)).toBe(1);
    network = "up";
    await write("Thanks");
    expect(sent.at(-1)).toEqual({ text: "Thanks", retryOf: undefined });
  });

  it("shows the answer that came while the connection was down", async () => {
    network = "answer-lost";
    await write(QUESTION);
    stored.push({ id: "late", senderType: "agent", content: "Yes, we do" });
    network = "up";
    await settle(POLL_MS);

    expect(timesShown(QUESTION)).toBe(1);
    expect(host.textContent).toContain("Yes, we do");
    await reconnect();
    await tryAgain();
    expect(sent).toHaveLength(1);
  });

  it("stays when the server could not take it", async () => {
    network = "busy";
    await write(QUESTION);
    await settle(POLL_MS * 2);
    expect(timesShown(QUESTION)).toBe(1);
  });

  it("goes along with the next message", async () => {
    network = "down";
    await write(QUESTION);
    network = "up";
    await write("And to Riyadh?");

    expect(sent).toEqual([
      { text: `${QUESTION}\nAnd to Riyadh?`, retryOf: undefined },
    ]);
  });

  it("is not sent again with the next message when it had arrived", async () => {
    network = "answer-lost";
    await write(QUESTION);
    network = "up";
    await write("And to Riyadh?");

    expect(sent.map((turn) => turn.text)).toEqual([QUESTION, "And to Riyadh?"]);
    expect(timesShown(QUESTION)).toBe(1);
  });

  it("goes first when both are too long for one message", async () => {
    const long = `Order: ${"a".repeat(3000)}`;
    const next = `Address: ${"b".repeat(3000)}`;
    network = "down";
    await write(long);
    network = "up";
    await write(next);

    expect(sent.map((turn) => turn.text)).toEqual([long]);
    expect(host.querySelector("textarea")?.value).toBe(next);
  });

  it("keeps what is typed while the message before it is checked", async () => {
    network = "answer-lost";
    await write(QUESTION);
    network = "up";
    gate = new Promise((resolve) => setTimeout(resolve, 500));
    await write("And to Riyadh?");
    await type("And to Riyadh? And Abha?");
    await settle(500);

    expect(sent.map((turn) => turn.text)).toEqual([QUESTION, "And to Riyadh?"]);
    expect(host.querySelector("textarea")?.value).toBe(
      "And to Riyadh? And Abha?",
    );
  });

  it("waits while the business cannot say whether it arrived", async () => {
    network = "answer-lost";
    await write(QUESTION);
    isHistoryBusy = true;
    await reconnect();
    await write("And to Riyadh?");

    expect(sent.map((turn) => turn.text)).toEqual([QUESTION]);
    expect(host.querySelector("textarea")?.value).toBe("And to Riyadh?");
  });

  it("leaves the next message in the box while there is no connection", async () => {
    network = "down";
    await write(QUESTION);
    await write("And to Riyadh?");
    expect(host.querySelector("textarea")?.value).toBe("And to Riyadh?");

    await reconnect();
    expect(sent.map((turn) => turn.text)).toEqual([QUESTION]);
    expect(host.querySelector("textarea")?.value).toBe("And to Riyadh?");
  });

  it("is stored once when the first answer was lost before the chat was known", async () => {
    await openAsNew();
    network = "answer-lost";
    await write(QUESTION);
    network = "up";
    await tryAgain();

    expect(sent.map((turn) => turn.text)).toEqual([QUESTION, QUESTION]);
    expect(questions()).toEqual([QUESTION]);
    expect(chats).toBe(1);
    expect(host.textContent).toContain(`Answer to: ${QUESTION}`);
  });

  it("shows its answer when the business was still writing it", async () => {
    await openAsNew();
    network = "answer-lost";
    await write(QUESTION);
    network = "in-flight";
    await tryAgain();
    expect(timesShown(QUESTION)).toBe(1);

    stored.push({ id: "late", senderType: "agent", content: "Yes, we do" });
    await settle(POLL_MS);
    expect(host.textContent).toContain("Yes, we do");
    expect(host.textContent).not.toMatch(/retry|try again/i);
    expect(timesShown(QUESTION)).toBe(1);
    expect(questions()).toEqual([QUESTION]);
    expect(chats).toBe(1);
  });

  it("goes before the next one while nobody can say whether it arrived", async () => {
    await openAsNew();
    network = "answer-lost";
    await write(QUESTION);
    network = "up";
    await write("And to Riyadh?");
    expect(questions()).toEqual([QUESTION]);
    expect(boxText()).toBe("And to Riyadh?");

    await write("And to Riyadh?");
    expect(questions()).toEqual([QUESTION, "And to Riyadh?"]);
    expect(chats).toBe(1);
  });

  it("still asks for a person when the first request did not arrive", async () => {
    const press = async (pick: () => Element | null | undefined) => {
      await act(async () => (pick() as HTMLElement | null)?.click());
      await settle();
    };
    await openAsNew();
    await press(() =>
      [...host.querySelectorAll("button")].find((entry) =>
        /talkToHuman|person|human/i.test(entry.textContent ?? ""),
      ),
    );
    const send = () =>
      host.querySelector('#hosted-person-panel button[type="submit"]');
    expect(send()).not.toBeNull();
    network = "down";
    await press(send);
    network = "up";
    await press(send);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.forPerson).toBe(true);
  });

  it("is back in the message box after a reload, until it is sent", async () => {
    network = "down";
    await write(QUESTION);
    network = "up";
    await reload();
    expect(boxText()).toBe(QUESTION);
    await reload();
    expect(boxText()).toBe(QUESTION);

    await write(QUESTION);
    expect(questions()).toEqual([OLD_QUESTION, QUESTION]);
    await reload();
    expect(boxText()).toBe("");
  });

  it("is back in the message box of a new visitor too", async () => {
    await openAsNew();
    network = "down";
    await write(QUESTION);
    await reload();
    expect(boxText()).toBe(QUESTION);
  });

  it("finds the chat it started when its answer was lost before a reload", async () => {
    await openAsNew();
    network = "answer-lost";
    await write(QUESTION);
    await reload();
    expect(boxText()).toBe(QUESTION);

    network = "up";
    await write(QUESTION);
    expect(questions()).toEqual([QUESTION]);
    expect(chats).toBe(1);
    expect(new Set(visitors).size).toBe(1);
  });

  it("goes as a message of its own once its words are changed", async () => {
    await openAsNew();
    network = "answer-lost";
    await write(QUESTION);
    await reload();

    network = "up";
    await write("Do you deliver to Abha?");
    expect(questions()).toEqual([QUESTION, "Do you deliver to Abha?"]);
  });

  it("is not put back when it had arrived", async () => {
    network = "answer-lost";
    await write(QUESTION);
    network = "up";
    await reload();
    expect(boxText()).toBe("");
    expect(timesShown(QUESTION)).toBe(1);
  });

  it("is put back when only the same words from before had arrived", async () => {
    await write(QUESTION);
    network = "down";
    await write(QUESTION);
    network = "up";
    await reload();
    expect(boxText()).toBe(QUESTION);
  });

  it("comes back as it was changed in the box", async () => {
    network = "down";
    await write(QUESTION);
    network = "up";
    await reload();
    await type("Do you deliver to Abha?");
    await reload();
    expect(boxText()).toBe("Do you deliver to Abha?");
    await type("");
    await reload();
    expect(boxText()).toBe("");
  });
});
