import { expect, test, type Locator, type Page } from "@playwright/test";

import { localized } from "../constants";
import {
  seedContactConversation,
  seedCustomerMessage,
  seedInboxQueue,
} from "../helpers/database";
import { tabTo } from "../helpers/keyboard";
import { translator } from "../helpers/translations";
import { postInbox, withWorkspace } from "../helpers/workspace";
import { MATRIX_LOCALES } from "../routes";

// #1058: a teammate sees who is waiting and has room to read and answer.

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

/** The loaded header or its skeleton, not the copy React streams in hidden. */
const threadHeader = (page: Page) =>
  page.locator("[data-inbox-root] section header").filter({ visible: true });

/** The part of the message area that is really on screen. */
const visibleMessageHeight = (page: Page) =>
  page.getByRole("log").evaluate((log) => {
    const box = log.getBoundingClientRect();
    return Math.min(box.bottom, innerHeight) - Math.max(box.top, 0);
  });

/** Presses ArrowDown and waits until the focus, a frame later, has moved. */
const nextItem = async (page: Page) => {
  await page.keyboard.press("ArrowDown");
  return page.evaluate(async () => {
    for (let frame = 0; frame < 3; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return document.activeElement?.textContent?.trim() ?? "";
  });
};

/** The items ArrowDown reaches in the open menu, once around. */
const walkMenu = async (page: Page) => {
  const names: string[] = [];
  for (let i = 0; i < 20; i++) {
    const name = await nextItem(page);
    if (names.includes(name)) break;
    names.push(name);
  }
  return names;
};

/** Moves to a menu item with the arrows and chooses it. */
const chooseItem = async (page: Page, name: string) => {
  const item = page
    .getByRole("menuitem", { name })
    .or(page.getByRole("menuitemcheckbox", { name }));
  for (let i = 0; i < 20; i++) {
    await nextItem(page);
    if (await item.evaluate((element) => element.matches(":focus"))) break;
  }
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
};

/** Moves the pointer over a row, again and again, until `done` holds. */
const whileMoving = async (
  page: Page,
  row: Locator,
  done: () => Promise<boolean>,
) => {
  let step = 0;
  await expect
    .poll(
      async () => {
        step += 1;
        // Past the picture, where the pointer finds the box that selects.
        await row.hover({ position: { x: 120 + (step % 2) * 20, y: 30 } });
        return done();
      },
      { timeout: 45_000, intervals: [500] },
    )
    .toBe(true);
};

/** A promise that `open` resolves. */
const gate = () => {
  let resolve: (() => void) | undefined;
  const opened = new Promise<void>((done) => {
    resolve = done;
  });
  return { opened, open: () => resolve?.() };
};

const newCustomer = (workspaceId: string, agentId: string) =>
  seedContactConversation({
    workspaceId,
    agentId,
    name: "Huda Customer",
    phone: "+966507654321",
    email: "huda@example.com",
  });

for (const { locale } of MATRIX_LOCALES) {
  test(`${locale}: messages take at least 60% of a phone screen`, async ({
    page,
  }) => {
    const t = translator(locale);
    await page.setViewportSize(PHONE);
    await withWorkspace(page, "room", async ({ id, agentId, routes }) => {
      const conversationId = await seedContactConversation({
        workspaceId: id,
        agentId,
        name: "سارة أحمد",
        phone: "+966501234567",
        email: "sara@example.com",
      });
      await postInbox(page, id, "labels", { name: "VIP", color: "success" });
      await page.goto(
        localized(routes.inbox.conversation(conversationId), locale),
      );
      await expect(
        page.getByRole("button", { name: t("inbox.composer.send") }),
      ).toBeVisible();
      const height = await visibleMessageHeight(page);
      test.info().annotations.push({
        type: "message area",
        description: `${locale} ${height}px`,
      });
      expect(height, `${locale} message area`).toBeGreaterThanOrEqual(
        PHONE.height * 0.6,
      );
    });
  });

  for (const viewport of [PHONE, DESKTOP]) {
    test(`${locale} ${viewport.width}px: every conversation action works from the keyboard`, async ({
      page,
    }) => {
      const t = translator(locale);
      const isPhone = viewport === PHONE;
      await page.setViewportSize(viewport);
      await withWorkspace(page, "actions", async ({ id, agentId, routes }) => {
        const { longest } = await seedInboxQueue({ workspaceId: id, agentId });
        await page.goto(localized(routes.inbox.conversation(longest), locale));
        const actions = page.getByRole("group", {
          name: t("inbox.actionsLabel"),
        });
        const button = (name: string) => actions.getByRole("button", { name });
        const menu = button(t("inbox.actions.more"));
        const inMenu = [
          t("inbox.actions.resumeAi"),
          t("inbox.actions.resolve"),
        ];

        // The conversation loads first; a cold server can take a while.
        await expect(button(t("inbox.actions.takeover"))).toBeVisible({
          timeout: 20_000,
        });
        await tabTo(page, button(t("inbox.actions.takeover")), {
          fromStart: true,
        });
        // One action beside the name; the others wait in the menu.
        for (const name of inMenu) await expect(button(name)).toHaveCount(0);
        if (!isPhone) {
          await tabTo(page, button(t("inbox.contact.toggle")));
        }
        await tabTo(page, menu);
        await page.keyboard.press("Enter");
        await expect(page.getByRole("menu")).toBeVisible();
        const items = await walkMenu(page);
        expect([...items].sort()).toEqual(
          [
            ...inMenu,
            ...(isPhone ? [t("inbox.contact.toggle")] : []),
            t("inbox.actions.assignMe"),
            t("inbox.pin"),
            t("inbox.priority"),
            t("inbox.labels.edit"),
            t("automation.macros.run"),
            t("inbox.rating.good"),
            t("inbox.rating.bad"),
          ].sort(),
        );

        // Rating stays in the open menu, and lets an admin save a test.
        await chooseItem(page, t("inbox.rating.good"));
        await expect(
          page.getByRole("menuitemcheckbox", { name: t("inbox.rating.good") }),
        ).toHaveAttribute("aria-checked", "true");
        await expect(
          page.getByRole("menuitem", { name: t("inbox.rating.saveCase") }),
        ).toBeVisible();
        await chooseItem(page, t("inbox.rating.saveCase"));
        const saveDialog = page.getByRole("dialog", {
          name: t("inbox.rating.saveTitle"),
        });
        await expect(saveDialog).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(saveDialog).toBeHidden();
        await expect(menu).toBeFocused();

        // Labels open under the menu button and give the focus back to it.
        await page.keyboard.press("Enter");
        await chooseItem(page, t("inbox.labels.edit"));
        const picker = page.getByRole("dialog", {
          name: t("inbox.labels.pickerTitle"),
        });
        await expect(picker).toBeVisible();
        // Tab goes round the picker, never to an unseen element behind it.
        const manage = picker.getByRole("button", {
          name: t("inbox.labels.manage"),
        });
        const close = picker.getByRole("button", {
          name: translator(locale, "common")("close"),
        });
        await expect(manage).toBeFocused();
        for (const [key, stop] of [
          ["Tab", close],
          ["Tab", manage],
          ["Shift+Tab", close],
          ["Shift+Tab", manage],
        ] as const) {
          await page.keyboard.press(key);
          await expect(stop).toBeFocused();
        }
        await page.keyboard.press("Escape");
        await expect(picker).toBeHidden();
        await expect(menu).toBeFocused();

        // Priority is a submenu, the current one marked.
        await page.keyboard.press("Enter");
        await chooseItem(page, t("inbox.priority"));
        await expect(page.getByRole("menu")).toHaveCount(2);
        await expect(
          page.getByRole("menuitemradio", { checked: true }),
        ).toHaveCount(1);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);

        // The macro list is a submenu.
        await page.keyboard.press("Enter");
        await chooseItem(page, t("automation.macros.run"));
        await expect(page.getByRole("menu")).toHaveCount(2);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);

        // The record: a sheet from the menu, or the column beside the thread.
        const record = isPhone
          ? page.getByRole("dialog", { name: t("inbox.contact.title") })
          : page.getByRole("complementary", { name: t("inbox.contact.title") });
        if (isPhone) {
          await menu.focus();
          await page.keyboard.press("Enter");
          await chooseItem(page, t("inbox.contact.toggle"));
        }
        const inRecord = (name: string) => record.getByRole("button", { name });
        await tabTo(page, inRecord(t("inbox.labels.edit")));
        // The rare actions are folded away until they are asked for.
        const otherActions = inRecord(t("inbox.details.more"));
        // Asked of the page itself: Playwright counts folded parts in WebKit.
        const folded = record.getByRole("button", {
          name: t("inbox.export.open"),
          includeHidden: true,
        });
        await expect
          .poll(() => folded.evaluate((node) => node.checkVisibility()))
          .toBe(false);
        await tabTo(page, otherActions);
        await page.keyboard.press("Enter");
        await expect(otherActions).toHaveAttribute("aria-expanded", "true");
        for (const name of [
          t("inbox.export.open"),
          t("inbox.tickets.merge"),
          t("inbox.tickets.newChild"),
          t("inbox.contact.erase.open"),
        ]) {
          await tabTo(page, inRecord(name));
        }
        if (isPhone) {
          await page.keyboard.press("Escape");
          await expect(record).toBeHidden();
          await expect(menu).toBeFocused();
        }

        // Composer: both audiences, the text, saved replies and send.
        await tabTo(
          page,
          page.getByRole("button", {
            name: t("inbox.composer.noteToggle"),
            exact: true,
          }),
          { fromStart: true },
        );
        await tabTo(
          page,
          page
            .getByLabel(t("inbox.composer.replyLabel"), { exact: true })
            .last(),
        );
        await page.keyboard.type("ok");
        await tabTo(
          page,
          page.getByRole("button", { name: t("inbox.canned.open") }),
        );
        await tabTo(
          page,
          page.getByRole("button", { name: t("inbox.composer.send") }),
        );
      });
    });
  }
}

