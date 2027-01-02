// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const AWAY = "We are closed. Leave your email.";
const RELAY = "Thanks. A teammate will reply here.";
const stored: Record<string, unknown>[] = [];
const fetched: { url: string; headers: Headers }[] = [];

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });

/** The server: the first turn hands over and is stored, the rest are relayed. */
function answer(url: string, body: string): Response {
  if (url.endsWith("/config")) {
    return json({
      agent: {
        name: "Shop",
        businessHoursStatus: { isOpen: false, outOfHoursMessage: AWAY },
      },
    });
  }
  if (!url.endsWith("/chat/stream")) {
    const after = new URL(url).searchParams.get("afterMessageId");
    return json({
      status: stored.length > 0 ? "waiting" : "active",
      messages: stored.slice(stored.findIndex((m) => m.id === after) + 1),
    });
  }
  const isFirst = stored.length === 0;
  const id = `v${stored.length}`;
  const { messages } = JSON.parse(body) as { messages: { content: string }[] };
  stored.push({ id, senderType: "visitor", content: messages[0]?.content });
  if (isFirst) {
    stored.push({ id: "a1", senderType: "agent", content: AWAY, replyTo: id });
  }
  const delta = isFirst ? AWAY : RELAY;
  return new Response(
    `data: ${JSON.stringify({ type: "text-delta", delta })}\n\ndata: [DONE]\n\n`,
    {
      headers: {
        "X-Conversation-Id": "c1",
        "X-Visitor-Token": "t1",
        "X-Visitor-Message-Id": id,
        "X-Escalated": "true",
        ...(isFirst ? { "X-Out-Of-Hours": "true" } : {}),
      },
    },
  );
}

const shown = () =>
  document.getElementById("baynun-widget-root")?.shadowRoot ?? null;
const bubbles = () =>
  [...(shown()?.querySelectorAll(".msg .b") ?? [])].map((b) => b.textContent);

async function say(text: string) {
  const input = shown()?.querySelector("textarea");
  if (!input) throw new Error("no message box");
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  shown()?.querySelector<HTMLButtonElement>(".send")?.click();
  await vi.waitFor(() => expect(bubbles()).toContain(text));
  await new Promise((done) => setTimeout(done, 50));
}

beforeEach(() => {
  vi.stubGlobal("__WIDGET_CSS__", "");
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("ResizeObserver", function () {
    return { observe: () => undefined };
  });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    fetched.push({ url, headers: new Headers(init?.headers) });
    return Promise.resolve(
      answer(url, typeof init?.body === "string" ? init.body : ""),
    );
  });
  window.BaynunWidgetConfig = {
    agentId: "ag",
    host: "https://api.test",
    lang: "ar",
  };
});

afterEach(() => vi.unstubAllGlobals());

it("while a person is asked for, says so once and repeats nothing", async () => {
  await import("./index");
  await vi.waitFor(() => expect(shown()).not.toBeNull());
  shown()?.querySelector<HTMLButtonElement>(".launcher")?.click();

  await say("Are you open?");
  expect(bubbles().filter((text) => text === AWAY)).toHaveLength(1);
  await say("sara@example.com");
  await say("Hello?");

  expect(bubbles()).not.toContain(RELAY);
  expect(bubbles().filter((text) => text === AWAY)).toHaveLength(1);
  expect(bubbles()).toEqual(
    expect.arrayContaining(["sara@example.com", "Hello?"]),
  );
  // Nothing failed, and one line above the message box stands for it all.
  expect(shown()?.querySelector(".failed")).toBeNull();
  const lines = [...(shown()?.querySelectorAll<HTMLElement>(".note") ?? [])];
  expect(lines.filter((line) => !line.hidden)).toHaveLength(1);
  // The built-in closed line comes in the widget's language.
  expect(fetched[0]?.headers.get("accept-language")).toBe("ar");
});
