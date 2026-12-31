import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { fillWhenHydrated } from "../helpers/hydration";
import { watchPageHealth } from "../helpers/page-health";
import { translator } from "../helpers/translations";
import { DashboardPage } from "../pages/dashboard.page";

import type { Browser, Page } from "@playwright/test";

/**
 * Visitor chat journey on the hosted chat page (`/{locale}/chat/{workspace}/
 * {agent}`), ported from the legacy app's `tests/e2e/chat.spec.ts` (issue
 * #78). The signed-in owner creates and publishes an agent through the API;
 * a visitor in a fresh, signed-out context opens the page in Arabic, sends a
 * message and sees their bubble, then either a reply or the translated error
 * with a retry (CI runs without a usable model provider). Once at desktop
 * width and once at phone width (390 px): the composer must work at the
 * narrowest breakpoint.
 */

const t = translator("ar");
const QUESTION = "مرحبا، ما هي ساعات العمل؟";

const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1280, height: 800 } },
  { name: "mobile", viewport: { width: 390, height: 844 } },
] as const;

for (const { name, viewport } of VIEWPORTS) {
  test(`visitor sends a message on the hosted chat page (${name})`, async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    const runId = `${Date.now().toString(36)}-${name}`;
    const dashboard = new DashboardPage(page);
    await dashboard.goto();
    await dashboard.waitForReady();
    const slug = await dashboard.createOrganization(`E2E Chat ${runId}`);
    const origin = new URL(page.url()).origin;
    const orgId = await organizationId(page, slug);
    const agentSlug = `chat-${runId}`;

    try {
      const created = await page.request.post(
        `/api/organizations/${orgId}/agents`,
        {
          data: { name: "مساعد بينون", slug: agentSlug },
          headers: { origin },
        },
      );
      expect(created.status()).toBe(201);
      const { agent } = (await created.json()) as { agent: { id: string } };
      const published = await page.request.post(
        `/api/organizations/${orgId}/agents/${agent.id}/releases`,
        { data: {}, headers: { origin } },
      );
      expect(published.ok()).toBe(true);

      await visitorJourney(browser, viewport, `/ar/chat/${slug}/${agentSlug}`);
    } finally {
      await page.request
        .post("/api/auth/organization/delete", {
          data: { organizationId: orgId },
          headers: { origin },
        })
        .catch(() => undefined);
    }
  });
}

/**
 * Issue #1025: closing the tab does not lose the conversation. The visitor
 * reopens the link on the same device and reads the team's answer; staff see
 * whether they did. "New conversation" forgets it (shared devices).
 */
test("a visitor reopens the hosted link and finds the team's reply", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const runId = `${Date.now().toString(36)}-reopen`;
  const dashboard = new DashboardPage(page);
  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(`E2E Reopen ${runId}`);
  const origin = new URL(page.url()).origin;
  const orgId = await organizationId(page, slug);
  const headers = { origin };
  const api = `/api/organizations/${orgId}`;
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
  });
  const ANSWER = "معك سارة من المتجر، كيف أساعدك؟";

  try {
    const created = await page.request.post(`${api}/agents`, {
      data: { name: "مساعد بينون", slug: `chat-${runId}` },
      headers,
    });
    expect(created.status()).toBe(201);
    const { agent } = (await created.json()) as { agent: { id: string } };
    const published = await page.request.post(
      `${api}/agents/${agent.id}/releases`,
      { data: {}, headers },
    );
    expect(published.ok()).toBe(true);
    const link = `/ar/chat/${slug}/chat-${runId}`;

    // Ask for a person, then close the tab.
    const first = await context.newPage();
    await first.goto(link);
    await declineConsent(first);
    const ask = first.getByRole("button", { name: t("agents.talkToHuman") });
    await fillWhenHydrated(
      first,
      first.getByRole("textbox", { name: t("agents.hostedMessageLabel") }),
      "مسودة",
      first.getByRole("button", { name: t("agents.sendMessage") }),
    );
    // The first press opens a panel for an email, the second one asks.
    await ask.click();
    const [escalation] = await Promise.all([
      first.waitForResponse((res) => res.url().endsWith("/escalate")),
      first.getByRole("button", { name: t("agents.hostedPersonSend") }).click(),
    ]);
    expect(escalation.ok()).toBe(true);
    const conversationId = /conversations\/([^/]+)\/escalate/.exec(
      escalation.url(),
    )?.[1];
    expect(conversationId).toBeTruthy();
    await expect(
      first.getByText(t("agents.hostedWaitingBanner")),
    ).toBeVisible();
    await first.close();

    // Staff answer: the inbox says the visitor has not seen it.
    const reply = await page.request.post(
      `${api}/inbox/conversations/${conversationId}/messages`,
      { data: { content: ANSWER }, headers },
    );
    expect(reply.ok(), await reply.text()).toBe(true);
    await page.goto(`/en/dashboard/${slug}/inbox/${conversationId}`);
    const notSeen = page.getByText(translator("en")("inbox.thread.notSeen"));
    await expect(notSeen).toBeVisible({ timeout: 60_000 });

    // The same device opens the link again: the same conversation.
    const again = await context.newPage();
    await again.goto(link);
    await expect(again.getByText(ANSWER)).toBeVisible({ timeout: 30_000 });
    await expect(
      again.getByText(t("agents.hostedSuggestedContact"), { exact: true }),
    ).toBeVisible();
    expect(again.url()).not.toContain(conversationId);
    await expect(notSeen).toBeHidden({ timeout: 30_000 });

    // Another device (or browser profile) gets nothing from the link.
    const stranger = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const other = await stranger.newPage();
    await other.goto(link);
    await expect(
      other.getByRole("heading", { name: t("agents.hostedGreeting") }),
    ).toBeVisible();
    await expect(other.getByText(ANSWER)).toBeHidden();
    await stranger.close();

    // A shared device: start over, and the link no longer brings it back.
    await again.getByRole("button", { name: t("agents.hostedNew") }).click();
    await expect(again.getByText(ANSWER)).toBeVisible();
    await again.setViewportSize({ width: 390, height: 844 });
    const { violations } = await new AxeBuilder({ page: again })
      .include("main")
      .analyze();
    expect(violations).toEqual([]);
    await again
      .getByRole("button", { name: t("agents.hostedNewStart") })
      .click();
    await expect(again.getByText(ANSWER)).toBeHidden();
    await again.reload();
    await expect(
      again.getByRole("heading", { name: t("agents.hostedGreeting") }),
    ).toBeVisible();
    await expect(again.getByText(ANSWER)).toBeHidden();
  } finally {
    await context.close();
    await page.request
      .post("/api/auth/organization/delete", {
        data: { organizationId: orgId },
        headers,
      })
      .catch(() => undefined);
  }
});