// The whole job, with a refused send on the way.
test("take over, reply, hand back, close and reopen", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await withWorkspace(page, "flow", async ({ id, agentId, routes }) => {
    const t = translator("ar");
    await seedInboxQueue({ workspaceId: id, agentId });
    await page.goto(localized(routes.inbox.index, "ar"));
    const rows = page.getByRole("list", { name: t("inbox.listLabel") });
    await expect(rows.getByRole("link").first()).toContainText("سارة أحمد");
    await rows.getByRole("link").first().click();
    const actions = page.getByRole("group", { name: t("inbox.actionsLabel") });
    const choose = async (name: string) => {
      await actions
        .getByRole("button", { name: t("inbox.actions.more") })
        .click();
      await page.getByRole("menuitem", { name }).click();
    };
    await actions
      .getByRole("button", { name: t("inbox.actions.takeover") })
      .click();
    await expect(
      page.getByText(t("inbox.systemEvents.takeover")),
    ).toBeVisible();

    const box = page
      .getByLabel(t("inbox.composer.replyLabel"), { exact: true })
      .and(page.locator("textarea"));
    const send = page.getByRole("button", { name: t("inbox.composer.send") });
    const reply = ["طلبك في الطريق", "1", "2", "3", "4", "5"].join("\n");
    await box.fill(reply);
    // The connection drops: nothing typed is lost, and the next try works.
    await page.route("**/messages", (route) =>
      route.request().method() === "POST" ? route.abort() : route.continue(),
    );
    await send.click();
    await expect(page.getByText(t("inbox.errorGeneric")).first()).toBeVisible();
    // The message sits above the reply box, so the next try is never covered.
    const notice = page.locator('[data-slot="toast"]').first();
    for (const width of [PHONE.width, 1024, 1440]) {
      await page.setViewportSize({ width, height: PHONE.height });
      await expect
        .poll(
          async () => {
            const [above, below] = [
              await notice.boundingBox(),
              await box.boundingBox(),
            ];
            return above && below ? below.y - (above.y + above.height) : null;
          },
          { message: `${width}px: gap between the notice and the reply` },
        )
        .toBeGreaterThanOrEqual(0);
    }
    await page.setViewportSize(PHONE);
    await expect(box).toHaveValue(reply);
    await page.unroute("**/messages");
    await send.click();
    await expect(
      page.getByRole("log").getByText("طلبك في الطريق"),
    ).toBeVisible();
    await expect(box).toHaveValue("");

    await actions
      .getByRole("button", { name: t("inbox.actions.resumeAi") })
      .click();
    await expect(
      page.getByText(t("inbox.systemEvents.resumeAi")),
    ).toBeVisible();
    await choose(t("inbox.actions.resolve"));
    await expect(page.getByText(t("inbox.systemEvents.resolve"))).toBeVisible();
    await expect(
      actions.getByRole("button", { name: t("inbox.actions.reopen") }),
    ).toBeVisible();

    // The locked reply box has the same step in it, and goes on in the field.
    const locked = page.locator("form").filter({
      has: page.getByRole("button", { name: t("inbox.composer.replyLabel") }),
    });
    await locked
      .getByRole("button", { name: t("inbox.actions.reopen") })
      .click();
    await locked
      .getByRole("button", { name: t("inbox.actions.takeover") })
      .click();
    await expect(box).toBeFocused();
  });
});

