import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { contrastRatio } from "../../widget/src/color";
import { STRINGS } from "../../widget/src/i18n";
import {
  CORS,
  SITE,
  sendMessage,
  stubSiteAndApi,
} from "../helpers/widget-stub";

import type { Locator, Page, Route } from "@playwright/test";

/**
 * What a customer sees while they chat, on the built widget.js against a
 * stubbed API: the wait for an answer, the question under it, opening hours
 * and the business's own colour.
 */
const t = STRINGS.en;

const openChat = async (page: Page, name: string = t.open) => {
  await page.goto(SITE);
  await page.getByRole("button", { name }).click();
};

const violations = async (page: Page) => {
  const { violations: found } = await new AxeBuilder({ page })
    .include("#baynun-widget-root")
    .analyze();
  return found.map(({ id }) => id);
};

/** The conversation as the server stored it: one question, one answer. */
const storedAnswer = async (route: Route, content: string) => {
  if (!new URL(route.request().url()).pathname.endsWith("/messages")) {
    return false;
  }
  await route.fulfill({
    headers: CORS,
    json: {
      status: "active",
      messages: [
        { id: "m1", senderType: "visitor", content: "hello" },
        { id: "m2", senderType: "agent", content, replyTo: "m1" },
      ],
    },
  });
  return true;
};

test("typing dots wait for the first word, and leave with it", async ({
  page,
}) => {
  await stubSiteAndApi(page, { preChat: false });
  // The answer comes word by word, when the test says so.
  await page.addInitScript(() => {
    const realFetch = window.fetch;
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (!url.endsWith("/chat/stream")) {
        return realFetch(input, init);
      }
      const { readable, writable } = new TextEncoderStream();
      const writer = writable.getWriter();
      Object.assign(window, {
        say: (delta: string) => {
          const part = JSON.stringify({ type: "text-delta", delta });
          void writer.write(`data: ${part}\n\n`);
        },
      });
      return Promise.resolve(
        new Response(readable, {
          headers: { "X-Conversation-Id": "conv-1", "X-Visitor-Token": "tok" },
        }),
      );
    };
  });
  const say = (words: string) =>
    page.evaluate((delta) => {
      (window as { say?: (delta: string) => void }).say?.(delta);
    }, words);
  const dots = page.locator(".typing");

  await openChat(page);
  await expect(dots).toBeHidden();
  await sendMessage(page, "Where is my order?");
  await expect(dots).toBeVisible();
  await say("It left");
  await expect(page.getByText("It left", { exact: true })).toBeVisible();
  await expect(dots).toBeHidden();
  await say(" today.");
  await expect(page.getByText("It left today.")).toBeVisible();
  await expect(dots).toBeHidden();
});

for (const lang of ["ar", "en"] as const) {
  test(`asks once if the stored answer helped (${lang})`, async ({ page }) => {
    const words = STRINGS[lang];
    const votes: unknown[] = [];
    await stubSiteAndApi(page, {
      preChat: false,
      lang,
      onRead: async (route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        if (!pathname.endsWith("/feedback")) return storedAnswer(route, "Hi");
        votes.push({
          pathname,
          token: request.headers()["x-visitor-token"],
          body: request.postDataJSON() as unknown,
        });
        await route.fulfill({ headers: CORS, json: {} });
        return true;
      },
    });
    await openChat(page, words.open);
    const helpful = page.getByRole("button", {
      name: words.voteUp,
      exact: true,
    });
    await expect(helpful).toBeHidden();
    await sendMessage(page, "hello");

    await expect(
      page.getByRole("group", { name: words.voteAsk }),
    ).toBeVisible();
    expect(await violations(page)).toEqual([]);
    await helpful.click();
    await expect(helpful).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.getByRole("group", { name: words.voteThanks }),
    ).toBeVisible();
    await expect
      .poll(() => votes)
      .toEqual([
        {
          pathname: "/api/widget/ag/conversations/conv-1/messages/m2/feedback",
          token: "token-1",
          body: { rating: "up" },
        },
      ]);
  });
}

