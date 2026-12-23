import { expect, test } from "@playwright/test";
import { createServer } from "node:http";

import { watchPageHealth } from "../helpers/page-health";
import { DashboardPage } from "../pages/dashboard.page";

import type { Page } from "@playwright/test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Cross-origin framing of the hosted chat page (`/{locale}/chat/{workspace}/
 * {agent}`): its `frame-ancestors` lists the agent's allowed domains, so a
 * host page on an allowed origin can embed it in an iframe and one on any
 * other origin cannot. Both host pages are served by real servers on
 * 127.0.0.1 (a different origin from the app on localhost; both loopback,
 * so no local-network permission prompt).
 */
test("hosted chat renders in an iframe on an allowed origin only", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const runId = Date.now().toString(36);
  const dashboard = new DashboardPage(page);
  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(`E2E Framing ${runId}`);
  const origin = new URL(page.url()).origin;
  const orgId = await organizationId(page, slug);
  const agentSlug = `framing-${runId}`;
  const chatUrl = `${origin}/ar/chat/${slug}/${agentSlug}`;
  const servers: Server[] = [];

  try {
    const created = await page.request.post(
      `/api/organizations/${orgId}/agents`,
      { data: { name: "مساعد بينون", slug: agentSlug }, headers: { origin } },
    );
    expect(created.status()).toBe(201);
    const { agent } = (await created.json()) as { agent: { id: string } };
    const published = await page.request.post(
      `/api/organizations/${orgId}/agents/${agent.id}/releases`,
      { data: {}, headers: { origin } },
    );
    expect(published.ok()).toBe(true);

    const allowedOrigin = await hostPage(servers, chatUrl);
    const otherOrigin = await hostPage(servers, chatUrl);
    const domain = await page.request.post(
      `/api/organizations/${orgId}/agents/${agent.id}/domains`,
      { data: { domain: new URL(allowedOrigin).host }, headers: { origin } },
    );
    expect(domain.status()).toBe(201);

    // Allowed origin: the page names it in frame-ancestors and renders.
    const health = watchPageHealth(page);
    const framed = page.waitForResponse((res) => res.url() === chatUrl);
    await page.goto(`${allowedOrigin}/`);
    const policy = cspOf(await (await framed).allHeaders());
    expect(policy.ancestors).toContain(allowedOrigin);
    expect(policy.ancestors).not.toContain(otherOrigin);
    const chat = page.frameLocator("iframe");
    await expect(
      chat.getByRole("heading", { name: "مساعد بينون" }),
    ).toBeVisible();
    await expect(chat.locator("html")).toHaveAttribute("dir", "rtl");
    expect(health.errors).toEqual([]);

    // Any other origin: the browser refuses to render the page in the frame.
    const refused = page.waitForResponse((res) => res.url() === chatUrl);
    await page.goto(`${otherOrigin}/`);
    const otherPolicy = cspOf(await (await refused).allHeaders());
    expect(otherPolicy.ancestors).not.toContain(otherOrigin);
    test.skip(
      otherPolicy.reportOnly,
      "CSP_REPORT_ONLY is set: the browser only reports the framing.",
    );
    await expect(page.locator("body")).toHaveAttribute("data-loaded", "1");
    await expect(
      page.frameLocator("iframe").getByRole("heading", { name: "مساعد بينون" }),
    ).toHaveCount(0);
  } finally {
    for (const server of servers) server.close();
    await page.request
      .post("/api/auth/organization/delete", {
        data: { organizationId: orgId },
        headers: { origin },
      })
      .catch(() => undefined);
  }
});

/** Serves a page that frames `src`; resolves to the server's origin. */
const hostPage = async (servers: Server[], src: string) => {
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<iframe src="${src}" title="Chat" width="400" height="600" onload="document.body.dataset.loaded='1'"></iframe>
</body></html>`;
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const cspOf = (headers: Record<string, string>) => {
  const enforced = headers["content-security-policy"];
  const value = enforced ?? headers["content-security-policy-report-only"];
  const directive = (value ?? "")
    .split(";")
    .map((part) => part.trim().split(/\s+/))
    .find(([name]) => name === "frame-ancestors");
  return { ancestors: directive?.slice(1) ?? [], reportOnly: !enforced };
};

const organizationId = async (page: Page, slug: string) => {
  const list = await page.request.get("/api/auth/organization/list");
  const orgs = (await list.json()) as { id: string; slug: string }[];
  const id = orgs.find((org) => org.slug === slug)?.id;
  expect(id).toBeTruthy();
  return id ?? "";
};
