import { expect, test } from "@playwright/test";
import { createServer } from "node:http";

import { pathsConfig } from "~/config/paths";

import { STRINGS } from "../../widget/src/i18n";
import { localized } from "../constants";
import { deleteOrganization } from "../helpers/organization";
import { isAbortFailure, watchPageHealth } from "../helpers/page-health";
import { answerNoWebsite } from "../helpers/setup";
import { rawKeyPattern, translator } from "../helpers/translations";

import type { Page, Request, Response } from "@playwright/test";
import type { AddressInfo } from "node:net";

/**
 * Launch gate (#133): the product end to end, once in Arabic and once in
 * English, on the offline AI provider (deterministic lexical embeddings and
 * quoted answers; no third party is called).
 *
 * The signed-in owner (the seeded, verified user from the setup project)
 * creates an agent, adds a text source, publishes and allows a host page,
 * all through the dashboard. A visitor in a separate browser context opens
 * the embedded widget on that page (a real server on 127.0.0.1, another
 * origin than the app) and gets an answer quoted from the source. The
 * conversation is handed to a person, the owner takes over and replies in
 * the inbox, the visitor reads the reply, the lead is in Leads, and the
 * visitor rates the resolved chat.
 *
 * The visitor runs at phone width (375 px) and asks for a person with the
 * widget's own control, by keyboard (#239). Not through the widget UI, and
 * why: the contact details are sent to the widget's public `/leads`
 * endpoint from the host page, with the widget's own visitor token and
 * origin. The widget has no form for them yet (the pre-chat form is #56),
 * and in chat only a model directive can capture them, which the offline
 * provider never writes.
 */

const KNOWLEDGE = {
  en: {
    title: "Opening hours",
    content:
      "Baynun Dental Clinic is open from 9 am to 5 pm, Sunday to Thursday.",
    question: "When is Baynun Dental Clinic open?",
    fact: "9 am to 5 pm, Sunday to Thursday",
  },
  ar: {
    title: "ساعات العمل",
    content:
      "عيادة بينون لطب الأسنان تفتح من التاسعة صباحًا حتى الخامسة مساءً من الأحد إلى الخميس.",
    question: "متى تفتح عيادة بينون لطب الأسنان؟",
    fact: "من التاسعة صباحًا حتى الخامسة مساءً",
  },
} as const;

const STAFF_REPLY = {
  en: "Hello, this is Sara from the clinic. How can I help?",
  ar: "أهلًا، معك سارة من العيادة. كيف أقدر أساعدك؟",
} as const;

const RAW_KEY = rawKeyPattern();

const noop = (): void => undefined;

type Locale = "ar" | "en";

/**
 * Error responses from, and failed requests to, the given origins. A request
 * the browser cancelled (navigation, page close) is not a failure.
 */
const watchFailedRequests = (page: Page, origins: () => string[]) => {
  const failures: string[] = [];
  const ours = (url: string) =>
    origins().some((origin) => origin && url.startsWith(`${origin}/`));
  page.on("response", (response: Response) => {
    if (response.status() >= 400 && ours(response.url())) {
      failures.push(
        `${response.request().method()} ${response.url()} → ${response.status()}`,
      );
    }
  });
  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "";
    if (ours(request.url()) && !isAbortFailure(reason)) {
      failures.push(`${request.method()} ${request.url()} failed: ${reason}`);
    }
  });
  return failures;
};

/** Arabic letters, and the one Arabic word an English page may show. */
const ARABIC = /[؀-ۿ]/;
const ARABIC_NAME = translator("ar")("agents.create.language.ar");

/**
 * No untranslated key ("agents.create.title") anywhere on the page, and on
 * an English page no Arabic copy (a key missing in English falls back to
 * Arabic, the default locale). The other way round, English copy left in
 * the Arabic UI, is what the i18n parity test and the fixme below catch.
 */
