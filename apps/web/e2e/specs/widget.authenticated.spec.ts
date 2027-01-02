import { expect, test } from "@playwright/test";
import { createServer } from "node:http";

import { DashboardPage } from "../pages/dashboard.page";

import type { Page } from "@playwright/test";
import type { AddressInfo } from "node:net";

/**
 * The embed contract from the Deploy tab, on a cross-origin host page with
 * hostile global CSS, served by a real server on 127.0.0.1 (a different origin
 * from the app on localhost; both loopback, so no local-network permission
 * prompt) and added to the agent's allowed domains. Without
 * a working provider the server answers 5xx and the widget must show its
 * translated error and retry; with one, a stored reply and a follow-up turn.
 */
test("embedded widget opens in Arabic, right-to-left, and answers or shows its error state", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const runId = Date.now().toString(36);
  const dashboard = new DashboardPage(page);
  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(`E2E Widget ${runId}`);
  const origin = new URL(page.url()).origin;
  const orgId = await organizationId(page, slug);
  let hostServer: ReturnType<typeof createServer> | undefined;
  let refusedServer: ReturnType<typeof createServer> | undefined;

  try {
    const created = await page.request.post(
      `/api/organizations/${orgId}/agents`,
      {
        data: { name: "مساعد بينون", slug: `widget-${runId}` },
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

    const html = `<!doctype html><html lang="ar"><head><meta charset="utf-8">
<style>* { all: unset; font-size: 40px !important; } body { direction: ltr; }</style>
</head><body><p>Host page</p>
<script src="${origin}/widget.js" data-agent-id="${agent.id}" data-theme="light" defer></script>
</body></html>`;
    hostServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    const server = hostServer;
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const hostOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const domain = await page.request.post(
      `/api/organizations/${orgId}/agents/${agent.id}/domains`,
      { data: { domain: new URL(hostOrigin).host }, headers: { origin } },
    );
    expect(domain.status()).toBe(201);
    await page.goto(`${hostOrigin}/`);

    const launcher = page.getByRole("button", { name: "افتح المحادثة" });
    await expect(launcher).toBeVisible({ timeout: 15_000 });

    // The allowlisted embed is recorded for the Deploy tab (issue #171).
    const activity = await page.request.get(
      `/api/organizations/${orgId}/agents/${agent.id}/widget-activity`,
      { headers: { origin } },
    );
    expect(activity.ok()).toBe(true);
    const { embed } = (await activity.json()) as {
      embed: { origin: string } | null;
    };
    expect(embed?.origin).toBe(hostOrigin);
    // No custom brand colour: the Baynun indigo token, not a server default.
    await expect(launcher).toHaveCSS("background-color", "rgb(43, 39, 136)");
    await launcher.click();

    const dialog = page.getByRole("dialog", { name: "مساعد بينون" });
    await expect(dialog).toBeVisible();
    await expect(page.locator("#baynun-widget-root .w")).toHaveAttribute(
      "dir",
      "rtl",
    );
    const input = dialog.getByRole("textbox", { name: "رسالتك" });
    await expect(input).toBeFocused();
    // Host CSS does not reach inside the shadow root.
    await expect(input).toHaveCSS("font-size", "16px");

    await input.fill("ما هي ساعات العمل؟ What are your hours?");
    const streamed = page.waitForResponse((res) =>
      res.url().endsWith("/chat/stream"),
    );
    await input.press("Enter");
    const stream = await streamed;
    await expect(dialog.locator(".msg.user")).toContainText("ساعات العمل");
    const replies = dialog.locator(".msg.assistant");
    const alert = dialog.getByRole("alert");

    if (stream.status() !== 200) {
      // No usable model/embedding provider (CI uses placeholder keys): the
      // server answers 5xx and the widget shows its translated error state.
      expect(stream.status()).toBeGreaterThanOrEqual(500);
      await expect(alert).toContainText("حدث خطأ");
      const retry = alert.getByRole("button", { name: "إعادة المحاولة" });
      await expect(retry).toBeVisible();
      await expect(dialog.locator(".msg.user.failed")).toHaveCount(1);
      // Retry resends the same turn without duplicating the bubble.
      const retried = page.waitForResponse((res) =>
        res.url().endsWith("/chat/stream"),
      );
      await retry.click();
      if ((await retried).ok()) {
        await expect(replies).toHaveCount(1, { timeout: 30_000 });
        await expect(alert).toBeHidden();
      } else {
        await expect(retry).toBeVisible();
      }
      await expect(dialog.locator(".msg.user")).toHaveCount(1);
      await expect(input).toHaveValue("");
    } else {
      await expect(replies).toHaveCount(1, { timeout: 30_000 });
      await expect(replies.first()).toHaveText(/\S/);
      await expect(alert).toBeHidden();
      const conversationId = () =>
        page.evaluate((id) => {
          const raw = localStorage.getItem(`baynun_session_${id}`);
          return raw
            ? (JSON.parse(raw) as { conversationId: string }).conversationId
            : null;
        }, agent.id);
      const first = await conversationId();
      expect(first).toBeTruthy();

      // A follow-up turn reuses the conversation, so it needs the issued
      // token (a rejected token would start a new conversation).
      await input.fill("Thanks!");
      // Enabled once the first answer has finished streaming.
      await expect(dialog.getByRole("button", { name: "إرسال" })).toBeEnabled({
        timeout: 30_000,
      });
      await input.press("Enter");
      await expect(replies).toHaveCount(2, { timeout: 30_000 });
      await expect(replies.nth(1)).toHaveText(/\S/);
      await expect(alert).toBeHidden();
      expect(await conversationId()).toBe(first);
    }

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(launcher).toBeFocused();

    // Same snippet on a non-allowlisted origin (another port): refused, and
    // the recorded embed stays on the allowlisted site.
    refusedServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    const refused = refusedServer;
    await new Promise<void>((resolve) =>
      refused.listen(0, "127.0.0.1", resolve),
    );
    const refusedOrigin = `http://127.0.0.1:${(refused.address() as AddressInfo).port}`;
    const refusedConfig = page.waitForResponse((res) =>
      res.url().endsWith(`/api/widget/${agent.id}/config`),
    );
    await page.goto(`${refusedOrigin}/`);
    expect((await refusedConfig).status()).toBe(403);
    const after = await page.request.get(
      `${origin}/api/organizations/${orgId}/agents/${agent.id}/widget-activity`,
      { headers: { origin } },
    );
    expect(
      ((await after.json()) as { embed: { origin: string } | null }).embed
        ?.origin,
    ).toBe(hostOrigin);
  } finally {
    hostServer?.close();
    refusedServer?.close();
    await page.request
      .post("/api/auth/organization/delete", {
        data: { organizationId: orgId },
        headers: { origin },
      })
      .catch(() => undefined);
  }
});

const organizationId = async (page: Page, slug: string) => {
  const list = await page.request.get("/api/auth/organization/list");
  const orgs = (await list.json()) as { id: string; slug: string }[];
  const id = orgs.find((org) => org.slug === slug)?.id;
  expect(id).toBeTruthy();
  return id ?? "";
};
