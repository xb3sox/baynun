import { expect, test, type Browser, type Page } from "@playwright/test";

import { localized } from "../constants";
import { consentCard, overlaps, walkBehindCard } from "../helpers/consent-card";
import { removeDemoBot, seedReadyDemoBot } from "../helpers/database";
import { translator } from "../helpers/translations";
import { withWorkspace, type E2eWorkspace } from "../helpers/workspace";

/**
 * First-visit consent card on the hosted chat link (#1052): a customer can
 * type at once, so the card stays off the message box, the button that asks
 * for a person and the email field it opens.
 */
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  // Small phones, and a phone on its side.
  { width: 320, height: 568 },
  { width: 844, height: 390 },
] as const;

const REQUIRED = { enabled: true, required: true };

/** Long enough to reach under the card on a phone. */
const PROMPTS = [
  "What are your opening hours?",
  "Can I book an appointment for tomorrow?",
  "Which payment methods do you accept?",
  "Where is the closest branch?",
];

const configureAndPublish = async (
  page: Page,
  workspace: E2eWorkspace,
  settings: Record<string, unknown>,
) => {
  const headers = { origin: new URL(page.url()).origin };
  const agent = `/api/organizations/${workspace.id}/agents/${workspace.agentId}`;
  const saved = await page.request.patch(agent, { data: settings, headers });
  expect(saved.ok(), await saved.text()).toBe(true);
  const published = await page.request.post(`${agent}/releases`, {
    data: {},
    headers,
  });
  expect(published.ok(), await published.text()).toBe(true);
};

/** Signed out, first visit: the card is open and nothing is saved. */
const asVisitor = async (
  browser: Browser,
  run: (visitor: Page) => Promise<void>,
) => {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
  });
  try {
    await run(await context.newPage());
  } finally {
    await context.close();
  }
};

for (const locale of ["ar", "en"] as const) {
  const t = translator(locale);

  test(`${locale}: the consent card stays off the hosted chat`, async ({
    page,
    browser,
    browserName,
  }) => {
    test.setTimeout(240_000);
    await withWorkspace(page, "consent", async (workspace) => {
      await configureAndPublish(page, workspace, { suggestedPrompts: PROMPTS });
      const path = `/chat/${workspace.slug}/${workspace.agentSlug}`;
      await asVisitor(browser, async (visitor) => {
        const card = consentCard(visitor);
        const box = visitor.getByRole("textbox", {
          name: t("agents.hostedMessageLabel"),
        });
        const askForPerson = visitor.getByRole("button", {
          name: t("agents.talkToHuman"),
        });
        const email = visitor.getByRole("textbox", {
          name: t("agents.hostedEmailLabel"),
        });
        for (const viewport of VIEWPORTS) {
          await test.step(`${locale} ${viewport.width}px chat`, async () => {
            await visitor.setViewportSize(viewport);
            await visitor.goto(localized(path, locale));
            await expect(card).toBeVisible();
            expect.soft(await overlaps(card, box)).toBe(false);
            expect.soft(await overlaps(card, askForPerson)).toBe(false);
            // Nothing else is over them either: a real click lands. (A click
            // before hydration does nothing, so it is tried again.)
            await box.click({ trial: true, timeout: 5_000 });
            await expect(async () => {
              if (await email.isHidden()) {
                await askForPerson.click({ timeout: 5_000 });
              }
              await expect(email).toBeVisible({ timeout: 1_000 });
            }).toPass({ timeout: 15_000 });
            expect.soft(await overlaps(card, email)).toBe(false);
            await email.click({ trial: true, timeout: 5_000 });
          });
        }
        // Tab does not reach buttons in WebKit unless the OS setting is on.
        if (browserName !== "webkit") {
          await test.step(`${locale} phone keyboard walk`, async () => {
            await visitor.setViewportSize({ width: 390, height: 664 });
            await visitor.goto(localized(path, locale));
            const { hidden, stops } = await walkBehindCard(visitor);
            expect(stops).toBeGreaterThan(PROMPTS.length);
            expect.soft(hidden).toEqual([]);
          });
        }
        // Last: the saved conversation replaces the suggestions.
        for (const viewport of [VIEWPORTS[0], VIEWPORTS[1], VIEWPORTS[4]]) {
          await test.step(`${locale} ${viewport.width}px sent message`, async () => {
            await visitor.setViewportSize(viewport);
            await visitor.goto(localized(path, locale));
            await expect(card).toBeVisible();
            await box.fill(`${locale} ${viewport.width}`);
            await box.press("Enter");
            const sent = visitor.getByText(`${locale} ${viewport.width}`, {
              exact: true,
            });
            await expect(sent.first()).toBeVisible();
            await expect
              .soft(async () =>
                expect(await overlaps(card, sent.first())).toBe(false),
              )
              .toPass({ timeout: 5_000 });
          });
        }
      });
    });
  });

  test(`${locale}: the consent card stays off the pre-chat form`, async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);
    await withWorkspace(page, "consent-form", async (workspace) => {
      await configureAndPublish(page, workspace, {
        preChatForm: {
          enabled: true,
          fields: { name: REQUIRED, email: REQUIRED, phone: REQUIRED },
        },
      });
      const path = `/chat/${workspace.slug}/${workspace.agentSlug}`;
      await asVisitor(browser, async (visitor) => {
        const card = consentCard(visitor);
        const email = visitor.locator("#hosted-prechat-email");
        const start = visitor.getByRole("button", {
          name: t("agents.preChat.start"),
        });
        for (const viewport of VIEWPORTS) {
          await test.step(`${locale} ${viewport.width}px pre-chat form`, async () => {
            await visitor.setViewportSize(viewport);
            await visitor.goto(localized(path, locale));
            await expect(card).toBeVisible();
            expect.soft(await overlaps(card, email)).toBe(false);
            expect.soft(await overlaps(card, start)).toBe(false);
          });
        }
      });
    });
  });
}