/** Makes the header's words 10% wider, as another system's fonts can be. */
const widenText = (header: Locator) =>
  header.evaluate((element) => {
    const words = [...element.querySelectorAll<HTMLElement>("*")].filter(
      (child) =>
        [...child.childNodes].some(
          (node) =>
            node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
        ),
    );
    const sizes = words.map((word) => {
      const { fontSize, lineHeight } = getComputedStyle(word);
      return { fontSize: `${parseFloat(fontSize) * 1.1}px`, lineHeight };
    });
    for (const [index, word] of words.entries()) {
      Object.assign(word.style, sizes[index]);
    }
  });

/** The width left on the waiting state's line, which its time shares. */
const waitingRoom = (header: Locator) =>
  header.evaluate((element) => {
    const time = [...element.querySelectorAll("time")].find(
      (child) => child.getClientRects().length > 0,
    );
    const words = element.querySelector("h2")?.nextElementSibling;
    const state = words?.firstElementChild;
    if (!time || !words || !state) throw new Error("No waiting state");
    const copy = state.cloneNode(true) as HTMLElement;
    copy.style.cssText =
      "position:absolute;visibility:hidden;max-width:none;width:max-content";
    words.append(copy);
    const needed = copy.getBoundingClientRect().width;
    copy.remove();
    const line = words.getBoundingClientRect();
    const box = time.getBoundingClientRect();
    return {
      spare: Math.floor(line.width - needed),
      isTimeWhole: box.left >= line.left - 0.5 && box.right <= line.right + 0.5,
    };
  });