test("while closed, the business's own words are on screen once", async ({
  page,
}) => {
  const CLOSED = "We are closed. We open at 9:00.";
  await stubSiteAndApi(page, {
    preChat: false,
    closedMessage: CLOSED,
    onStream: async (route) => {
      await route.fulfill({
        headers: {
          ...CORS,
          "X-Conversation-Id": "conv-1",
          "X-Visitor-Token": "token-1",
          "X-Out-Of-Hours": "true",
        },
        body: `data: ${JSON.stringify({ type: "text-delta", delta: CLOSED })}\n\n`,
      });
      return true;
    },
    onRead: (route) => storedAnswer(route, CLOSED),
  });
  await openChat(page);
  const conversation = page.getByRole("region", { name: t.log });
  const shown = page
    .getByRole("dialog")
    .getByText(CLOSED)
    .filter({ visible: true });
  await expect(shown).toHaveCount(1);
  await expect(conversation.getByText(CLOSED)).toHaveCount(0);

  // The answer says the same: the line above the message box steps aside,
  // and nobody is asked whether that helped.
  await sendMessage(page, "hello");
  await expect(conversation.getByText(CLOSED)).toBeVisible();
  await expect(shown).toHaveCount(1);
  await expect(page.getByRole("button", { name: t.human })).toBeVisible();
  await expect(page.getByRole("group", { name: t.voteAsk })).toBeHidden();
});

test("while open, nothing is said about hours", async ({ page }) => {
  await stubSiteAndApi(page, { preChat: false });
  await openChat(page);
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator(".hrs")).toBeHidden();
});