/**
 * Choose once in each fresh browser context. A background banner handler can
 * steal focus from the composer or race the next tab.
 */
const declineConsent = async (visitor: Page) => {
  const consent = visitor.getByTestId("consent-banner-root");
  await consent.getByRole("button", { name: /رفض/ }).click();
  await expect(consent).toBeHidden();
};

const visitorJourney = async (
  browser: Browser,
  viewport: { width: number; height: number },
  path: string,
) => {
  // Signed out on purpose: the hosted page is public.
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport,
  });
  try {
    const visitor = await context.newPage();
    const health = watchPageHealth(visitor);
    const startupRequests: string[] = [];
    visitor.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (
        pathname === "/api/auth/get-session" ||
        pathname.startsWith("/api/widget/by-workspace/")
      )
        startupRequests.push(pathname);
    });
    await visitor.goto(path);
    await declineConsent(visitor);

    await expect(visitor.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(
      visitor.getByRole("heading", { name: "مساعد بينون" }),
    ).toBeVisible();
    await expect(
      visitor.getByRole("heading", { name: t("agents.hostedGreeting") }),
    ).toBeVisible();

    const composer = visitor.getByRole("textbox", {
      name: t("agents.hostedMessageLabel"),
    });
    // The public page receives the agent once from the server. It never
    // needs a signed-in user's session or a second bootstrap request.
    await composer.fill(QUESTION);
    const send = visitor.getByRole("button", { name: t("agents.sendMessage") });
    await expect(send).toBeEnabled();
    // Move focus with the keyboard, as a visitor navigating back from Send.
    await send.press("Shift+Tab");
    await expect(composer).toBeFocused();
    // The group's outline is the single focus indicator for the composer.
    await expect(composer).toHaveCSS("outline-style", "none");
    await expect(
      visitor.getByRole("group").filter({ has: composer }),
    ).toHaveCSS("outline-style", "solid");
    expect(startupRequests).toEqual([]);
    await composer.dispatchEvent("keydown", {
      key: "Enter",
      isComposing: true,
    });
    await expect(composer).toHaveValue(QUESTION);
    expect((await send.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    const streamed = visitor.waitForResponse((res) =>
      res.url().endsWith("/chat/stream"),
    );
    await visitor
      .getByRole("button", { name: t("agents.sendMessage") })
      .click();
    const stream = await streamed;

    // The visitor's own bubble lands right away.
    await expect(visitor.getByText(QUESTION)).toBeVisible();

    if (stream.ok()) {
      // The reply settles: the composer takes a new message again.
      await composer.fill("شكرًا");
      await expect(
        visitor.getByRole("button", { name: t("agents.sendMessage") }),
      ).toBeEnabled({ timeout: 60_000 });
      // The stored answer asks if it helped, and the server keeps the vote.
      const [vote] = await Promise.all([
        visitor.waitForResponse((res) => res.url().endsWith("/feedback")),
        visitor
          .getByRole("button", {
            name: t("agents.hostedHelpfulYes"),
            exact: true,
          })
          .click(),
      ]);
      expect(vote.ok()).toBe(true);
      await expect(
        visitor.getByText(t("agents.hostedHelpfulThanks")),
      ).toBeVisible();
    } else {
      // No usable model provider: translated error with a retry.
      expect(stream.status()).toBeGreaterThanOrEqual(500);
      await expect(
        visitor
          .getByRole("alert")
          .getByRole("button", { name: t("agents.hostedRetry") }),
      ).toBeVisible();
    }

    expect(health.documentLoads()).toBe(1);
    // A quick question is independent of the visitor's unfinished draft. A
    // new visitor: in this browser context the conversation would come back.
    const quickContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      viewport,
    });
    const quick = await quickContext.newPage();
    await quick.goto(path);
    await declineConsent(quick);
    const unfinished = quick.getByRole("textbox", {
      name: t("agents.hostedMessageLabel"),
    });
    // Text typed before hydration (WebKit hydrates later) is reset by the
    // next render: Send is enabled once React holds the draft.
    await fillWhenHydrated(
      quick,
      unfinished,
      "مسودة خاصة",
      quick.getByRole("button", { name: t("agents.sendMessage") }),
    );
    // In landscape the first prompt must be within the visible portion of
    // the scroll area, even with an unfinished message in the composer.
    await quick.setViewportSize({ width: 667, height: 375 });
    const prompt = quick.getByRole("button", {
      name: t("agents.hostedSuggestedHelp"),
    });
    await expect(prompt).toBeInViewport({ ratio: 0.99 });
    await expect(unfinished).toBeInViewport({ ratio: 0.99 });
    const quickResponse = quick.waitForResponse((res) =>
      res.url().endsWith("/chat/stream"),
    );
    await prompt.click();
    const promptResponse = await quickResponse;
    expect(promptResponse.request().postData()).not.toContain("مسودة خاصة");
    await promptResponse.finished();
    await expect(unfinished).toHaveValue("مسودة خاصة");
    await expect(unfinished).toBeFocused();
    await quickContext.close();

    // A new visitor can request a person before asking the AI a question.
    const firstContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      viewport,
    });
    const first = await firstContext.newPage();
    await first.goto(path);
    await declineConsent(first);
    const draft = first.getByRole("textbox", {
      name: t("agents.hostedMessageLabel"),
    });
    await fillWhenHydrated(
      first,
      draft,
      "مسودة خاصة",
      first.getByRole("button", { name: t("agents.sendMessage") }),
    );
    // The button opens a panel, which sends the email with the request.
    const askForPerson = first.getByRole("button", {
      name: t("agents.talkToHuman"),
    });
    await askForPerson.click({ timeout: 12000 });
    const email = first.getByRole("textbox", {
      name: t("agents.hostedEmailLabel"),
    });
    const sendRequest = first.getByRole("button", {
      name: t("agents.hostedPersonSend"),
    });
    // A mistyped email is caught before anything is sent or stored.
    const sent: string[] = [];
    first.on("request", (req) => {
      if (req.url().endsWith("/chat/stream")) sent.push(req.url());
    });
    await email.fill("visitor@");
    await sendRequest.click({ timeout: 12000 });
    await expect(email).toHaveAccessibleDescription(
      t("agents.preChat.errors.email.invalid"),
    );
    await expect(email).toBeFocused();
    expect(sent).toEqual([]);
    await email.fill("visitor@example.com");
    await expect(
      first.getByText(t("agents.preChat.errors.email.invalid")),
    ).toBeHidden();
    const [streamedRequest, escalation] = await Promise.all([
      first.waitForResponse((res) => res.url().endsWith("/chat/stream"), {
        timeout: 40000,
      }),
      first.waitForResponse((res) => res.url().endsWith("/escalate"), {
        timeout: 40000,
      }),
      sendRequest.click({ timeout: 12000 }),
    ]);
    expect(escalation.ok()).toBe(true);
    expect(escalation.request().postDataJSON()).toMatchObject({
      visitorEmail: "visitor@example.com",
    });
    expect(streamedRequest.ok()).toBe(true);
    expect(streamedRequest.request().postData()).not.toContain("مسودة خاصة");
    // The button must not generate an AI answer before the team notice.
    expect(await streamedRequest.text()).not.toMatch(/"delta":"[^"]/);
    await expect(
      first.getByText(t("agents.hostedWaitingBanner")),
    ).toBeVisible();
    // Asked once: the panel and its button leave.
    await expect(email).toBeHidden();
    await expect(askForPerson).toBeHidden();
    await expect(draft).toHaveValue("مسودة خاصة");
    await expect(
      first.getByText(t("agents.hostedSuggestedContact"), { exact: true }),
    ).toBeVisible();
    await firstContext.close();
  } finally {
    await context.close();
  }
};

const organizationId = async (page: Page, slug: string) => {
  const list = await page.request.get("/api/auth/organization/list");
  const orgs = (await list.json()) as { id: string; slug: string }[];
  const id = orgs.find((org) => org.slug === slug)?.id;
  expect(id).toBeTruthy();
  return id ?? "";
};