/** The least room the waiting state keeps, with wider text too. */
const MIN_SPARE = 16;

for (const { locale } of MATRIX_LOCALES) {
  test(`${locale}: the waiting state and its time have room at every width`, async ({
    page,
  }) => {
    await withWorkspace(page, "spare", async ({ id, agentId, routes }) => {
      const { longest } = await seedInboxQueue({ workspaceId: id, agentId });
      await page.goto(localized(routes.inbox.conversation(longest), locale));
      const header = threadHeader(page);
      await expect(header.locator("time").first()).toBeAttached({
        timeout: 20_000,
      });
      await page.evaluate(() => document.fonts.ready);
      for (const text of ["normal", "10% wider"]) {
        if (text !== "normal") await widenText(header);
        const spares: string[] = [];
        for (const width of [
          390, 640, 768, 1023, 1024, 1279, 1280, 1439, 1440, 1535, 1536, 1920,
        ]) {
          await page.setViewportSize({ width, height: 844 });
          await expect(header).toHaveCSS("height", "64px");
          const { spare, isTimeWhole } = await waitingRoom(header);
          spares.push(`${width}: ${spare}`);
          expect(isTimeWhole, `${text}, ${width}px: whole time`).toBe(true);
          expect
            .soft(spare, `${text}, ${width}px: spare width`)
            .toBeGreaterThanOrEqual(MIN_SPARE);
        }
        test.info().annotations.push({
          type: "spare width",
          description: `${locale}, ${text}: ${spares.join(", ")}`,
        });
      }
    });
  });
}

test("the header is one row at every width, with a very long name", async ({
  page,
}) => {
  await withWorkspace(page, "header", async ({ id, agentId, routes }) => {
    const { longName, longest } = await seedInboxQueue({
      workspaceId: id,
      agentId,
    });
    for (const conversationId of [longName, longest]) {
      await page.goto(localized(routes.inbox.conversation(conversationId)));
      const header = threadHeader(page);
      // The placeholder is one row too: measure the real header.
      await expect(header.getByRole("heading")).toBeVisible();
      for (const width of [320, 390, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(header).toHaveCSS("height", "64px");
        // The status and the time are read in full from 390 px.
        if (width >= 390 && conversationId === longest) {
          const words = header
            .getByText(/^Waiting( for a teammate)?$/)
            .filter({ visible: true });
          await expect(words).toHaveCount(1);
          const cut = await words.evaluateAll((elements) =>
            elements
              .map((word) => word.closest(".truncate") ?? word)
              .filter((line) => line.scrollWidth > line.clientWidth + 1)
              .map((line) => line.textContent),
          );
          expect({ width, cut }).toEqual({ width, cut: [] });
        }
        const { overflows, outside } = await header.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return {
            overflows: element.scrollWidth > element.clientWidth,
            outside: [...element.querySelectorAll("button, a, h2")]
              .map((child) => child.getBoundingClientRect())
              .filter(
                (child) =>
                  child.width > 0 &&
                  (child.left < box.left - 0.5 ||
                    child.right > box.right + 0.5 ||
                    child.bottom > box.bottom + 0.5),
              ).length,
          };
        });
        expect({ width, overflows, outside }).toEqual({
          width,
          overflows: false,
          outside: 0,
        });
      }
    }
  });
});

/** The facts under a row's preview that are cut short. */
const cutFacts = (row: Locator) =>
  row.evaluate((element) =>
    [...element.querySelectorAll(".truncate")]
      // The name and the preview come first; those may end in "…".
      .slice(2)
      .filter((word) => word.scrollWidth > word.clientWidth)
      .map((word) => word.textContent),
  );

for (const { locale } of MATRIX_LOCALES) {
  test(`${locale}: a row shows each fact whole, the most pressing first`, async ({
    page,
  }) => {
    const t = translator(locale);
    await withWorkspace(page, "facts", async ({ id, agentId, routes }) => {
      const { longest } = await seedInboxQueue({ workspaceId: id, agentId });
      const inbox = `/api/organizations/${id}/inbox`;
      await postInbox(page, id, "labels", {
        name: "Repeat complaint",
        color: "warning",
      });
      const found = await page.request.get(`${inbox}/labels`);
      const { labels } = (await found.json()) as { labels: { id: string }[] };
      await postInbox(
        page,
        id,
        `conversations/${longest}/labels`,
        { labelId: labels[0]!.id },
        200,
      );
      const urgent = await page.request.patch(
        `${inbox}/conversations/${longest}`,
        {
          data: { priority: "urgent" },
          headers: { origin: new URL(page.url()).origin },
        },
      );
      expect(urgent.status()).toBe(200);

      await page.goto(localized(routes.inbox.index, locale));
      const row = page.locator(`[data-conversation-id="${longest}"]`);
      const label = row.locator('[data-slot="badge"]');
      await expect(label).toHaveText("Repeat complaint", { timeout: 20_000 });
      for (const width of [320, 390, 1024, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(
          row
            .getByText(t("inbox.handling.waitingShort"), { exact: true })
            .first(),
        ).toBeInViewport();
        await expect(
          row.getByText(t("inbox.sla.priorities.urgent")),
        ).toBeInViewport();
        expect({ width, cut: await cutFacts(row) }).toEqual({ width, cut: [] });
      }
      // Large text on a phone leaves nothing out.
      await page.setViewportSize(PHONE);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "150%";
      });
      await expect(label).toBeInViewport();
    });
  });
}