test("the open chat has one way to close it, and the launcher returns", async ({
  page,
}) => {
  await stubSiteAndApi(page, { preChat: false });
  await openChat(page);
  const launcher = page.locator(".launcher");
  await expect(launcher).toBeHidden();
  await page.getByRole("button", { name: t.close }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(launcher).toBeVisible();
  await expect(launcher).toBeFocused();
});

/** `rgb(43, 39, 136)` → `#2b2788`. */
const toHex = (rgb: string) =>
  `#${(rgb.match(/\d+/g) ?? [])
    .slice(0, 3)
    .map((part) => Number(part).toString(16).padStart(2, "0"))
    .join("")}`;

/** Text on its own background, from what the browser really painted. */
const contrastOf = async (element: Locator) => {
  const { text, background } = await element.evaluate((node) => {
    const style = getComputedStyle(node);
    return { text: style.color, background: style.backgroundColor };
  });
  return contrastRatio(toHex(text), toHex(background));
};

// A pale colour needs dark text; the grey carries neither well as it is.
for (const primaryColor of ["#facc15", "#777777"]) {
  test(`${primaryColor} as the business's colour can be read`, async ({
    page,
  }) => {
    await stubSiteAndApi(page, { preChat: false, branding: { primaryColor } });
    await page.goto(SITE);
    const launcher = page.getByRole("button", { name: t.open });
    await expect(launcher).toBeVisible();
    expect(await contrastOf(launcher)).toBeGreaterThanOrEqual(4.5);
    await launcher.click();
    await sendMessage(page, "Where is my order?");
    const bubble = page.locator(".msg.user .b");
    await expect(bubble).toBeVisible();
    expect(await contrastOf(bubble)).toBeGreaterThanOrEqual(4.5);
    // Polled: a message fades in, and is pale until it has.
    await expect.poll(() => violations(page)).toEqual([]);
  });
}

type Loss = "none" | "request" | "answer" | "busy" | "cut";

/**
 * A business that stores what reaches it, each message key once, as the
 * server does. `lose` cuts the connection before or after that, or `cut`s it
 * mid-answer and for the read that follows; `busy` is still writing the answer.
 */
const openShop = async (page: Page) => {
  const stored: {
    id: string;
    senderType: string;
    content: string;
    messageKey?: string;
    replyTo?: string;
  }[] = [];
  const shop = { lose: "none" as Loss, chats: 0 };
  /** The ids first messages came with: one person has one. */
  const visitors = new Set<string>();
  const answer = (question: { id: string; content: string }) =>
    stored.push({
      id: `a${stored.length}`,
      senderType: "agent",
      content: `Answer to ${question.content}`,
      replyTo: question.id,
    });
  const finish = () => {
    const last = stored.at(-1);
    if (last) answer(last);
  };
  await stubSiteAndApi(page, {
    preChat: false,
    onStream: async (route) => {
      if (shop.lose === "request") {
        await route.abort();
        return true;
      }
      const body = JSON.parse(route.request().postData() ?? "{}") as {
        conversationId?: string;
        visitorId: string;
        messageKey?: string;
        messages: { content: string }[];
      };
      const content = body.messages[0]?.content ?? "";
      const messageKey = body.messageKey?.slice(0, 16);
      if (!body.conversationId) visitors.add(body.visitorId);
      let question = stored.find(
        (m) => messageKey && m.messageKey === messageKey,
      );
      if (!question) {
        if (!body.conversationId) shop.chats += 1;
        const id = `m${stored.length}`;
        question = { id, senderType: "visitor", content, messageKey };
        stored.push(question);
        if (shop.lose !== "busy") answer(question);
      }
      if (shop.lose === "answer") {
        await route.abort();
        return true;
      }
      const full = `Answer to ${question.content}`;
      const delta = shop.lose === "cut" ? full.slice(0, 6) : full;
      await route.fulfill({
        ...(shop.lose === "busy" ? { status: 409 } : {}),
        headers: {
          ...CORS,
          "access-control-expose-headers": `${CORS["access-control-expose-headers"]}, X-Visitor-Message-Id`,
          "X-Conversation-Id": "conv-1",
          "X-Visitor-Token": "token-1",
          "X-Visitor-Message-Id": question.id,
        },
        body:
          shop.lose === "busy"
            ? JSON.stringify({ code: "chat.retry_in_flight" })
            : `data: ${JSON.stringify({ type: "text-delta", delta })}\n\n${shop.lose === "cut" ? "" : "data: [DONE]\n\n"}`,
      });
      return true;
    },
    onRead: async (route) => {
      const url = new URL(route.request().url());
      if (!url.pathname.endsWith("/messages")) return false;
      if (shop.lose === "cut") {
        await route.abort();
        return true;
      }
      const after = stored.findIndex(
        (m) => m.id === url.searchParams.get("afterMessageId"),
      );
      await route.fulfill({
        headers: CORS,
        json: { status: "active", messages: stored.slice(after + 1) },
      });
      return true;
    },
  });
  const questions = () =>
    stored.filter((m) => m.senderType === "visitor").map((m) => m.content);
  return { shop, questions, finish, visitors };
};

const shown = (page: Page) => page.locator(".msg:not(.greet, .typing) .b");

const setOffline = async (page: Page, isOffline: boolean) =>
  page.context().setOffline(isOffline);

for (const start of ["a new visitor", "a visitor with a chat"]) {
  test(`both messages ${start} wrote offline go out by themselves, in order`, async ({
    page,
  }) => {
    const { shop, questions } = await openShop(page);
    await openChat(page);
    const before = start === "a new visitor" ? [] : ["zero"];
    for (const text of before) {
      await sendMessage(page, text);
      await expect(shown(page)).toHaveCount(2);
    }
    shop.lose = "request";
    await setOffline(page, true);
    await sendMessage(page, "one");
    await expect(page.locator(".failed")).toHaveCount(1);
    await sendMessage(page, "two");
    await expect(page.locator(".failed")).toHaveCount(2);
    await expect(page.getByRole("button", { name: t.retry })).toBeVisible();

    shop.lose = "none";
    await setOffline(page, false);
    const all = [...before, "one", "two"];
    await expect(shown(page)).toHaveText(
      all.flatMap((text) => [text, `Answer to ${text}`]),
    );
    expect(questions()).toEqual(all);
    expect(shop.chats).toBe(1);
    await expect(page.locator(".failed")).toHaveCount(0);
    await expect(page.getByRole("button", { name: t.retry })).toBeHidden();
  });
}

test("Try again sends every message that waits", async ({ page }) => {
  const { shop, questions } = await openShop(page);
  await openChat(page);
  shop.lose = "request";
  await sendMessage(page, "one");
  await expect(page.locator(".failed")).toHaveCount(1);
  await sendMessage(page, "two");
  await expect(page.locator(".failed")).toHaveCount(2);

  shop.lose = "none";
  await page.getByRole("button", { name: t.retry }).click();
  await expect(shown(page)).toHaveText([
    "one",
    "Answer to one",
    "two",
    "Answer to two",
  ]);
  expect(questions()).toEqual(["one", "two"]);
});

test("a first message whose answer was lost is asked for again, not doubled", async ({
  page,
}) => {
  const { shop, questions } = await openShop(page);
  await openChat(page);
  shop.lose = "answer";
  await sendMessage(page, "one");
  await expect(page.getByRole("button", { name: t.retry })).toBeVisible();

  // A new message first brings back the answer to the one before it.
  shop.lose = "none";
  await sendMessage(page, "two");
  await expect(shown(page)).toHaveText([
    "one",
    "Answer to one",
    "two",
    "Answer to two",
  ]);
  expect(questions()).toEqual(["one", "two"]);
  expect(shop.chats).toBe(1);
});

test("a late answer stands under its own question, not the next one", async ({
  page,
}) => {
  const { shop } = await openShop(page);
  await openChat(page);
  await sendMessage(page, "one");
  await expect(shown(page)).toHaveCount(2);
  shop.lose = "cut";
  await sendMessage(page, "two");
  await expect(page.getByRole("button", { name: t.retry })).toBeVisible();

  shop.lose = "none";
  await sendMessage(page, "three");
  await expect(shown(page)).toHaveText([
    "one",
    "Answer to one",
    "two",
    "Answer to two",
    "three",
    "Answer to three",
  ]);
});

test("a first message sent again names the same visitor where nothing can be saved", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get: () => {
        throw new Error("blocked");
      },
    });
  });
  const { shop, visitors } = await openShop(page);
  await openChat(page);
  shop.lose = "answer";
  await sendMessage(page, "one");
  const retry = page.getByRole("button", { name: t.retry });
  await expect(retry).toBeVisible();
  shop.lose = "none";
  await retry.click();
  await expect(shown(page)).toHaveText(["one", "Answer to one"]);
  expect(visitors.size).toBe(1);
});

