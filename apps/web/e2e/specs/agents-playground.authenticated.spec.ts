import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import {
  playgroundReplyCredits,
  removeBillingCustomer,
  seedPremiumSandboxInvoice,
  setAgentModel,
} from "../helpers/database";
import { fillWhenHydrated } from "../helpers/hydration";
import { withWorkspace } from "../helpers/workspace";

import type { E2eWorkspace } from "../helpers/workspace";
import type { Page, TestInfo } from "@playwright/test";

/**
 * The operator's grounding journey, end to end with no mocks: a PDF goes
 * through the real upload path (presigned PUT to S3, RustFS in
 * docker-compose), the worker indexes it with the offline embedder, and the
 * Test tab answers from it with the deterministic gateway
 * (AI_CHAT_PROVIDER/AI_EMBEDDING_PROVIDER=offline in playwright.config.ts),
 * so no paid model is called. Strict grounding then refuses an off-topic
 * question.
 */

test("operator indexes a PDF, gets a cited answer in the Test tab and a strict-grounding refusal", async ({
  page,
}) => {
  test.setTimeout(180_000);

  await withWorkspace(page, "ground", async ({ agentId, routes }) => {
    // Upload through the Files tab and wait for the worker to index it.
    await page.goto(localized(`${routes.agents.knowledge(agentId)}?add=files`));
    const sheet = page.getByRole("dialog", { name: "Add sources" });
    await expect(sheet).toBeVisible();
    await page.getByTestId("knowledge-file-input").setInputFiles({
      name: "refund-policy.pdf",
      mimeType: "application/pdf",
      buffer: createMinimalPdfBytes(
        "Annual plan refund policy: full refund within 30 days of purchase.",
      ),
    });
    const upload = sheet
      .getByRole("listitem")
      .filter({ hasText: "refund-policy.pdf" });
    await expect(upload).toContainText("Ready", { timeout: 90_000 });

    // Ask in the Test tab (the agent home).
    await page.goto(localized(routes.agents.detail(agentId)));
    const panel = page.getByRole("complementary", {
      name: "Sources and settings",
    });
    const composer = page.getByRole("textbox", { name: "Playground message" });
    const send = page.getByRole("button", { name: "Send message" });
    const messages = page.getByLabel("Messages");
    // An Enter before hydration (WebKit hydrates later) sends nothing.
    await fillWhenHydrated(
      page,
      composer,
      "What is the annual plan refund policy?",
      send,
    );
    await composer.press("Enter");

    const citation = page.getByRole("button", {
      name: /\[1\].*refund-policy\.pdf/,
    });
    await expect(citation).toBeVisible({ timeout: 30_000 });
    await expect(messages).toContainText(
      "Based on the available sources: Annual plan refund policy: full refund within 30 days of purchase.",
    );

    // The verified citation shows the quoted passage beside the chat.
    await citation.click();
    await expect(panel.getByRole("heading", { name: "Sources" })).toBeVisible();
    await expect(panel.locator("blockquote")).toContainText("30 days");

    // Strict grounding: an off-topic question is refused, not answered.
    await panel.getByRole("switch", { name: "Strict mode" }).click();
    await composer.fill("Who won the 2022 World Cup?");
    await composer.press("Enter");
    await expect(
      messages.getByText("I could not verify that from the available sources."),
    ).toBeVisible({ timeout: 30_000 });
  });
});

const OPENING_HOURS = {
  title: "Opening hours",
  content:
    "Baynun Dental Clinic is open from 9 am to 5 pm, Sunday to Thursday.",
  question: "When is Baynun Dental Clinic open?",
};

/**
 * Retired models (#136): a Premium workspace, paid on the billing sandbox's
 * invoice page, has an agent saved with gpt-4o before OpenAI switched it off.
 * The default model answers in its place, at 1 credit, and Settings says so.
 * The offline gateway answers (no paid model is called) but records the
 * model and credits a live reply uses. A dearer model's credits are covered
 * by leads-appointments.test.ts and model-catalog.test.ts.
 */