test("the day of the messages stays in sight", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await withWorkspace(page, "day", async ({ id, agentId, routes }) => {
    const { longest } = await seedInboxQueue({ workspaceId: id, agentId });
    await page.goto(localized(routes.inbox.conversation(longest)));
    const log = page.getByRole("log");
    const first = log.getByText("السلام عليكم، كم رسوم التوصيل لجدة؟");
    const day = log.getByText(/^(Today|Yesterday)$/);
    await expect(log.getByText("order #4821 please")).toBeInViewport();
    await expect(first).not.toBeInViewport();
    await expect(day.last()).toBeInViewport();
    await first.scrollIntoViewIfNeeded();
    await expect(first).toBeInViewport();
    await expect(day.first()).toBeInViewport();
  });
});

test("the open conversation keeps its row when it leaves the list", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(DESKTOP);
  await withWorkspace(page, "kept", async ({ id, agentId, routes }) => {
    const { waiting } = await seedInboxQueue({ workspaceId: id, agentId });
    await page.goto(localized(routes.inbox.conversation(waiting)));
    const rows = page
      .getByRole("list", { name: "Conversations" })
      .getByRole("link");
    await expect(rows).toHaveCount(4, { timeout: 20_000 });
    await expect(rows.nth(1)).toContainText("Omar Khaled");
    await threadHeader(page)
      .getByRole("button", { name: "More actions" })
      .click();
    await page.getByRole("menuitem", { name: "Resolve" }).click();

    // Where it was, and it says why it is no longer part of the list.
    const omar = page.locator(`[data-conversation-id="${waiting}"]`);
    await expect(omar).toContainText("Resolved", { timeout: 40_000 });
    await expect(omar).not.toContainText("Waiting for a teammate");
    await expect(omar).toHaveAttribute("aria-current", "page");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(1)).toContainText("Omar Khaled");
    // Nothing done to the whole list reaches it.
    await expect(
      page.getByRole("checkbox", { name: /Omar Khaled/ }),
    ).toHaveCount(0);

    await rows.filter({ hasText: "Lina Haddad" }).click();
    await threadHeader(page).hover();
    await expect(omar).toHaveCount(0, { timeout: 40_000 });
    await expect(rows).toHaveCount(3);
  });
});

test("an AI answer shows its stored sources, and no label without one", async ({
  page,
}) => {
  await withWorkspace(page, "sources", async ({ id, agentId, routes }) => {
    const { longest } = await seedInboxQueue({ workspaceId: id, agentId });
    await page.goto(localized(routes.inbox.conversation(longest)));
    const log = page.getByRole("log");
    const passage = log.getByRole("button", {
      name: "Source 1: سياسة التوصيل",
    });
    await expect(passage).toBeVisible();
    await passage.click();
    await expect(passage).toHaveAttribute("aria-pressed", "true");
    await expect(log.getByRole("blockquote")).toContainText(
      "التوصيل مجاني للطلبات فوق 200 ريال.",
    );
    await log.getByRole("button", { name: "Source 1: Delivery areas" }).click();
    await expect(
      log.getByRole("link", { name: "https://example.com/delivery" }),
    ).toHaveAttribute("rel", "noopener noreferrer");
    // Three answers, one without a source: no pill and no label (BRAND 4.2).
    await expect(log.getByRole("button", { name: /^Source \d/ })).toHaveCount(
      2,
    );
    await expect(log.getByText(/no source/i)).toHaveCount(0);
  });
});

test("waiting customers come first, and no row moves under the pointer", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(DESKTOP);
  await withWorkspace(page, "queue", async ({ id, agentId, routes }) => {
    const { waiting, longName } = await seedInboxQueue({
      workspaceId: id,
      agentId,
    });
    await page.goto(localized(routes.inbox.index));
    const list = page.getByRole("list", { name: "Conversations" });
    const names = () =>
      list
        .getByRole("link")
        .evaluateAll((links) =>
          links.map((link) => link.dataset.conversationName?.split(" ")[0]),
        );
    const before = ["سارة", "Omar", "Lina", "مؤسسة"];
    await expect.poll(names).toEqual(before);

    const third = list.getByRole("link").nth(2);
    await third.hover();
    await seedCustomerMessage(waiting, "Are you there?");
    await seedCustomerMessage(longName, "أي تحديث؟");
    const update = page.getByRole("button", { name: "Update the order" });
    await whileMoving(page, third, () => update.isVisible());
    // New text shows at once; the places wait.
    await expect(list.getByText("Are you there?")).toBeVisible();
    expect(await names()).toEqual(before);

    await update.click();
    await expect.poll(names).toEqual(["سارة", "Omar", "مؤسسة", "Lina"]);
    await expect(update).toHaveCount(0);
    await expect(list.getByRole("link").first()).toBeFocused();
  });
});

