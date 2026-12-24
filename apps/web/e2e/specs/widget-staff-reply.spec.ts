import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { STRINGS } from "../../widget/src/i18n";
import {
  CORS,
  SITE,
  sendMessage,
  stubSiteAndApi,
} from "../helpers/widget-stub";

import type { Page } from "@playwright/test";

/**
 * Issue #1025: a visitor who closed the chat sees that a person answered.
 * The built widget.js against a stubbed API that keeps the conversation's
 * status and staff replies.
 */
const ANSWER = "Hello, this is Sara from the store.";

async function stubConversation(page: Page, lang: "ar" | "en" = "en") {
  const server = {
    status: "active",
    /** Staff replies not loaded by the visitor yet. */
    unseen: 0,
    counts: 0,
    /** Query strings of the full reads. */
    reads: [] as string[],
  };
  const replies: string[] = [];
  await stubSiteAndApi(page, {
    preChat: false,
    lang,
    onRead: async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/escalate")) {
        server.status = "waiting";
        await route.fulfill({ headers: CORS, json: { status: "waiting" } });
        return true;
      }
      if (url.pathname.endsWith("/unread")) {
        server.counts += 1;
        await route.fulfill({
          headers: CORS,
          json: { status: server.status, unread: server.unseen },
        });
        return true;
      }
      if (!url.pathname.endsWith("/messages")) return false;
      server.reads.push(url.search);
      if (url.searchParams.get("seen") !== "0") server.unseen = 0;
      await route.fulfill({
        headers: CORS,
        json: {
          status: server.status,
          messages: [
            { id: "m1", senderType: "visitor", content: "hello" },
            { id: "m2", senderType: "agent", content: "Hi", replyTo: "m1" },
            ...replies.map((content, i) => ({
              id: `s${i}`,
              senderType: "human",
              content,
            })),
          ],
        },
      });
      return true;
    },
  });
  return {
    server,
    staffReply: () => {
      server.status = "human_handling";
      server.unseen += 1;
      replies.push(ANSWER);
    },
  };
}

const tick = async (page: Page, ms: number) => {
  // In steps, so each poll's answer lands before the next timer.
  for (let passed = 0; passed < ms; passed += 5000) {
    await page.clock.runFor(5000);
  }
};

for (const lang of ["ar", "en"] as const) {
  test(`ask for a person, close, staff reply: the launcher is marked (${lang})`, async ({
    page,
  }) => {
    const t = STRINGS[lang];
    const { server, staffReply } = await stubConversation(page, lang);
    await page.goto(SITE);
    await page.getByRole("button", { name: t.open }).click();
    await sendMessage(page, "hello");
    await page.getByRole("button", { name: t.human }).click();
    await expect(page.getByText(t.waiting)).toBeVisible();
    await page.keyboard.press("Escape");

    const closed = page.getByRole("button", { name: t.open, exact: true });
    await expect(closed).toBeVisible();
    const readsBefore = server.reads.length;
    staffReply();

    const marked = page.getByRole("button", {
      name: `${t.open}. ${t.unread}: ${new Intl.NumberFormat(lang).format(1)}`,
      exact: true,
    });
    await expect(marked).toBeVisible({ timeout: 20_000 });
    // Seen without colour too: a number on the button.
    await expect(marked.locator(".new")).toBeVisible();
    await expect(marked.locator(".new")).toHaveText(/^[1١]$/);
    const axe = await new AxeBuilder({ page })
      .include("#baynun-widget-root")
      .analyze();
    expect(axe.violations.map(({ id }) => id)).toEqual([]);
    // The closed chat never loaded the reply, so it is still not seen.
    expect(server.reads).toHaveLength(readsBefore);
    expect(server.unseen).toBe(1);

    await marked.click();
    await expect(
      page.getByRole("region", { name: t.log }).getByText(ANSWER),
    ).toBeVisible();
    expect(server.unseen).toBe(0);
    await page.keyboard.press("Escape");
    await expect(closed).toBeVisible();
    await expect(closed.locator(".new")).toBeHidden();
  });
}

test("the mark shows on the site's next page, before the chat is opened", async ({
  page,
}) => {
  const { server, staffReply } = await stubConversation(page);
  await page.goto(SITE);
  await page.getByRole("button", { name: "Open chat" }).click();
  await sendMessage(page, "hello");
  await expect.poll(() => server.reads.length).toBeGreaterThan(0);
  staffReply();
  server.unseen = 1;
  await page.goto(SITE);
  await expect(
    page.getByRole("button", { name: STRINGS.en.unread }),
  ).toBeVisible({ timeout: 20_000 });

  // The site's user logs out: the mark was not theirs to see.
  await page.evaluate(() => {
    const win = window as { BaynunWidget?: { reset: () => void } };
    win.BaynunWidget?.reset();
  });
  await expect(
    page.getByRole("button", { name: "Open chat", exact: true }),
  ).toBeVisible();
});

test("a closed chat asks once when the AI answers, and backs off while a person is awaited", async ({
  page,
}) => {
  const { server } = await stubConversation(page);
  await page.clock.install();
  await page.goto(SITE);
  await page.clock.runFor(3000);
  // A visitor who never chatted costs nothing.
  await tick(page, 60_000);
  expect(server.counts).toBe(0);

  await page.getByRole("button", { name: "Open chat" }).click();
  await sendMessage(page, "hello");
  await expect(
    page.getByRole("button", { name: "Talk to a person" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await tick(page, 10 * 60_000);
  expect(server.counts).toBe(1);

  server.status = "waiting";
  server.counts = 0;
  await page.getByRole("button", { name: "Open chat" }).click();
  await page.keyboard.press("Escape");
  await tick(page, 10 * 60_000);
  // 5 s growing to one a minute: far below the 120 of a fixed 5 s.
  expect(server.counts).toBeGreaterThan(8);
  expect(server.counts).toBeLessThan(20);

  // A hidden tab asks nothing.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  server.counts = 0;
  await tick(page, 5 * 60_000);
  expect(server.counts).toBe(0);
});