test("the consent card waits for the hosted chat to load", async ({
  page,
  browser,
}) => {
  await withWorkspace(page, "consent-load", async (workspace) => {
    // React sends a small chat whole. With starter questions the page is well
    // over its limit (12.8 kB), so the loading shape comes first.
    await configureAndPublish(page, workspace, { suggestedPrompts: PROMPTS });
    const path = `/chat/${workspace.slug}/${workspace.agentSlug}`;
    await asVisitor(browser, async (visitor) => {
      await visitor.setViewportSize(VIEWPORTS[0]);
      await visitor.goto(localized(path, "en"));
      const card = consentCard(visitor);
      await expect(card).toBeVisible();
      const settled = (await card.boundingBox())?.y;

      // The server sends a loading shape and swaps the chat in just after, so
      // the card can mount in between (#1164). Put that moment back with the
      // shape the server really sent.
      const main = await visitor.locator("main").elementHandle();
      if (!main) throw new Error("no chat page");
      const chat = await main.evaluateHandle(async (element) => {
        const response = await fetch(window.location.href);
        const sent = new DOMParser().parseFromString(
          await response.text(),
          "text/html",
        );
        const shape = sent.querySelector("main > div");
        const current = element.querySelector(":scope > div");
        if (!shape || !current) throw new Error("no loading shape or chat");
        if (shape.querySelector('[data-slot="hosted-chat-body"]')) {
          throw new Error("the server sent the chat without a loading shape");
        }
        current.replaceWith(document.adoptNode(shape));
        return current;
      });
      await expect(card).toBeHidden();

      await main.evaluate((element, current) => {
        element.querySelector(":scope > div")?.replaceWith(current);
      }, chat);
      await expect(card).toBeVisible();
      expect((await card.boundingBox())?.y).toBe(settled);
    });
  });
});

test("the consent card hides no focused control on the demo page", async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === "webkit", "Tab does not reach links in WebKit");
  test.setTimeout(120_000);
  const token = await seedReadyDemoBot();
  try {
    await asVisitor(browser, async (visitor) => {
      for (const viewport of [VIEWPORTS[0], VIEWPORTS[1], VIEWPORTS[4]]) {
        await visitor.setViewportSize(viewport);
        await visitor.goto(localized(`/demo/${token}`, "ar"));
        const { hidden, stops } = await walkBehindCard(visitor);
        expect(stops).toBeGreaterThan(2);
        expect.soft(hidden, `${viewport.width}px`).toEqual([]);
      }
    });
  } finally {
    await removeDemoBot(token);
  }
});