// What a teammate leaves behind must not hide who waits: the pointer on the
// row they clicked, or the focus on the row they reached with the keyboard.
for (const left of ["pointer", "resting mouse", "keyboard focus"] as const) {
  test(`a new waiting customer shows with the ${left} left on a row`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(DESKTOP);
    await withWorkspace(page, "reading", async ({ id, agentId, routes }) => {
      await seedInboxQueue({ workspaceId: id, agentId });
      await page.goto(localized(routes.inbox.index));
      const rows = page
        .getByRole("list", { name: "Conversations" })
        .getByRole("link");
      await expect(rows).toHaveCount(4, { timeout: 20_000 });
      if (left === "pointer") {
        await rows.nth(2).click();
        await expect(page.getByRole("log")).toBeVisible();
      } else if (left === "resting mouse") {
        await rows.nth(2).hover();
      } else {
        await rows.nth(1).focus();
        await page.keyboard.press("ArrowDown");
        await expect(rows.nth(2)).toBeFocused();
      }
      const kept = await rows.nth(2).getAttribute("data-conversation-id");
      await newCustomer(id, agentId);
      await expect(rows).toHaveCount(5, { timeout: 40_000 });
      // The newest of the three waiting.
      await expect(rows.nth(2)).toContainText("Huda Customer");
      await expect(
        page.getByRole("button", { name: "Update the order" }),
      ).toHaveCount(0);
      if (left === "keyboard focus") {
        await expect(
          page.locator(`[data-conversation-id="${kept}"]`),
        ).toBeFocused();
      }
    });
  });
}

test.describe("a refresh between press and release", () => {
  test.use({ hasTouch: true });

  for (const pointer of ["finger", "rested mouse"] as const) {
    test(`opens the row the ${pointer} pressed`, async ({
      page,
      context,
      browserName,
    }) => {
      test.skip(
        pointer === "finger" && browserName !== "chromium",
        "Only Chromium can hold a real finger down (CDP); Playwright's own touchscreen can only tap.",
      );
      test.setTimeout(120_000);
      await page.setViewportSize(DESKTOP);
      await withWorkspace(page, "press", async ({ id, agentId, routes }) => {
        await seedInboxQueue({ workspaceId: id, agentId });
        await page.goto(localized(routes.inbox.index));
        const list = page.getByRole("list", { name: "Conversations" });
        const rows = list.getByRole("link");
        await expect(rows).toHaveCount(4, { timeout: 20_000 });
        const pressed = rows.filter({ hasText: "Lina Haddad" });
        const pressedId = await pressed.getAttribute("data-conversation-id");
        const { x, y, width, height } = (await pressed.boundingBox())!;
        const point = { x: x + width / 2, y: y + height / 2 };
        if (pointer === "rested mouse") {
          await page.mouse.move(point.x, point.y);
          // Longer than rows keep their place after the last move.
          await page.waitForTimeout(6000);
        }

        // The next refresh has a new waiting customer; it lands on demand.
        await newCustomer(id, agentId);
        const arrival = gate();
        const answer = gate();
        await page.route(/\/inbox\/conversations\?/, async (route) => {
          const response = await route.fetch();
          arrival.open();
          await answer.opened;
          await route.fulfill({ response });
        });
        await arrival.opened;

        const touch =
          pointer === "finger" ? await context.newCDPSession(page) : null;
        if (touch) {
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchStart",
            touchPoints: [point],
          });
        } else {
          await page.mouse.down();
        }
        answer.open();
        await expect(
          rows
            .filter({ hasText: "Huda Customer" })
            .or(page.getByRole("button", { name: /^A customer is waiting/ })),
        ).toBeVisible();
        if (touch) {
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            touchPoints: [],
          });
        } else {
          await page.mouse.up();
        }
        await expect(page).toHaveURL(new RegExp(`${pressedId}$`), {
          timeout: 20_000,
        });
        await page.unrouteAll({ behavior: "ignoreErrors" });
      });
    });
  }
});

test("the keyboard focus moves on when its row leaves the list", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(DESKTOP);
  await withWorkspace(page, "focus", async ({ id, agentId, routes }) => {
    const { waiting } = await seedInboxQueue({ workspaceId: id, agentId });
    await page.goto(localized(routes.inbox.index));
    const rows = page
      .getByRole("list", { name: "Conversations" })
      .getByRole("link");
    await expect(rows).toHaveCount(4, { timeout: 20_000 });
    await rows.first().focus();
    await page.keyboard.press("ArrowDown");
    await expect(
      page.locator(`[data-conversation-id="${waiting}"]`),
    ).toBeFocused();
    await postInbox(page, id, `conversations/${waiting}/resolve`, {}, 200);
    await expect(rows).toHaveCount(3, { timeout: 40_000 });
    await expect(rows.filter({ hasText: "Lina Haddad" })).toBeFocused();
  });
});

