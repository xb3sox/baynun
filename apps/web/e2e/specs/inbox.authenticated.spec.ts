import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import {
  seedContactConversation,
  seedNotification,
  seedOversizedConversation,
} from "../helpers/database";
import { watchPageHealth } from "../helpers/page-health";
import { translator } from "../helpers/translations";
import { postInbox, withWorkspace } from "../helpers/workspace";

const CONTACT = {
  name: "Huda Customer",
  phone: "+966501234567",
  email: "huda@example.com",
};
/** The same number, grouped the way every screen shows one. */
const SHOWN_PHONE = "+966 50 123 4567";

// Every new workspace starts with these Arabic saved replies (#64).
const tAr = translator("ar");
const SEEDED_REPLIES = ["greeting", "details", "followUp", "thanks"].map(
  (key) => tAr(`inbox.canned.defaults.${key}Title`),
);

test("inbox thread: contact panel, labels, canned reply, shortcuts and a phone-width sheet", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await withWorkspace(page, "inbox", async ({ id, agentId, routes }) => {
    const conversationId = await seedContactConversation({
      workspaceId: id,
      agentId,
      ...CONTACT,
    });
    await postInbox(page, id, "labels", { name: "VIP", color: "success" });
    await postInbox(page, id, "canned-responses", {
      title: "Opening hours",
      body: "We are open daily from 9 to 5.",
    });
    await postInbox(page, id, "canned-responses", {
      title: "Refund policy",
      body: "Refunds take five working days.",
    });

    // The contact panel is an inline column from 1440 px; narrower is a sheet.
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(localized(routes.inbox.conversation(conversationId)));
    // The thread is fetched on the client, so it only renders once React
    // has hydrated: everything below is safe to click.
    await expect(
      page.getByRole("heading", { name: CONTACT.name, level: 2 }),
    ).toBeVisible();

    // Contact panel (inline-end column at desktop width).
    const panel = page.getByRole("complementary", { name: "Contact details" });
    await expect(panel.getByText(SHOWN_PHONE)).toBeVisible();
    await expect(panel.getByText(CONTACT.email)).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Copy Phone" }),
    ).toBeVisible();

    // Export, one of the column's other actions: a JSON file downloads.
    await panel.getByRole("button", { name: "Other actions" }).click();
    await panel.getByRole("button", { name: "Export conversation" }).click();
    const exportDialog = page.getByRole("dialog", {
      name: "Export conversation",
    });
    const download = page.waitForEvent("download");
    await exportDialog.getByRole("button", { name: "Download" }).click();
    expect((await download).suggestedFilename()).toMatch(/\.json$/);
    await expect(exportDialog).toBeHidden();

    // Collapsing the panel is remembered: the server renders it closed.
    const toggle = page.getByRole("button", { name: "Contact details" });
    await toggle.click();
    await expect(panel).toBeHidden();
    await page.reload();
    await expect(
      page.getByRole("heading", { name: CONTACT.name, level: 2 }),
    ).toBeVisible();
    await expect(panel).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    // Labels: add, see it on the thread and in the list, then remove. They
    // are in the record column (#1058).
    await toggle.click();
    await expect(panel).toBeVisible();
    const labels = panel.getByRole("group", { name: "Labels" });
    await page.getByRole("button", { name: "Edit labels" }).click();
    const vip = page.getByRole("checkbox", { name: "VIP" });
    await vip.click();
    await expect(labels.getByText("VIP")).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Labels" }).getByText("VIP"),
    ).toBeVisible();
    await vip.click();
    await expect(labels.getByText("VIP")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Manage labels (owner): a duplicate name shows the translated conflict.
    await page.getByRole("button", { name: "Edit labels" }).click();
    await page.getByRole("button", { name: "Manage labels" }).last().click();
    const manage = page.getByRole("dialog", { name: "Manage labels" });
    await manage.getByRole("button", { name: "Add label" }).click();
    await manage.getByLabel("Label name").fill("VIP");
    await manage.getByRole("button", { name: "Add label" }).click();
    await expect(manage.getByRole("alert")).toHaveText(
      "A label with this name already exists.",
    );
    await manage.getByLabel("Label name").fill("Billing");
    await manage.getByRole("button", { name: "Add label" }).click();
    await expect(manage.getByText("Billing")).toBeVisible();
    // Saved: the form gives way to the list, so Escape closes the window.
    await expect(manage.getByLabel("Label name")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(manage).toBeHidden();

    // The list filter narrows to a label (nothing carries "Billing" yet).
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("radio", { name: "Billing" }).click();
    await page.getByRole("button", { name: "Show results" }).click();
    await expect(
      page.getByText("No conversations match these filters."),
    ).toBeVisible();
    // The chip says what is on, and takes it off.
    await page
      .getByRole("button", { name: "Remove filter: Label: Billing" })
      .click();
    await expect(
      page
        .getByRole("list", { name: "Conversations" })
        .getByRole("link", { name: CONTACT.name }),
    ).toBeVisible();

    // Canned reply: "/" opens the picker, typing narrows it, Enter inserts.
    // Not by role: while the picker is open the box is a combobox.
    const reply = page.getByLabel("Reply to customer", { exact: true });
    await reply.click();
    await reply.fill("/");
    await expect(
      page.getByRole("option", { name: /Refund policy/ }),
    ).toBeVisible();
    await reply.pressSequentially("open");
    await expect(page.getByRole("option")).toHaveCount(1);
    await reply.press("Enter");
    await expect(reply).toHaveValue("We are open daily from 9 to 5.");
    await expect(page.getByRole("option")).toHaveCount(0);

    // No reply may be sent by anything below (managing replies, browsing).
    const sends: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/messages")) {
        sends.push(request.url());
      }
    });
    // The toolbar button browses the replies without touching the draft:
    // the two added above plus the seeded defaults...
    const draftText = "We are open daily from 9 to 5.";
    // Switching audience must never copy or submit either draft.
    const noteMode = page.getByRole("button", {
      name: "Internal note",
      exact: true,
    });
    const replyMode = page.getByRole("button", {
      name: "Reply to customer",
      exact: true,
    });
    await expect(replyMode).toHaveAttribute("aria-pressed", "true");
    await noteMode.click();
    await expect(noteMode).toHaveAttribute("aria-pressed", "true");
    const note = page.getByRole("textbox", {
      name: "Internal note",
      exact: true,
    });
    await expect(note).toHaveValue("");
    await note.fill("Staff only");
    await expect(page.getByRole("button", { name: "Save note" })).toBeVisible();
    await replyMode.click();
    await expect(reply).toHaveValue(draftText);
    await noteMode.click();
    await expect(note).toHaveValue("Staff only");
    await replyMode.click();
    await expect(reply).toHaveValue(draftText);
    expect(sends).toHaveLength(0);
    await page.getByRole("button", { name: "Saved replies" }).click();
    await expect(page.getByRole("option")).toHaveCount(
      2 + SEEDED_REPLIES.length,
    );
    // The messages move up for them: the last one stays in sight.
    await expect
      .poll(() =>
        page.getByRole("log").evaluate((log) => ({
          atEnd: log.scrollHeight - log.scrollTop - log.clientHeight < 2,
          covered:
            log.getBoundingClientRect().bottom >
            (document.querySelector('[role="listbox"]')?.getBoundingClientRect()
              .top ?? 0),
        })),
      )
      .toEqual({ atEnd: true, covered: false });
    for (const title of ["Opening hours", "Refund policy", ...SEEDED_REPLIES]) {
      await expect(
        page.getByRole("option", { name: new RegExp(`^${title}`) }),
      ).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("option")).toHaveCount(0);
    await expect(reply).toHaveValue(draftText);
    // ...and saving a canned reply with an unsent draft must not send it.
    await page.getByRole("button", { name: "Saved replies" }).click();
    await page.getByRole("button", { name: "Manage replies" }).click();
    const manageCanned = page.getByRole("dialog", {
      name: "Manage saved replies",
    });
    await manageCanned.getByRole("button", { name: "Add reply" }).click();
    await manageCanned.getByLabel("Title").fill("Greeting");
    await manageCanned.getByLabel("Reply text").fill("Hello there");
    await manageCanned.getByRole("button", { name: "Add reply" }).click();
    await expect(manageCanned.getByText("Hello there")).toBeVisible();
    await expect(manageCanned.getByLabel("Title")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(manageCanned).toBeHidden();
    await expect(reply).toHaveValue(draftText);
    await expect(page.getByRole("log").getByText(draftText)).toHaveCount(0);
    expect(sends).toEqual([]);

    // Shortcuts: "r" focuses the reply box from the page; "?" lists them.
    await page.getByRole("heading", { name: CONTACT.name, level: 2 }).focus();
    await page.keyboard.press("r");
    await expect(reply).toBeFocused();
    await page.getByRole("heading", { name: CONTACT.name, level: 2 }).focus();
    await page.keyboard.press("?");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(help).toBeVisible();
    await expect(help.getByText("Next conversation")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(help).toBeHidden();

    // "a" assigns and "e" resolves, one right after the other: the success
    // toast of the first must not swallow the second key.
    const title = page.getByRole("heading", { name: CONTACT.name, level: 2 });
    await title.focus();
    await page.keyboard.press("a");
    await expect(
      page.getByText("Conversation assigned to you").first(),
    ).toBeVisible();
    // The key is ignored while the assignment is still settling (the buttons
    // are disabled then too), so press until it has an effect.
    await expect(async () => {
      await title.focus();
      await page.keyboard.press("e");
      await expect(page.getByText("Conversation resolved").first()).toBeVisible(
        { timeout: 1_500 },
      );
    }).toPass({ timeout: 15_000 });

    // Phone width: the details open in a sheet, from the conversation menu,
    // and focus returns to its button on close.
    await page.setViewportSize({ width: 375, height: 812 });
    const open = page.getByRole("button", { name: "More actions" });
    await open.click();
    await page.getByRole("menuitem", { name: "Contact details" }).click();
    const sheet = page.getByRole("dialog", { name: "Contact details" });
    await expect(sheet.getByText(SHOWN_PHONE)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(open).toBeFocused();

    expect(health.errors).toEqual([]);
  });
});

