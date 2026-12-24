import { expect, test, type Page } from "@playwright/test";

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
        const inline = [
          t("inbox.actions.resumeAi"),
          t("inbox.actions.resolve"),
        ];

        await tabTo(page, button(t("inbox.actions.takeover")), {
          fromStart: true,
        });
        if (!isPhone) {
          for (const name of inline) await tabTo(page, button(name));
          await tabTo(page, button(t("inbox.contact.toggle")));
        }
        await tabTo(page, menu);
        await page.keyboard.press("Enter");
        await expect(page.getByRole("menu")).toBeVisible();
        const items = await walkMenu(page);
        expect([...items].sort()).toEqual(
          [
            ...(isPhone ? [...inline, t("inbox.contact.toggle")] : []),
            t("inbox.actions.assignMe"),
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
        await tabTo(
          page,
          picker.getByRole("button", { name: t("inbox.labels.manage") }),
        );
        await page.keyboard.press("Escape");
        await expect(picker).toBeHidden();
        await expect(menu).toBeFocused();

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
        for (const name of [
          t("inbox.labels.edit"),
          t("inbox.tickets.newChild"),
          t("inbox.tickets.merge"),
          t("inbox.export.open"),
          t("inbox.contact.erase.open"),
        ]) {
          await tabTo(page, record.getByRole("button", { name }));
        }
        if (isPhone) {
          await page.keyboard.press("Escape");
          await expect(record).toBeHidden();
          await expect(menu).toBeFocused();
        }

        // Composer: both audiences, saved replies, the text and send.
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
          page.getByRole("button", { name: t("inbox.canned.open") }),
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
    await box.fill("طلبك في الطريق");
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
              await send.boundingBox(),
            ];
            return above && below ? below.y - (above.y + above.height) : null;
          },
          { message: `${width}px: gap between the notice and Send` },
        )
        .toBeGreaterThanOrEqual(0);
    }
    await page.setViewportSize(PHONE);
    await expect(box).toHaveValue("طلبك في الطريق");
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
  });
});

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
      const header = page.locator("[data-inbox-root] section header");
      for (const width of [320, 390, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(header).toHaveCSS("height", "64px");
        // The status and the time are read in full from 390 px.
        if (width >= 390 && conversationId === longest) {
          const cut = await header
            .getByText("Waiting for")
            .evaluateAll((words) =>
              words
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

test("an AI answer shows its stored source, or that it has none", async ({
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
    // Three answers, one without a source.
    await expect(log.getByText("No source saved")).toHaveCount(1);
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

    await list.getByRole("link").nth(2).hover();
    await seedCustomerMessage(waiting, "Are you there?");
    await seedCustomerMessage(longName, "أي تحديث؟");
    const update = page.getByRole("button", { name: "Update the order" });
    await expect(update).toBeVisible({ timeout: 40_000 });
    // New text shows at once; the places wait.
    await expect(list.getByText("Are you there?")).toBeVisible();
    expect(await names()).toEqual(before);

    await update.click();
    await expect.poll(names).toEqual(["سارة", "Omar", "مؤسسة", "Lina"]);
    await expect(update).toHaveCount(0);
    await expect(list.getByRole("link").first()).toBeFocused();
  });
});

// The click leaves the focus on the row. That alone must not hide who waits.
test("a new waiting customer comes to the top while a conversation is read", async ({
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
    await rows.nth(2).click();
    await page.getByRole("log").hover();
    await seedContactConversation({
      workspaceId: id,
      agentId,
      name: "Huda Customer",
      phone: "+966507654321",
      email: "huda@example.com",
    });
    await expect(rows).toHaveCount(5, { timeout: 40_000 });
    // The newest of the three waiting.
    await expect(rows.nth(2)).toContainText("Huda Customer");
    await expect(
      page.getByRole("button", { name: "Update the order" }),
    ).toHaveCount(0);
  });
});

test("an empty waiting view says when customers appear there", async ({
  page,
}) => {
  await withWorkspace(page, "empty", async ({ routes }) => {
    await page.goto(localized(routes.inbox.index));
    await page.getByRole("button", { name: /^Waiting for human/ }).click();
    await expect(page.getByText("Nothing waiting for you")).toBeVisible();
  });
});