test("while rows keep their place, the list says who waits and who left", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize(DESKTOP);
  await withWorkspace(page, "held", async ({ id, agentId, routes }) => {
    const { waiting } = await seedInboxQueue({ workspaceId: id, agentId });
    await page.goto(localized(routes.inbox.index));
    const rows = page
      .getByRole("list", { name: "Conversations" })
      .getByRole("link");
    await expect(rows).toHaveCount(4, { timeout: 20_000 });
    const omar = page.locator(`[data-conversation-id="${waiting}"]`);
    await expect(omar).toContainText("Waiting for a teammate");
    const first = await rows.first().boundingBox();

    await postInbox(page, id, `conversations/${waiting}/resolve`, {}, 200);
    await newCustomer(id, agentId);
    const notice = page.getByRole("button", { name: /^A customer is waiting/ });
    await whileMoving(page, rows.nth(2), () => notice.isVisible());
    // No row moved, and the closed conversation does not claim to wait.
    expect(await rows.first().boundingBox()).toEqual(first);
    await expect(omar).toContainText("Moved from here");
    await expect(omar).not.toContainText("Waiting for a teammate");
    // The notice covers no row.
    const box = (await notice.boundingBox())!;
    for (const row of await rows.all()) {
      const { y, height } = (await row.boundingBox())!;
      expect(box.y >= y + height || box.y + box.height <= y).toBe(true);
    }

    await notice.click();
    await expect(rows.nth(1)).toContainText("Huda Customer");
    await expect(rows.first()).toBeFocused();
    await expect(omar).toHaveCount(0);
  });
});

for (const { state, status } of [
  { state: "still loading", status: 0 },
  { state: "a server error", status: 500 },
  { state: "not found", status: 404 },
  { state: "no permission", status: 403 },
]) {
  test(`a phone has a way back from a conversation: ${state}`, async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await withWorkspace(page, "back", async ({ id, agentId, routes }) => {
      const { longest } = await seedInboxQueue({ workspaceId: id, agentId });
      await page.route(`**/inbox/conversations/${longest}`, (route) =>
        status === 0
          ? undefined
          : route.fulfill({ status, json: { code: "error", message: "x" } }),
      );
      await page.goto(localized(routes.inbox.conversation(longest)), {
        waitUntil: "commit",
      });
      if (status > 0) {
        await expect(
          page.getByText(
            translator("en")(
              status === 500
                ? "inbox.thread.error"
                : "inbox.thread.notFoundTitle",
            ),
          ),
        ).toBeVisible({ timeout: 30_000 });
      }
      const back = page
        .getByRole("banner")
        .or(page.locator("[data-inbox-root] header"))
        .getByRole("link", { name: translator("en")("inbox.back") });
      await expect(back).toBeVisible({ timeout: 20_000 });
      await back.click();
      await expect(
        page.getByRole("list", { name: "Conversations" }).getByRole("link"),
      ).toHaveCount(4);
      await page.unrouteAll({ behavior: "ignoreErrors" });
    });
  });
}

for (const { locale } of MATRIX_LOCALES) {
  test(`${locale}: large text keeps the name and both reply modes on a phone`, async ({
    page,
  }) => {
    const t = translator(locale);
    await page.setViewportSize(PHONE);
    await withWorkspace(page, "text", async ({ id, agentId, routes }) => {
      const { longest, longName } = await seedInboxQueue({
        workspaceId: id,
        agentId,
      });
      for (const conversationId of [longest, longName]) {
        await page.goto(
          localized(routes.inbox.conversation(conversationId), locale),
        );
        const header = threadHeader(page);
        await expect(header).toBeVisible();
        for (const percent of [150, 200]) {
          await page.evaluate((size) => {
            document.documentElement.style.fontSize = `${size}%`;
          }, percent);
          const parts = {
            name: header.getByRole("heading"),
            reply: page.getByRole("button", {
              name: t("inbox.composer.replyLabel"),
              exact: true,
            }),
            note: page.getByRole("button", {
              name: t("inbox.composer.noteToggle"),
              exact: true,
            }),
            menu: header.getByRole("button", { name: t("inbox.actions.more") }),
          };
          for (const [part, locator] of Object.entries(parts)) {
            const box = (await locator.boundingBox())!;
            const label = `${percent}% ${part}`;
            expect(box.x, label).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width, label).toBeLessThanOrEqual(PHONE.width);
            if (part === "name") {
              expect(box.width, label).toBeGreaterThan(100);
            }
          }
          // Messages stay readable, and the whole reply box can be reached.
          const log = (await page.getByRole("log").boundingBox())!;
          expect(log.height, `${percent}% messages`).toBeGreaterThan(150);
          const send = page.getByRole("button", {
            name: t("inbox.composer.send"),
          });
          await send.scrollIntoViewIfNeeded();
          await expect(send).toBeInViewport({ ratio: 1 });
        }
      }
    });
  });
}

