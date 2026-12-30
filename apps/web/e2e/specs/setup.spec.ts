import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { removeUser } from "../helpers/database";
import { signInNewPerson } from "../helpers/new-person";
import { deleteOrganization } from "../helpers/organization";
import { watchPageHealth } from "../helpers/page-health";
import { answerNoWebsite } from "../helpers/setup";
import { translator } from "../helpers/translations";

import type { Page } from "@playwright/test";

/**
 * The first run, from a new account to an agent that answers. Reading a
 * website is faked in the browser: there is no internet in E2E.
 */

const HOST = "rose-corner.example";
const SITE = `https://${HOST}/`;

type Reading = "pending" | "ready" | "failed";

/** Answers the source requests of the page; returns the switch. */
async function fakeSources(page: Page) {
  const state = { site: null as Reading | null, hasText: false, crawls: 0 };
  const source = (id: string, name: string, type: string, status: Reading) => ({
    id,
    name,
    type,
    status,
    totalChunks: status === "ready" ? 4 : 0,
    totalTokens: 100,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    metadata: type === "url" ? { seedUrl: SITE, pagesCount: 4 } : null,
    latestJob: {
      status: status === "ready" ? "completed" : status,
      error: status === "failed" ? "CRAWL_EMPTY" : null,
    },
    refreshFailed: false,
  });
  await page.route(/\/agents\/[^/]+\/sources(\/|\?|$)/, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() === "POST" && pathname.endsWith("/crawl")) {
      state.crawls += 1;
      state.site = "pending";
      await route.fulfill({
        status: 202,
        json: { sourceId: "site", jobId: "job" },
      });
      return;
    }
    if (request.method() === "POST" && pathname.endsWith("/inline")) {
      state.hasText = true;
      await route.fulfill({
        status: 202,
        json: { sourceId: "text", jobId: "job" },
      });
      return;
    }
    const sources = [
      ...(state.site ? [source("site", HOST, "url", state.site)] : []),
      ...(state.hasText ? [source("text", "Hours", "text", "ready")] : []),
    ];
    if (pathname.endsWith("/sources")) {
      await route.fulfill({ json: { sources } });
      return;
    }
    const one = sources.find(({ id }) => pathname.includes(`/${id}`));
    await route.fulfill({
      status: one ? 200 : 404,
      json: { source: one, job: { id: "job", ...one?.latestJob } },
    });
  });
  return state;
}

for (const locale of ["ar", "en"] as const) {
  test(`${locale}: a website, a tick, and the agent is there to try`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // A phone, where most owners start.
    await page.setViewportSize({ width: 390, height: 844 });
    const t = translator(locale);
    const { email } = await signInNewPerson(page, `setup-${locale}`);
    const sources = await fakeSources(page);
    const heading = (key: string) =>
      page.getByRole("heading", { level: 1, name: t(key), exact: true });
    // The address is kept left to right by marks around it.
    const status = (key: string) =>
      page
        .getByText(new RegExp(t(key, { host: `.?${HOST}.?` })))
        .filter({ visible: true })
        .first();
    let slug = "";

    try {
      const health = watchPageHealth(page);
      // The empty workspace list says nothing: it leads here.
      await page.goto(localized(pathsConfig.dashboard.user.index, locale));
      await expect(page).toHaveURL(new RegExp(`/${locale}/setup$`));

      await expect(heading("setup.site.title")).toBeVisible();
      await page.getByRole("textbox").fill(HOST);
      await page
        .getByRole("button", { name: t("setup.site.continue"), exact: true })
        .click();
      await expect(heading("agents.create.start.title")).toBeFocused();
      await expect(
        page.getByRole("textbox", { name: t("setup.details.businessName") }),
      ).toHaveValue("Rose Corner");
      const submit = page.getByRole("button", {
        name: t("agents.create.start.submit"),
      });
      await submit.click();
      await expect(page.getByRole("checkbox")).toBeFocused();
      expect(sources.crawls).toBe(0);
      await page.getByRole("checkbox").click();
      await submit.click();

      // ── The agent, while it still reads. ──
      const address = new RegExp(`/${locale}/setup/([^/?]+)\\?`);
      await expect(page).toHaveURL(address, { timeout: 20_000 });
      slug = address.exec(page.url())![1]!;
      await expect(heading("agents.create.preview.title")).toBeFocused();
      await expect(status("agents.create.website.readingTitle")).toBeVisible();
      await expect(page.getByLabel(t("agents.messageLabel"))).toBeVisible();

      // ── A refresh keeps the place and does not read twice. ──
      await page.reload();
      await expect(heading("agents.create.preview.title")).toBeVisible();
      await expect(status("agents.create.website.readingTitle")).toBeVisible();
      expect(sources.crawls).toBe(1);

      // ── The website cannot be read: a few facts do instead. ──
      sources.site = "failed";
      await expect(status("agents.create.website.failedTitle")).toBeVisible({
        timeout: 20_000,
      });
      await page
        .getByRole("button", { name: t("setup.try.writeBasics") })
        .filter({ visible: true })
        .first()
        .click();
      await expect(heading("agents.create.knowledge.title")).toBeFocused();
      await page
        .getByRole("textbox", { name: t("agents.sources.text.contentLabel") })
        .fill("9 am to 10 pm");
      await page
        .getByRole("button", { name: t("setup.basics.save"), exact: true })
        .click();
      await expect(heading("agents.create.preview.title")).toBeFocused();
      expect(sources.hasText).toBe(true);
      expect(health.errors).toEqual([]);
    } finally {
      if (slug) await deleteOrganization(page, slug);
      await removeUser(email);
    }
  });
}