const expectTranslated = async (page: Page, locale: Locale) => {
  // Code samples (the identity verification snippet's `user.id`) are not
  // copy: their text is left out.
  const text = await page.evaluate(() => {
    let body = document.body.innerText;
    for (const code of document.querySelectorAll<HTMLElement>("pre, code")) {
      body = body.replace(code.innerText, "");
    }
    return body;
  });
  expect(text, "a translation key is shown instead of copy").not.toMatch(
    RAW_KEY,
  );
  if (locale === "en") {
    expect(
      text.replaceAll(ARABIC_NAME, ""),
      "Arabic copy on an English page",
    ).not.toMatch(ARABIC);
  }
};

/** The page's language and direction match the locale. */
const expectLocale = async (page: Page, locale: Locale) => {
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
  await expect(page.locator("html")).toHaveAttribute(
    "dir",
    locale === "ar" ? "rtl" : "ltr",
  );
};

/** A host page on 127.0.0.1 (another origin than the app) serving `snippet`. */
const startHostPage = async (locale: Locale) => {
  let snippet = "";
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><title>Clinic</title></head><body><p>Clinic</p>${snippet}</body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    serve: (html: string) => {
      snippet = html;
    },
    close: () => server.close(),
  };
};

/** The visitor's widget session (conversation and token) from the host page. */
const widgetSession = (page: Page, agentId: string) =>
  page.evaluate((id) => {
    const raw = localStorage.getItem(`baynun_session_${id}`);
    return raw
      ? (JSON.parse(raw) as { conversationId: string; token: string })
      : null;
  }, agentId);

/**
 * A public widget endpoint called from the host page with the widget's own
 * visitor token, as the hosted chat page calls it.
 */