test("an agent saved with a retired model answers with the default one", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);

  await withWorkspace(page, "model", async ({ id, agentId, routes }) => {
    try {
      // Premium: pay the open invoice on the sandbox page (real settlement).
      const billingUrl = new URL(localized(routes.settings.billing), page.url())
        .href;
      const invoiceId = await seedPremiumSandboxInvoice(id);
      const query = new URLSearchParams({
        success: billingUrl,
        back: billingUrl,
      });
      await page.goto(`/api/billing/sandbox/invoices/${invoiceId}?${query}`);
      await page.getByRole("button", { name: "Pay", exact: true }).click();
      await page.waitForURL(billingUrl);

      // A source, so the offline model answers instead of refusing.
      await page.goto(
        localized(`${routes.agents.knowledge(agentId)}?add=text`),
      );
      const sheet = page.getByRole("dialog", { name: "Add sources" });
      const form = sheet.getByRole("tabpanel");
      await form.getByLabel("Title").fill(OPENING_HOURS.title);
      await form.getByLabel("Content").fill(OPENING_HOURS.content);
      await form.getByRole("button", { name: "Add text" }).click();
      await expect(sheet).toBeHidden({ timeout: 30_000 });
      await expect(
        page.getByRole("listitem").filter({ hasText: OPENING_HOURS.title }),
      ).toContainText("Ready", { timeout: 60_000 });

      // The default model: 1 credit per reply.
      await askInPlayground(page, routes, agentId, 1);
      await expectCreditsUsed(page, routes, "1 of 5,000");
      await attachScreenshot(page, testInfo, "home-ai-credits-1");

      // Saved with the retired model: the default one still answers.
      await setAgentModel(agentId, "gpt-4o");
      await askInPlayground(page, routes, agentId, 2);
      await expectCreditsUsed(page, routes, "2 of 5,000");
      expect(await playgroundReplyCredits(id)).toEqual([
        { model: "gpt-6-luna", credits: 1 },
        { model: "gpt-6-luna", credits: 1 },
      ]);

      await page.goto(localized(routes.agents.settings(agentId)));
      await page
        .getByRole("button", { name: "Edit name, instructions and language" })
        .click();
      const settings = page.getByRole("dialog", { name: "Agent settings" });
      await expect(settings).toContainText(
        "The saved model gpt-4o isn't available, so gpt-6-luna answers instead.",
      );
      // Each option names its provider (#534): "<model> <provider>".
      const luna = settings.getByRole("radio", {
        name: "gpt-6-luna OpenAI",
        exact: true,
      });
      // Each option says where its provider processes chat data (#671).
      await expect(luna).toHaveAccessibleDescription(
        "Data processed in the United States 1× credits per reply",
      );
      await expect(settings.getByRole("radio", { name: /gpt-4o/ })).toHaveCount(
        0,
      );
      await expect(luna).toBeChecked();
      await attachScreenshot(page, testInfo, "model-picker-retired");
    } finally {
      await removeBillingCustomer(id);
    }
  });
});

/** Asks in the Test tab and waits for the `replies`-th grounded answer. */
async function askInPlayground(
  page: Page,
  routes: E2eWorkspace["routes"],
  agentId: string,
  replies: number,
) {
  await page.goto(localized(routes.agents.detail(agentId)));
  const messages = page.getByLabel("Messages");
  const answers = messages.getByText(OPENING_HOURS.content);
  // The Test tab reopens the conversation it had: wait for its replies.
  await expect(answers).toHaveCount(replies - 1);
  const composer = page.getByRole("textbox", { name: "Playground message" });
  const send = page.getByRole("button", { name: "Send message" });
  // Send is enabled once React holds the text (WebKit hydrates later).
  await fillWhenHydrated(page, composer, OPENING_HOURS.question, send);
  await composer.press("Enter");
  await expect(answers).toHaveCount(replies, { timeout: 30_000 });
}

/** The workspace Home's monthly AI credits (Playground replies included). */
async function expectCreditsUsed(
  page: Page,
  routes: E2eWorkspace["routes"],
  value: string,
) {
  const credits = page
    .locator("dt", { hasText: "AI credits this month" })
    .locator("xpath=following-sibling::dd[1]");
  // The reply is stored as its stream ends: reload until it is counted.
  await expect(async () => {
    await page.goto(localized(routes.index));
    await expect(credits).toBeVisible({ timeout: 5_000 });
    await expect(credits).toHaveText(value, { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  // Below the fold: in view for the screenshot.
  await credits.scrollIntoViewIfNeeded();
}

async function attachScreenshot(page: Page, testInfo: TestInfo, name: string) {
  await testInfo.attach(`${name}.png`, {
    body: await page.screenshot(),
    contentType: "image/png",
  });
}

function createMinimalPdfBytes(text: string): Buffer {
  const safeText = text.replace(/[()\\]/g, " ");
  const stream = `BT /F1 12 Tf 72 720 Td (${safeText}) Tj ET`;
  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${Buffer.byteLength(stream, "ascii")} >> stream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(body, "ascii"));
    body += obj;
  }
  const xrefOffset = Buffer.byteLength(body, "ascii");
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, "ascii");
}

test("old agent links preserve workspace, locale and channel focus", async ({
  page,
}) => {
  await withWorkspace(page, "legacy", async ({ routes, agentId }) => {
    const detail = routes.agents.detail(agentId);
    await page.goto(localized(`${detail}/playground`, "ar"));
    await expect
      .poll(() => new URL(page.url()).pathname)
      .toBe(localized(detail, "ar"));
    await page.goto(localized(`${detail}/channels`, "en"));
    await expect(page.locator("#channels")).toBeFocused();
    await expect
      .poll(() => new URL(page.url()).pathname)
      .toBe(localized(routes.agents.deploy(agentId), "en"));
  });
});