const MINUTE = 60_000;
/** Short and long labels, singular and plural, in both languages. */
const WAITING_TIMES = [1, 2, 11, 47, 2 * 60, 23 * 60];

for (const { locale } of MATRIX_LOCALES) {
  test(`${locale}: the waiting time never squeezes the name on a phone (#1183)`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await withWorkspace(page, "wait", async ({ id, agentId, routes }) => {
      const { longest } = await seedInboxQueue({ workspaceId: id, agentId });
      const time = threadHeader(page).locator("time").filter({ visible: true });
      await page.setViewportSize(PHONE);
      await page.clock.install();
      await page.goto(localized(routes.inbox.conversation(longest), locale));
      const since = Date.parse((await time.getAttribute("datetime"))!);
      for (const minutes of WAITING_TIMES) {
        // The label's width depends on the time, so the test sets the clock.
        // The header reads it again once a minute.
        await page.clock.setSystemTime(since + (minutes - 1) * MINUTE);
        await page.clock.fastForward(MINUTE);
        await expect(time).toHaveText(
          new Intl.RelativeTimeFormat(`${locale}-u-nu-latn`, {
            numeric: "auto",
            style: "narrow",
          }).format(
            minutes < 60 ? -minutes : -minutes / 60,
            minutes < 60 ? "minute" : "hour",
          ),
        );
        for (const width of [320, PHONE.width]) {
          await page.setViewportSize({ ...PHONE, width });
          for (const percent of [100, 150, 200]) {
            await page.evaluate((size) => {
              document.documentElement.style.fontSize = `${size}%`;
            }, percent);
            // A short name shows in full, a longer one keeps at least 100 px.
            await expect
              .poll(
                () =>
                  threadHeader(page)
                    .getByRole("heading")
                    .evaluate(
                      (name) =>
                        name.getBoundingClientRect().width -
                        Math.min(100, name.scrollWidth),
                    ),
                { message: `${minutes} min, ${width} px, ${percent}%` },
              )
              .toBeGreaterThan(-1);
          }
        }
      }
    });
  });
}

test("offline, the notice leaves the conversation's controls free", async ({
  page,
  context,
}) => {
  await page.setViewportSize(PHONE);
  await withWorkspace(page, "offline", async ({ id, agentId, routes }) => {
    const t = translator("en");
    const { longest } = await seedInboxQueue({ workspaceId: id, agentId });
    await page.goto(localized(routes.inbox.conversation(longest)));
    const header = threadHeader(page);
    await expect(header).toBeVisible();
    // The bar also shows while the conversation loads: going offline then
    // leaves the load error, without a composer.
    const send = page.getByRole("button", { name: t("inbox.composer.send") });
    await expect(send).toBeVisible();
    try {
      await context.setOffline(true);
      const notice = page.getByText(
        translator("en", "common")("offline.banner"),
      );
      await expect(notice).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(async () => {
          const [above, below] = [
            await notice.boundingBox(),
            await header.boundingBox(),
          ];
          return above && below ? below.y - (above.y + above.height) : null;
        })
        .toBeGreaterThanOrEqual(0);
      const box = (await send.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height);
    } finally {
      await context.setOffline(false);
    }
    await expect(header).toHaveCSS("height", "64px");
  });
});

test("a reply the server refuses stays in the box, with the reason", async ({
  page,
}) => {
  await withWorkspace(page, "refused", async ({ id, agentId, routes }) => {
    const { longest } = await seedInboxQueue({ workspaceId: id, agentId });
    await page.goto(localized(routes.inbox.conversation(longest)));
    await page.route("**/messages", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 403, json: { code: "error.forbidden" } })
        : route.continue(),
    );
    const box = page
      .getByLabel("Reply to customer", { exact: true })
      .and(page.locator("textarea"));
    await box.fill("On its way");
    await page.getByRole("button", { name: "Send reply" }).click();
    await expect(page.locator('[data-slot="toast"]')).toContainText(
      translator("en")("inbox.errorForbidden"),
    );
    await expect(box).toHaveValue("On its way");
  });
});

test("an empty waiting view says when customers appear there", async ({
  page,
}) => {
  await withWorkspace(page, "empty", async ({ routes }) => {
    await page.goto(localized(routes.inbox.index));
    const views = page.getByRole("button", { name: /^Conversation views/ });
    await views.click();
    await page.getByRole("menuitemradio", { name: /^Waiting/ }).click();
    // Once the counts are in, a new workspace still reads the view's own text.
    await expect(views).toContainText("0");
    await expect(page.getByText("Nothing waiting for you")).toBeVisible();
  });
});