const widgetCall = (
  page: Page,
  url: string,
  agentId: string,
  body: Record<string, unknown>,
) =>
  page.evaluate(
    async ({ url, body, agentId }) => {
      const raw = localStorage.getItem(`baynun_session_${agentId}`);
      const token = raw ? (JSON.parse(raw) as { token: string }).token : "";
      const res = await fetch(url, {
        method: "POST",
        credentials: "omit",
        headers: {
          "content-type": "application/json",
          "X-Visitor-Token": token,
        },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.text() };
    },
    { url, body, agentId },
  );

/** A workspace with a published agent through the API. */
const publishedAgent = async (page: Page, label: string) => {
  await page.goto(localized(pathsConfig.dashboard.user.index));
  const origin = new URL(page.url()).origin;
  const runId = Date.now().toString(36) + Math.floor(Math.random() * 1e3);
  const slug = `e2e-${label}-${runId}`;
  const org = await page.request.post("/api/auth/organization/create", {
    data: { name: `E2E ${label} ${runId}`, slug },
    headers: { origin },
  });
  expect(org.ok(), await org.text()).toBe(true);
  const { id } = (await org.json()) as { id: string };
  const agent = await page.request.post(`/api/organizations/${id}/agents`, {
    data: { name: "Clinic assistant" },
    headers: { origin },
  });
  expect(agent.status()).toBe(201);
  const agentId = ((await agent.json()) as { agent: { id: string } }).agent.id;
  const released = await page.request.post(
    `/api/organizations/${id}/agents/${agentId}/releases`,
    { data: {}, headers: { origin } },
  );
  expect(released.ok()).toBe(true);
  return { origin, id, slug, agentId };
};

for (const locale of ["ar", "en"] as const) {
  const t = translator(locale);
  const w = STRINGS[locale];
  const knowledge = KNOWLEDGE[locale];

  test(`launch journey (${locale}): agent → knowledge → widget answer → handoff → staff reply → lead → CSAT`, async ({
    page,
    browser,
  }) => {
    test.setTimeout(240_000);
    const runId = Date.now().toString(36) + Math.floor(Math.random() * 1e3);
    const slug = `e2e-launch-${locale}-${runId}`;
    const routes = pathsConfig.dashboard.organization(slug);
    const host = await startHostPage(locale);
    let appOrigin = "";
    const staffHealth = watchPageHealth(page);
    const staffFailures = watchFailedRequests(page, () => [appOrigin]);
    const visitorContext = await browser.newContext({
      locale,
      viewport: { width: 375, height: 812 },
    });
    const v = await visitorContext.newPage();
    const visitorHealth = watchPageHealth(v);
    const visitorFailures = watchFailedRequests(v, () => [
      appOrigin,
      host.origin,
    ]);

    try {
      // ── 1. Signed in (setup project), in a new workspace ──
      await page.goto(localized(pathsConfig.dashboard.user.index, locale));
      appOrigin = new URL(page.url()).origin;
      await expectLocale(page, locale);
      const created = await page.request.post("/api/auth/organization/create", {
        data: { name: `E2E Launch ${locale} ${runId}`, slug },
        headers: { origin: appOrigin },
      });
      expect(created.ok(), await created.text()).toBe(true);

      // ── 2. Create an agent ──
      await page.goto(localized(routes.agents.new, locale));
      await expectLocale(page, locale);
      await answerNoWebsite(page, t);
      const agentName = locale === "ar" ? "مساعد العيادة" : "Clinic assistant";
      // A name typed before React hydrates the form is reset on hydration,
      // and the submit then fails on an empty name. WebKit hydrates later
      // than Chromium (#381): fill and submit again until a create request
      // goes out, then only wait for the step to move on (never a second
      // agent).
      const nameField = page.getByLabel(t("agents.nameLabel"));
      let hasCreateRequest = false;
      const onCreateRequest = (request: Request) => {
        if (
          request.method() === "POST" &&
          /^\/api\/organizations\/[^/]+\/agents$/.test(
            new URL(request.url()).pathname,
          )
        ) {
          hasCreateRequest = true;
        }
      };
      page.on("request", onCreateRequest);
      await expect(async () => {
        if (hasCreateRequest) {
          await expect(page).toHaveURL(/[?&]step=knowledge\b/, {
            timeout: 5_000,
          });
          return;
        }
        await nameField.clear({ timeout: 2_000 });
        await nameField.fill(agentName, { timeout: 2_000 });
        await page
          .getByRole("radio", { name: t(`agents.create.language.${locale}`) })
          .check({ timeout: 2_000 });
        await page
          .getByRole("button", { name: t("agents.create.start.submit") })
          .click({ timeout: 2_000 });
        await expect(page).toHaveURL(/[?&]step=knowledge\b/, {
          timeout: 5_000,
        });
      }).toPass({ timeout: 30_000 });
      page.off("request", onCreateRequest);
      const agentId = new URL(page.url()).searchParams.get("agent") ?? "";
      expect(agentId).toBeTruthy();
      await expect(
        page.getByRole("heading", { name: t("agents.create.knowledge.title") }),
      ).toBeVisible();
      await expectTranslated(page, locale);

      // ── 3. Add knowledge (queued; the worker indexes the text) ──
      await page.goto(
        localized(`${routes.agents.knowledge(agentId)}?add=text`, locale),
      );
      await expectLocale(page, locale);
      const sheet = page.getByRole("dialog", {
        name: t("agents.sources.sheet.title"),
      });
      const panel = sheet.getByRole("tabpanel");
      await panel
        .getByLabel(t("agents.sources.text.nameLabel"))
        .fill(knowledge.title);
      await panel
        .getByLabel(t("agents.sources.text.contentLabel"))
        .fill(knowledge.content);
      await panel
        .getByRole("button", { name: t("agents.sources.text.submit") })
        .click();
      await expect(sheet).toBeHidden({ timeout: 30_000 });
      await expect(
        page.getByRole("listitem").filter({ hasText: knowledge.title }),
      ).toContainText(t("agents.sources.status.ready"));
      await expectTranslated(page, locale);

      // A stale review must never publish the newer draft.
      const workspace = (await created.json()) as { id: string };
      const refused = await page.request.post(
        `/api/organizations/${workspace.id}/agents/${agentId}/releases`,
        {
          headers: { origin: appOrigin },
          data: { expectedVersionId: "obsolete-version" },
        },
      );
      expect(refused.status()).toBe(409);

      // Publish, so the widget serves this agent.
      const published = page.waitForResponse(
        (res) =>
          res.url().endsWith(`/agents/${agentId}/releases`) &&
          res.request().method() === "POST",
      );
      const reviewButton = page.getByRole("button", {
        name: t("agents.review.title"),
      });
      await reviewButton.click();
      const review = page.getByRole("dialog", {
        name: new RegExp(t("agents.review.title")),
      });
      await expect(review).toContainText(t("agents.review.none"));
      await review
        .getByRole("button", { name: t("agents.review.cancel") })
        .click();
      await expect(review).toBeHidden();
      await reviewButton.click();
      await review.getByRole("button", { name: t("agents.publish") }).click();
      expect((await published).ok()).toBe(true);
      await expect(page.getByText(t("agents.releasePublished"))).toBeVisible();
      await expect(review).toBeHidden();
      // The review summary can also say "Live". Verify the agent badge (#241).
      const status = page.locator(
        '[data-slot="page-header"] [data-slot="badge"]',
      );
      await expect(status).toBeVisible();
      await expect(status).toHaveText(t("agents.agentStatus.active"));

      await page.goto(localized(routes.agents.releases(agentId), locale));
      await expect(
        page.getByRole("heading", { name: t("agents.review.history") }),
      ).toBeVisible();
      await expect(
        page
          .getByRole("listitem")
          .getByText(t("agents.review.live"), { exact: true }),
      ).toBeVisible();

      // ── 4. Allow the host page, embed the snippet, ask a question ──
      const hostName = new URL(host.origin).host;
      await page.goto(localized(routes.agents.deploy(agentId), locale));
      await expectLocale(page, locale);
      await page.getByLabel(t("agents.deploy.domainLabel")).fill(hostName);
      await page
        .getByRole("button", { name: t("agents.deploy.addDomain") })
        .click();
      await expect(
        page.getByText(t("agents.deploy.domainAdded")),
      ).toBeVisible();
      await expect(page.getByText(hostName, { exact: true })).toBeVisible();
      // The Website channel is picked by default; the code shows once the
      // platform is chosen.
      await page.getByLabel(t("agents.deploy.platform")).click();
      await page
        .getByRole("option", {
          name: t("agents.deploy.guides.html.name"),
          exact: true,
        })
        .click();
      const snippet = await page
        .getByLabel(
          t("agents.deploy.guideSnippetLabel", {
            platform: t("agents.deploy.guides.html.name"),
          }),
          { exact: true },
        )
        .innerText();
      expect(snippet).toContain(`data-agent-id="${agentId}"`);
      expect(snippet).toContain(`${appOrigin}/widget.js`);
      await expectTranslated(page, locale);
      host.serve(snippet);

      await v.goto(`${host.origin}/`);
      await v.getByRole("button", { name: w.open }).click();
      const chat = v.getByRole("dialog", { name: agentName });
      await expect(chat).toBeVisible();
      await expect(v.locator("#baynun-widget-root .w")).toHaveAttribute(
        "dir",
        locale === "ar" ? "rtl" : "ltr",
      );
      const input = chat.getByRole("textbox", { name: w.input });
      // Nothing to hand over before the first message.
      const askForPerson = chat.getByRole("button", { name: w.human });
      await expect(askForPerson).toBeHidden();
      await input.fill(knowledge.question);
      // The stored history (ids, citations) is held back until the
      // streamed answer is on screen, so the answer must come from the
      // stream, not from a later history read.
      let releaseHistory: () => void = noop;
      const historyGate = new Promise<void>((resolve) => {
        releaseHistory = resolve;
      });
      const history = `**/api/widget/${agentId}/conversations/*/messages*`;
      await v.route(history, async (route) => {
        await historyGate;
        await route.continue();
      });
      const streamed = v.waitForResponse((res) =>
        res.url().endsWith(`/api/widget/${agentId}/chat/stream`),
      );
      await input.press("Enter");
      const stream = await streamed;
      expect(stream.status()).toBe(200);
      // (The browser decodes this charset-less event stream as Latin-1, so
      // the Arabic words are compared in the widget; the stream must carry a
      // cited answer and finish.)
      const streamBody = await stream.text();
      const streamedText = streamBody
        .split("\n")
        .filter((line) => line.startsWith('data: {"type":"text-delta"'))
        .map((line) => (JSON.parse(line.slice(6)) as { delta: string }).delta)
        .join("");
      expect(streamedText).toMatch(/\S.*\[1\]$/);
      expect(streamBody).toContain("data: [DONE]");
      // Grounded: the source's own words, from the stream...
      const answers = chat.locator(".msg.assistant");
      await expect(answers).toHaveCount(1, { timeout: 30_000 });
      await expect(answers.first().getByText(knowledge.fact)).toBeVisible();
      // ...then attributed to the source once the history read lands.
      // (The route stays: once released it passes every read straight on.)
      releaseHistory();
      const citation = answers.first().locator(".src");
      await expect(citation).toBeVisible({ timeout: 30_000 });
      // A source pill per name, after a label read only by screen readers.
      await expect(citation.locator(".sr").first()).toHaveText(`${w.sources}:`);
      await expect(citation.locator(".sc")).toHaveText([knowledge.title]);
      await expect(answers).toHaveCount(1);
      await expect(chat.getByRole("alert")).toBeHidden();

      const session = await widgetSession(v, agentId);
      expect(session?.conversationId).toBeTruthy();
      const conversationId = session?.conversationId ?? "";
      const endpoint = (path: string) =>
        `${appOrigin}/api/widget/${agentId}/conversations/${conversationId}/${path}`;

      // ── 5. Handoff: the visitor asks for a person, by keyboard ──
      await expect(askForPerson).toBeVisible();
      await expect(askForPerson).toBeInViewport();
      await input.focus();
      await v.keyboard.press("Tab");
      await expect(askForPerson).toBeFocused();
      const escalated = v.waitForResponse(
        (res) =>
          res.url() === endpoint("escalate") &&
          res.request().method() === "POST",
      );
      await v.keyboard.press("Enter");
      expect((await escalated).status()).toBe(200);
      const waiting = chat.getByRole("status").filter({ hasText: w.waiting });
      await expect(waiting).toBeVisible();
      // A handoff is active: the control goes away.
      await expect(askForPerson).toBeHidden();

      // The visitor leaves contact details (endpoint, see top).
      const lead = {
        name: locale === "ar" ? "نورة العتيبي" : "Nora Alotaibi",
        email: `nora+${runId}@example.com`,
      };
      const captured = await widgetCall(v, endpoint("leads"), agentId, lead);
      expect(captured.status, captured.body).toBe(201);

      // Staff find it in the inbox, take over and reply.
      await page.goto(localized(routes.inbox.index, locale));
      await expectLocale(page, locale);
      const row = page
        .getByRole("list", { name: t("inbox.listLabel") })
        .getByRole("link");
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(t("inbox.handling.waiting"));
      await row.click();
      await expect(page).toHaveURL(new RegExp(`/inbox/${conversationId}$`));
      await expect(
        page.getByText(t("inbox.reason.user_request")),
      ).toBeVisible();
      await expect(
        page.getByRole("log").getByText(knowledge.question),
      ).toBeVisible();
      const actions = page.getByRole("group", {
        name: t("inbox.actionsLabel"),
      });
      await actions
        .getByRole("button", { name: t("inbox.actions.takeover") })
        .click();
      // The activity log can repeat the toast text during the same update.
      await expect(
        page.getByRole("heading", {
          name: t("inbox.actionDone.takeover"),
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        chat.getByRole("status").filter({ hasText: w.handoff }),
      ).toBeVisible({ timeout: 45_000 });

      await page
        .getByLabel(t("inbox.composer.replyLabel"), { exact: true })
        .fill(STAFF_REPLY[locale]);
      await page
        .getByRole("button", { name: t("inbox.composer.send") })
        .click();
      await expect(
        page.getByRole("log").getByText(STAFF_REPLY[locale]),
      ).toBeVisible();
      await expectTranslated(page, locale);

      // The visitor sees the reply, labelled as from the team.
      const staffMessage = chat
        .locator(".msg.human")
        .filter({ hasText: STAFF_REPLY[locale] });
      await expect(staffMessage.getByText(STAFF_REPLY[locale])).toBeVisible({
        timeout: 45_000,
      });
      await expect(staffMessage.locator(".who")).toBeVisible();
      await expect(staffMessage.locator(".who")).toHaveText(w.team);
      // A person handles it now: no control to ask for one.
      await expect(askForPerson).toBeHidden();

      // ── 6. The lead is in Leads ──
      await page.goto(localized(routes.leads, locale));
      await expectLocale(page, locale);
      // The table at this width (the phone list is hidden).
      const leadRow = page
        .getByRole("table", { name: t("leads.tableLabel") })
        .getByRole("row")
        .filter({ has: page.getByRole("link", { name: lead.name }) });
      await expect(leadRow).toBeVisible();
      await expect(leadRow).toContainText(lead.email);
      await expectTranslated(page, locale);

      // ── 7. Resolve: the widget asks for a rating ──
      await page.goto(
        localized(routes.inbox.conversation(conversationId), locale),
      );
      await actions
        .getByRole("button", { name: t("inbox.actions.more") })
        .click();
      await page
        .getByRole("menuitem", { name: t("inbox.actions.resolve") })
        .click();
      await expect(
        page.getByRole("heading", {
          name: t("inbox.actionDone.resolve"),
          exact: true,
        }),
      ).toBeVisible();

      const csat = chat.getByRole("group", { name: w.csatAsk });
      await expect(csat).toBeVisible({ timeout: 45_000 });
      // Resolved: no control to ask for a person.
      await expect(askForPerson).toBeHidden();
      const rated = v.waitForResponse((res) => res.url().endsWith("/csat"));
      await csat.getByRole("button", { name: w.csatUp }).click();
      expect((await rated).status()).toBe(200);
      await expect(
        chat.getByRole("group", { name: w.csatThanks }),
      ).toBeVisible();
      await expect(
        chat.getByRole("button", { name: w.csatUp }),
      ).toHaveAttribute("aria-pressed", "true");

      // The rating is stored: a reload restores it from the server.
      await v.reload();
      await v.getByRole("button", { name: w.open }).click();
      await expect(
        chat.getByRole("group", { name: w.csatThanks }),
      ).toBeVisible();
      await expect(
        chat.getByRole("button", { name: w.csatUp }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(
        chat.getByRole("button", { name: w.csatDown }),
      ).toHaveAttribute("aria-pressed", "false");

      // ── Both pages stayed healthy over the whole journey ──
      expect(staffHealth.errors, "staff page errors").toEqual([]);
      expect(visitorHealth.errors, "visitor page errors").toEqual([]);
      expect(staffFailures, "staff failed requests").toEqual([]);
      expect(visitorFailures, "visitor failed requests").toEqual([]);
    } finally {
      await visitorContext.close();
      host.close();
      await deleteOrganization(page, slug);
    }
  });
}

// A handoff that leaves an email (the hosted chat's "Ask for a person")
// becomes the conversation's lead (#240).
test("a handoff with an email appears in Leads", async ({ page }) => {
  test.setTimeout(90_000);
  const { origin, id, slug, agentId } = await publishedAgent(page, "hlead");
  try {
    const turn = await page.request.post(`/api/widget/${agentId}/chat/stream`, {
      data: { messages: [{ role: "user", content: "Hello" }] },
      headers: { origin },
    });
    expect(turn.status()).toBe(200);
    const conversationId = turn.headers()["x-conversation-id"];
    const escalated = await page.request.post(
      `/api/widget/${agentId}/conversations/${conversationId}/escalate`,
      {
        data: { visitorEmail: "handoff-lead@example.com", visitorName: "Huda" },
        headers: {
          origin,
          "x-visitor-token": turn.headers()["x-visitor-token"] ?? "",
        },
      },
    );
    expect(escalated.status()).toBe(200);
    const leads = await page.request.get(`/api/organizations/${id}/leads`);
    const { leads: rows } = (await leads.json()) as {
      leads: { email: string | null; name: string | null }[];
    };
    expect(rows).toEqual([
      expect.objectContaining({
        email: "handoff-lead@example.com",
        name: "Huda",
      }),
    ]);
    // And the owner finds it in Leads.
    await page.goto(localized(pathsConfig.dashboard.organization(slug).leads));
    const t = translator("en");
    await expect(
      page
        .getByRole("table", { name: t("leads.tableLabel") })
        .getByRole("row")
        .filter({ has: page.getByRole("link", { name: "Huda" }) }),
    ).toContainText("handoff-lead@example.com");
  } finally {
    await deleteOrganization(page, slug);
  }
});

test("mobile review identifies live and draft versions and rejects a concurrent edit", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const t = translator("ar");
  const { id, slug, agentId, origin } = await publishedAgent(page, "review");
  const endpoint = `/api/organizations/${id}/agents/${agentId}`;
  const save = async (systemPrompt: string) => {
    const result = await page.request.patch(endpoint, {
      data: { systemPrompt },
      headers: { origin },
    });
    expect(result.ok()).toBe(true);
  };
  try {
    await save("رحّب بالعميل واشرح سياسة الاستبدال.");
    await page.goto(
      localized(
        pathsConfig.dashboard.organization(slug).agents.detail(agentId),
        "ar",
      ),
    );
    await expect(
      page.getByText(t("agents.review.testingLive", { number: 1 }), {
        exact: false,
      }),
    ).toBeVisible();
    await page.getByRole("button", { name: t("agents.review.title") }).click();
    const dialog = page.getByRole("dialog", {
      name: new RegExp(t("agents.review.title")),
    });
    await expect(dialog).toContainText(
      t("agents.review.version", { number: 2 }),
    );
    // The instructions are the only thing that changed: one row, and it opens.
    const changes = dialog.getByRole("list", {
      name: t("agents.review.changedSince", { number: 1 }),
    });
    await expect(changes.getByRole("listitem")).toHaveCount(1);
    await expect(
      changes.getByRole("button", { name: t("agents.review.instructions") }),
    ).toBeVisible();
    const publish = dialog.getByRole("button", { name: t("agents.publish") });
    await expect(publish).toBeEnabled();
    await expect
      .poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(0);
    await testInfo.attach("review-mobile.png", {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
    await save("عدّل التحية واسأل عن رقم الطلب.");
    const response = page.waitForResponse(
      (res) =>
        res.url().endsWith(endpoint + "/releases") &&
        res.request().method() === "POST",
    );
    // Slow agent details: the review reopens before the new version loads.
    await page.route(
      (url) => url.pathname === endpoint,
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.continue();
      },
    );
    await publish.click();
    expect((await response).status()).toBe(409);
    await expect(dialog.getByRole("alert")).toContainText(
      t("agents.review.changed"),
    );
    await expect(publish).toBeDisabled();
    await dialog
      .getByRole("button", { name: t("agents.review.cancel") })
      .click();
    await page.getByRole("button", { name: t("agents.review.title") }).click();
    await expect(dialog).toContainText(
      t("agents.review.version", { number: 3 }),
    );
  } finally {
    await deleteOrganization(page, slug);
  }
});