test("an invited member skips the set-up and cannot make an agent", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const t = translator("en");
  const owner = await signInNewPerson(page, "setup-owner");
  const guest = await browser.newContext();
  const memberPage = await guest.newPage();
  let slug = "";
  let memberEmail = "";

  try {
    await answerNoWebsite(page, t);
    await page
      .getByRole("textbox", { name: t("setup.details.businessName") })
      .fill("E2E Tenancy");
    await page.getByRole("checkbox").click();
    await page
      .getByRole("button", { name: t("agents.create.start.submit") })
      .click();
    await expect(page).toHaveURL(/\/en\/setup\/[^/?]+\?/, { timeout: 20_000 });
    slug = new URL(page.url()).pathname.split("/").at(-1)!;
    const list = await page.request.get("/api/auth/organization/list");
    const [workspace] = (await list.json()) as { id: string }[];
    const agents = `/api/organizations/${workspace!.id}/agents`;

    // ── A stranger learns nothing about the workspace. ──
    const member = await signInNewPerson(memberPage, "setup-member");
    memberEmail = member.email;
    const refuse = async () => {
      const made = await memberPage.request.post(agents, {
        data: { name: "E2E Not allowed" },
        headers: { origin: member.origin },
      });
      expect(made.status()).toBe(403);
    };
    const setup = localized(pathsConfig.setup.organization(slug));
    await memberPage.goto(setup);
    await expect(memberPage).toHaveURL(/\/en\/setup$/);
    await refuse();

    // ── Invited: straight to the workspace, with nothing to accept. ──
    const invited = await page.request.post(
      "/api/auth/organization/invite-member",
      {
        data: {
          email: member.email,
          role: "member",
          organizationId: workspace!.id,
        },
        headers: { origin: owner.origin },
      },
    );
    expect(invited.status(), await invited.text()).toBe(200);
    const { id } = (await invited.json()) as { id: string };
    const accepted = await memberPage.request.post(
      "/api/auth/organization/accept-invitation",
      { data: { invitationId: id }, headers: { origin: member.origin } },
    );
    expect(accepted.status(), await accepted.text()).toBe(200);
    await memberPage.goto(localized(pathsConfig.setup.index));
    await expect(memberPage).toHaveURL(new RegExp(`/en/dashboard/${slug}$`));

    // ── A member may look, not set up; the server says the same. ──
    await memberPage.goto(setup);
    await expect(
      memberPage.getByRole("heading", { name: t("setup.denied.title") }),
    ).toBeVisible();
    await refuse();
  } finally {
    await guest.close();
    if (slug) await deleteOrganization(page, slug);
    if (memberEmail) await removeUser(memberEmail);
    await removeUser(owner.email);
  }
});