test("notification bell: zero, then one unread, then read", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await withWorkspace(page, "bell", async ({ id, agentId, routes }) => {
    await page.goto(localized(routes.index));
    await expect(
      page.getByRole("button", { name: "Notifications", exact: true }),
    ).toBeVisible();

    const conversationId = await seedContactConversation({
      workspaceId: id,
      agentId,
      ...CONTACT,
    });
    await seedNotification({
      workspaceId: id,
      type: "escalation",
      title: "A conversation needs a person",
      resourceRef: conversationId,
    });
    await page.reload();

    const bell = page.getByRole("button", {
      name: "Notifications, 1 unread",
    });
    await expect(bell).toBeVisible();
    await bell.click();
    const row = page.getByRole("link", {
      name: /A conversation needs a person/,
    });
    await expect(row).toHaveAttribute("href", new RegExp(`${conversationId}$`));
    await page.keyboard.press("Escape");

    // Arabic: the same count in its own plural form, and the page is RTL.
    await page.goto(localized(routes.index, "ar"));
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(
      page.getByRole("button", { name: "الإشعارات، إشعار واحد غير مقروء" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "الإشعارات، إشعار واحد غير مقروء" })
      .click();

    // Mark all read (in Arabic): the empty state replaces the list.
    await page.getByRole("button", { name: "تعيين الكل كمقروء" }).click();
    await expect(page.getByText("لا شيء جديد")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "الإشعارات", exact: true }),
    ).toBeVisible();

    expect(health.errors).toEqual([]);
  });
});