test("an answer that arrives by itself takes Try again away", async ({
  page,
}) => {
  await page.clock.install();
  const { shop, questions } = await openShop(page);
  await openChat(page);
  await sendMessage(page, "one");
  await expect(shown(page)).toHaveCount(2);
  shop.lose = "answer";
  await sendMessage(page, "one");
  await expect(page.getByRole("button", { name: t.retry })).toBeVisible();

  await page.clock.runFor(31_000);
  await expect(shown(page)).toHaveText([
    "one",
    "Answer to one",
    "one",
    "Answer to one",
  ]);
  await expect(page.getByRole("button", { name: t.retry })).toBeHidden();
  await expect(page.locator(".failed")).toHaveCount(0);
  expect(questions()).toEqual(["one", "one"]);
});

test("a message still being answered shows its answer when it is ready", async ({
  page,
}) => {
  await page.clock.install();
  const { shop, questions, finish } = await openShop(page);
  await openChat(page);
  shop.lose = "busy";
  await sendMessage(page, "one");
  await expect(page.getByRole("button", { name: t.retry })).toBeVisible();
  await expect(shown(page)).toHaveText(["one"]);

  finish();
  await page.clock.runFor(31_000);
  await expect(shown(page)).toHaveText(["one", "Answer to one"]);
  await expect(page.getByRole("button", { name: t.retry })).toBeHidden();
  await expect(page.locator(".failed")).toHaveCount(0);
  expect(questions()).toEqual(["one"]);
  expect(shop.chats).toBe(1);
});
