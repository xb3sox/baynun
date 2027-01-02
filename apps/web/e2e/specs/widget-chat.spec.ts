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
