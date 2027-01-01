import { expect, test } from "@playwright/test";
import { createHmac } from "node:crypto";

import { E2E_EMAIL_INBOUND_SIGNING_SECRET, localized } from "../constants";
import { seedEmailDraft } from "../helpers/database";
import { watchPageHealth } from "../helpers/page-health";
import { withWorkspace } from "../helpers/workspace";

test("owner creates an email inbox, sees its inbound URL once, and approves a draft reply", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const health = watchPageHealth(page);
  await withWorkspace(page, "email", async ({ id, routes }) => {
    const runId = Date.now().toString(36);
    const support = `support-${runId}@example.com`;
    const customer = `customer-${runId}@example.com`;

    // Create the inbox from Settings > Channels, in draft-for-approval mode.
    await page.goto(localized(routes.channels));
    await expect(
      page.getByRole("heading", { level: 1, name: "Channels" }),
    ).toBeVisible();
    await page.locator('a[href="#channel-email"]').click();
    await expect(page.locator("#channel-email")).toBeFocused();
    const form = page.getByRole("form", { name: "Add an email inbox" });
    await form.getByLabel("Support email address").fill(support);
    await form.getByRole("combobox", { name: "Agent that answers" }).click();
    await page.getByRole("option").first().click();
    await expect(
      form.getByRole("combobox", { name: "Automatic replies" }),
    ).toHaveText(/Draft for approval/);
    await form.getByRole("button", { name: "Add address" }).click();

    // The inbound webhook URL (it embeds the token) is shown once.
    await expect(
      page.getByRole("heading", {
        name: "Connect this inbox to inbound email",
      }),
    ).toBeFocused();
    const urlBlock = page.locator('bdi[title*="/api/channels/email/inbound/"]');
    const inboundUrl = (await urlBlock.textContent())?.trim() ?? "";
    expect(inboundUrl).toMatch(/\/api\/channels\/email\/inbound\/[\w-]{16,}$/);
    await expect(page.getByText("Shown only once")).toBeVisible();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(urlBlock).toHaveCount(0);

    const list = page.getByRole("list", { name: "Email inboxes" });
    await expect(list.getByText(support, { exact: true })).toBeVisible();
    await expect(
      list.getByRole("combobox", { name: `Automatic replies for ${support}` }),
    ).toHaveText(/Draft for approval/);

    // A customer email arrives through that URL, signed as the inbound
    // provider signs it. Auto-submitted, so no AI turn races the seeded draft
    // (E2E has no model provider).
    const origin = new URL(page.url()).origin;
    const delivery = JSON.stringify({
      from: `Customer <${customer}>`,
      to: support,
      subject: "Opening hours",
      text: "When are you open on Friday?",
      messageId: `<e2e-${runId}@example.com>`,
      autoSubmitted: "auto-replied",
    });
    const signedAt = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", E2E_EMAIL_INBOUND_SIGNING_SECRET)
      .update(`${signedAt}.${delivery}`)
      .digest("hex");
    const inbound = await page.request.post(new URL(inboundUrl).pathname, {
      data: delivery,
      headers: {
        origin,
        "content-type": "application/json",
        "x-baynun-signature": `t=${signedAt},v1=${signature}`,
      },
    });
    expect(inbound.status(), await inbound.text()).toBe(200);
    const { conversationId } = (await inbound.json()) as {
      conversationId: string;
    };

    const inboxes = await page.request.get(
      `/api/organizations/${id}/channels/email/inboxes`,
    );
    const [inbox] = ((await inboxes.json()) as { inboxes: { id: string }[] })
      .inboxes;
    expect(inbox).toBeTruthy();
    await seedEmailDraft({
      conversationId,
      channelId: inbox?.id ?? "",
      to: customer,
      content: "We are open from 9 to 5 on Friday.",
    });

    // The draft shows in the thread with Approve / Edit & send.
    await page.goto(localized(routes.inbox.conversation(conversationId)));
    await expect(page.getByText("When are you open on Friday?")).toBeVisible();
    await expect(page.getByText("Email draft · not sent")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Edit & send" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Approve & send" }).click();

    await expect(page.getByText(`Emailed to ${customer}`)).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.getByRole("button", { name: "Approve & send" }),
    ).toHaveCount(0);
  });
  expect(health.errors).toEqual([]);
});