test("export of a conversation over the limit shows the translated 413", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await withWorkspace(page, "export", async ({ id, agentId, routes }) => {
    const conversationId = await seedOversizedConversation({
      workspaceId: id,
      agentId,
    });
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(localized(routes.inbox.conversation(conversationId)));
    const panel = page.getByRole("complementary", { name: "Contact details" });
    await panel.getByRole("button", { name: "Other actions" }).click();
    await panel.getByRole("button", { name: "Export conversation" }).click();
    const dialog = page.getByRole("dialog", { name: "Export conversation" });
    await dialog.getByRole("button", { name: "Download" }).click();
    await expect(dialog.getByRole("alert")).toContainText(
      "Too large to export",
    );
    // Cancel clears the message for the next time.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await panel.getByRole("button", { name: "Export conversation" }).click();
    await expect(
      page
        .getByRole("dialog", { name: "Export conversation" })
        .getByRole("alert"),
    ).toHaveCount(0);

    expect(health.errors).toEqual([]);
  });
});

// #404: a server render the API rate limited threw to the full error page.
test("five consecutive inbox loads never show the error page", async ({
  page,
}) => {
  await withWorkspace(page, "reloads", async ({ routes }) => {
    for (let load = 1; load <= 5; load++) {
      await page.goto(localized(routes.inbox.index));
      await expect(
        page.getByRole("searchbox", { name: "Search conversations" }),
        `load ${load}`,
      ).toBeVisible();
      await expect(
        page.getByText("We couldn’t complete your request. Try again."),
      ).toHaveCount(0);
      await expect(page.getByText("Too many requests")).toHaveCount(0);
    }
  });
});

// #1254: jsdom does not show where a closing dialog really puts the focus.
test("giving back an open question warns, and Reply first goes to the reply box", async ({
  page,
}) => {
  await withWorkspace(page, "hand-back", async ({ id, agentId, routes }) => {
    const conversationId = await seedContactConversation({
      workspaceId: id,
      agentId,
      ...CONTACT,
    });
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(localized(routes.inbox.conversation(conversationId)));
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Give back to agent" }).click();
    const dialog = page.getByRole("dialog", {
      name: "Give back without replying?",
    });
    await dialog.getByRole("button", { name: "Reply first" }).click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("textbox", { name: "Reply to customer" }),
    ).toBeFocused();
  });
});
