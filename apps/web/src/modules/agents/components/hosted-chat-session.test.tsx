// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { HostedChatView } from "./hosted-chat-view";

import type { HostedAgentPublic } from "../lib/hosted-page";

// The bundler turns the svg imports into components; vitest does not.
vi.mock("@workspace/ui-web/icons", () => ({
  Icons: new Proxy({}, { get: () => () => null }),
}));

const CLOSED = "We are back on Sunday.";
const source = {
  id: "s1",
  citationIndex: 1,
  quotedContent: "Items may be returned within 14 days.",
  similarityScore: 0.9,
  sourceName: "Returns policy",
  pageNumber: null,
};
const asked = { id: "m1", senderType: "visitor", content: "Can I return it" };
const answered = { id: "m2", senderType: "agent", content: "Yes you can" };

/** What the server stored; each test sets it before it renders. */
let history: { status: string; messages: object[] };
let calls: { url: string; body: string; token: string | null }[];
let isVoteRefused: boolean;
let isTurnRefused: boolean;
/** What the server says about the next turn. */
let turn: Record<string, string>;
/** The open answer: `say` writes a word, `end` finishes it. */
let live: { say: (text: string) => void; end: () => void };
let host: HTMLElement;
let root: Root;

const stream = (headers: Record<string, string>) => {
  const encoder = new TextEncoder();
  let hasBegun = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (part: object) =>
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(part)}\n\n`));
      live = {
        say: (delta) => {
          if (!hasBegun) {
            send({ type: "start", messageId: "a1" });
            send({ type: "text-start", id: "t" });
          }
          hasBegun = true;
          send({ type: "text-delta", id: "t", delta });
        },
        end: () => {
          send({ type: "text-end", id: "t" });
          send({ type: "finish" });
          controller.close();
        },
      };
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "X-Conversation-Id": "conv-1",
      "X-Visitor-Token": "token-1",
      ...headers,
    },
  });
};

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

const show = async (
  agent: Partial<HostedAgentPublic> = {},
  isReturning = true,
) => {
  const device = new Map<string, string>();
  if (isReturning) {
    device.set(
      "baynun_session_hosted_agent-1",
      JSON.stringify({
        conversationId: "conv-1",
        token: "token-1",
        savedAt: Date.now(),
      }),
    );
  }
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => device.get(key) ?? null,
      setItem: (key: string, value: string) => void device.set(key, value),
      removeItem: (key: string) => void device.delete(key),
    },
  });
  await act(async () =>
    root.render(
      <HostedChatView
        slug="bot"
        workspaceSlug="shop"
        initialAgent={{ id: "agent-1", name: "Bot", slug: "bot", ...agent }}
      />,
    ),
  );
  await settle();
};

const say = async (text: string) => {
  await act(async () => {
    const box = host.querySelector("textarea");
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set?.call(box, text);
    box?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    host
      .querySelector("textarea")
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
  });
  await settle(50);
};

const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  );
const vote = () =>
  host.querySelector('[role=group][aria-label="agents.hostedHelpfulAsk"]');
const closedLine = () => host.querySelector("[data-slot=hosted-closed]");
const isTyping = () => host.textContent.includes("agents.hostedTyping");

// The answer's formatter is large and loads on demand. On a busy machine the
// first test would wait for it past its own limit, and fail the next ones.
beforeAll(async () => {
  await import("./chat-message");
}, 60_000);

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(Element.prototype, {
    scrollTo: () => undefined,
    scrollIntoView: () => undefined,
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  history = { status: "active", messages: [] };
  calls = [];
  isVoteRefused = false;
  isTurnRefused = false;
  turn = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url,
        body: typeof init?.body === "string" ? init.body : "",
        token: new Headers(init?.headers).get("X-Visitor-Token"),
      });
      if (url.includes("/chat/stream")) {
        return isTurnRefused
          ? new Response("{}", { status: 500 })
          : stream(turn);
      }
      if (url.includes("/feedback")) {
        return isVoteRefused
          ? new Response("{}", { status: 500 })
          : Response.json({ feedback: {} });
      }
      return Response.json(history);
    }),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("while an answer is on its way", () => {
  it("shows typing dots until the first word, never beside it", async () => {
    await show({}, false);
    expect(isTyping()).toBe(false);
    await say("Can I return it");
    expect(isTyping()).toBe(true);
    await act(async () => live.say("Yes"));
    await settle(50);
    expect(isTyping()).toBe(false);
    expect(host.textContent).toContain("Yes");
    await act(async () => live.end());
    await settle(50);
    expect(isTyping()).toBe(false);
  });

  it("shows no dots while a teammate has the conversation", async () => {
    history = { status: "human_handling", messages: [asked, answered] };
    await show();
    await say("Hello");
    expect(isTyping()).toBe(false);
  });
});

describe("a message that got no answer", () => {
  it("says so in the conversation, right after it, and tries again", async () => {
    isTurnRefused = true;
    await show({}, false);
    await say("Where is my order");
    const thread = host.querySelector(
      '[role=region][aria-label="agents.hostedTranscript"]',
    );
    const alert = host.querySelector("[role=alert]");
    expect(alert?.textContent).toContain("agents.hostedSendError");
    expect(thread?.contains(alert)).toBe(true);
    expect(thread?.textContent).toMatch(
      /Where is my order.*agents\.hostedSendError/,
    );
    isTurnRefused = false;
    await act(async () => button("agents.hostedRetry")?.click());
    await settle(50);
    expect(host.querySelector("[role=alert]")).toBeNull();
    expect(isTyping()).toBe(true);
    expect(document.activeElement).toBe(host.querySelector("textarea"));
  });
});

describe("the tag beside the name", () => {
  it.each([
    ["active", "agents.hostedAiChip"],
    ["waiting", "agents.hostedAiChip"],
    ["human_handling", "agents.hostedTeamChip"],
    ["closed", "agents.hostedAiChip"],
  ])("says who answers while the conversation is %s", async (status, tag) => {
    history = { status, messages: [asked, answered] };
    await show();
    const header = host.querySelector("header");
    expect(header?.querySelector("h1 + span")?.textContent).toBe(tag);
  });
});

describe("the sources of an answer", () => {
  it("opens a quote only when asked, and closes it again", async () => {
    history = {
      status: "active",
      messages: [asked, { ...answered, sources: [source] }],
    };
    await show();
    expect(host.querySelector("blockquote")).toBeNull();
    const pill = host.querySelector<HTMLElement>("[data-slot=source-pill]");
    await act(async () => pill?.click());
    expect(host.querySelector("blockquote")?.textContent).toBe(
      source.quotedContent,
    );
    await act(async () => button("agents.hostedCloseCitation")?.click());
    expect(host.querySelector("blockquote")).toBeNull();
    expect(document.activeElement).toBe(pill);
  });
});

describe("was this helpful", () => {
  it("saves the vote on the stored answer, with the visitor's token", async () => {
    history = { status: "active", messages: [asked, answered] };
    await show();
    await act(async () => button("agents.hostedHelpfulNo")?.click());
    await settle();
    expect(calls.at(-1)).toEqual({
      url: "/api/widget/agent-1/conversations/conv-1/messages/m2/feedback",
      body: JSON.stringify({ rating: "down" }),
      token: "token-1",
    });
    expect(button("agents.hostedHelpfulNo")?.ariaPressed).toBe("true");
    expect(vote()?.textContent).toContain("agents.hostedHelpfulThanks");
  });

  it("takes a vote back that was not saved", async () => {
    history = { status: "active", messages: [asked, answered] };
    isVoteRefused = true;
    await show();
    await act(async () => button("agents.hostedHelpfulYes")?.click());
    await settle();
    expect(button("agents.hostedHelpfulYes")?.ariaPressed).toBe("false");
    expect(vote()?.textContent).toContain("agents.hostedCsatError");
  });

  it("asks only about an AI answer that ends the conversation", async () => {
    for (const [status, messages] of [
      ["active", [answered, asked]],
      ["active", [asked, { ...answered, senderType: "human" }]],
      [
        "active",
        [asked, { ...answered, buttons: [{ id: "b", label: "Riyadh" }] }],
      ],
      ["waiting", [asked, answered]],
      ["human_handling", [asked, answered]],
      ["closed", [asked, answered]],
    ] as const) {
      history = { status, messages: [...messages] };
      await show();
      expect({ status, vote: vote() }).toEqual({ status, vote: null });
      await act(async () => root.unmount());
      root = createRoot(host);
    }
  });
});

describe("asking for a person", () => {
  it("shows the form alone, and brings the rest back on cancel", async () => {
    await show({ suggestedPrompts: ["Where is my order?"] }, false);
    await act(async () => button("agents.talkToHuman")?.click());
    expect(button("agents.hostedPersonSend")).toBeDefined();
    expect(button("agents.talkToHuman")).toBeUndefined();
    expect(button("Where is my order?")).toBeUndefined();
    await act(async () => button("agents.hostedPersonCancel")?.click());
    expect(button("agents.hostedPersonSend")).toBeUndefined();
    expect(button("Where is my order?")).toBeDefined();
    expect(document.activeElement).toBe(button("agents.talkToHuman"));
  });
});

describe("a conversation the team ended", () => {
  it("says in the box that writing continues it", async () => {
    history = { status: "closed", messages: [asked, answered] };
    await show();
    expect(host.querySelector("textarea")?.placeholder).toBe(
      "agents.hostedContinuePlaceholder",
    );
    history = { status: "active", messages: [asked, answered] };
    await act(async () => root.unmount());
    root = createRoot(host);
    await show();
    expect(host.querySelector("textarea")?.placeholder).toBe(
      "agents.hostedMessagePlaceholder",
    );
  });
});

describe("opening hours", () => {
  const closed = {
    businessHoursStatus: { isOpen: false, outOfHoursMessage: CLOSED },
  };

  it("says it above the message box while closed, and nothing while open", async () => {
    await show(closed, false);
    expect(closedLine()?.textContent).toBe(CLOSED);
    await act(async () => root.unmount());
    root = createRoot(host);
    await show({ businessHoursStatus: { isOpen: true } }, false);
    expect(closedLine()).toBeNull();
  });

  it("is not said twice when the answer is that same text", async () => {
    history = {
      status: "active",
      messages: [asked, { ...answered, content: CLOSED }],
    };
    await show(closed);
    expect(host.textContent?.split(CLOSED)).toHaveLength(2);
    expect(closedLine()).toBeNull();
    // Nothing to rate in it either.
    expect(vote()).toBeNull();
  });

  it("leaves once a person is asked for", async () => {
    history = { status: "waiting", messages: [asked, answered] };
    await show(closed);
    expect(host.textContent).toContain("agents.hostedWaitingBanner");
    expect(closedLine()).toBeNull();
  });

  it("follows every answer: closed now, or open again", async () => {
    await show(closed, false);
    turn = { "X-Out-Of-Hours": "true" };
    await say("Hello");
    await act(async () => live.say("Come back later"));
    await act(async () => live.end());
    await settle(50);
    expect(closedLine()?.textContent).toBe(CLOSED);
    turn = {};
    await say("Hello again");
    await act(async () => live.say("Good morning"));
    await settle(50);
    expect(closedLine()).toBeNull();
  });
});

describe("whose chat it is", () => {
  const header = () => host.querySelector("header")?.textContent;

  it("names the business beside the agent, once", async () => {
    await show({ workspaceName: "Rose Corner" }, false);
    expect(header()).toContain("Rose Corner");
    expect(host.querySelector("h1")?.textContent).toBe("Bot");
    await show({ name: "Rose Corner", workspaceName: "Rose Corner" }, false);
    expect(header()?.split("Rose Corner")).toHaveLength(2);
  });

  it("takes the widget's own colour until the business picks one", async () => {
    await show({}, false);
    expect(host.firstElementChild?.className).toContain("[--primary:#2b2788]");
    await show({ branding: { primaryColor: "#112233" } }, false);
    const chat = host.firstElementChild;
    expect(chat?.className).not.toContain("--primary");
    expect(chat?.getAttribute("style")).toContain("--primary: #112233");
  });
});
