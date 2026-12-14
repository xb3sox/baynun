import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Page, Route } from "@playwright/test";

/**
 * Signed website users (issue #514), on the built widget.js against a
 * stubbed API: a single-page site that switches users without a reload must
 * not carry the first user's conversation or pre-chat answers to the next.
 */
const WIDGET = readFileSync(
  fileURLToPath(new URL("../../public/widget.js", import.meta.url)),
  "utf8",
);
const SITE = "http://site.test/";
const API = "http://api.test";
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-expose-headers": "X-Conversation-Id, X-Visitor-Token",
};

interface StreamCall {
  user: string | null;
  visitor: unknown;
  conversationId: unknown;
}

async function stubSiteAndApi(
  page: Page,
  options: { preChat: boolean; onStream?: (route: Route) => Promise<boolean> },
): Promise<StreamCall[]> {
  const streams: StreamCall[] = [];
  await page.route(SITE, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><body>
<script>window.WasilWidgetConfig = { identity: { userId: "user-a", signature: "aa" } };</script>
<script src="${API}/widget.js" data-agent-id="ag" data-host="${API}" data-lang="en"></script>
</body></html>`,
    }),
  );
  await page.route(`${API}/**`, async (route) => {
    const request = route.request();
    const url = request.url();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: CORS });
    }
    if (url.endsWith("/widget.js")) {
      return route.fulfill({ contentType: "text/javascript", body: WIDGET });
    }
    if (url.endsWith("/config")) {
      return route.fulfill({
        headers: CORS,
        json: {
          agent: {
            name: "Bot",
            preChatForm: options.preChat
              ? { fields: [{ key: "name", required: true }] }
              : null,
          },
        },
      });
    }
    if (url.includes("/chat/stream")) {
      const body = JSON.parse(request.postData() ?? "{}") as Record<
        string,
        unknown
      >;
      streams.push({
        user: request.headers()["x-widget-user-id"] ?? null,
        visitor: body.visitor ?? null,
        conversationId: body.conversationId ?? null,
      });
      if (options.onStream && (await options.onStream(route))) return;
      return route.fulfill({
        headers: {
          ...CORS,
          "content-type": "text/event-stream",
          "X-Conversation-Id": "conv-1",
          "X-Visitor-Token": "token-1",
        },
        body: 'data: {"type":"text-delta","delta":"Hi"}\n\ndata: {"type":"done"}\n\n',
      });
    }
    return route.fulfill({ headers: CORS, json: { messages: [] } });
  });
  return streams;
}

const sendMessage = async (page: Page, text: string) => {
  const box = page.getByRole("textbox").last();
  await box.fill(text);
  await box.press("Enter");
};

test("a user switch without a reload drops the old user's conversation and pre-chat answers", async ({
  page,
}) => {
  const streams = await stubSiteAndApi(page, { preChat: true });
  await page.goto(SITE);
  await page.getByRole("button", { name: "Open chat" }).click();
  await page.getByLabel("Name").fill("Alice");
  await page.getByRole("button", { name: "Start chat" }).click();
  await sendMessage(page, "hello from A");
  await expect.poll(() => streams.length).toBe(1);
  expect(streams[0]).toMatchObject({
    user: "user-a",
    visitor: { name: "Alice" },
  });

  await page.evaluate(() => {
    const config = (window as { WasilWidgetConfig?: { identity?: unknown } })
      .WasilWidgetConfig;
    if (config) config.identity = { userId: "user-b", signature: "bb" };
  });

  // The next request (here the open panel's poll) notices the switch: B is
  // asked for their own details and nothing of A's stays or goes out.
  await expect(page.getByLabel("Name")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel("Name")).toHaveValue("");
  await expect(page.getByText("hello from A")).toHaveCount(0);
  expect(streams.filter((call) => call.user === "user-b")).toEqual([]);
});

test("a 409 identity mismatch starts a new conversation", async ({ page }) => {
  let mismatched = false;
  const streams = await stubSiteAndApi(page, {
    preChat: false,
    onStream: async (route) => {
      const body = JSON.parse(route.request().postData() ?? "{}") as {
        conversationId?: string;
      };
      if (body.conversationId && !mismatched) {
        mismatched = true;
        await route.fulfill({
          status: 409,
          headers: CORS,
          json: { code: "widget.identity_mismatch" },
        });
        return true;
      }
      return false;
    },
  });
  await page.goto(SITE);
  await page.getByRole("button", { name: "Open chat" }).click();
  await sendMessage(page, "first");
  await expect.poll(() => streams.length).toBe(1);
  await sendMessage(page, "second");

  // Refused on the stored conversation, then resent once without it.
  await expect.poll(() => streams.length).toBe(3);
  expect(streams[1]?.conversationId).toBe("conv-1");
  expect(streams[2]?.conversationId).toBeNull();
});
