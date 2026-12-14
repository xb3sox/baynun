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
  options: {
    preChat: boolean;
    onStream?: (route: Route) => Promise<boolean>;
    onRead?: (route: Route) => Promise<boolean>;
  },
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
          // A new conversation per new turn without one, like the API.
          "X-Conversation-Id":
            typeof body.conversationId === "string"
              ? body.conversationId
              : `conv-${streams.length}`,
          "X-Visitor-Token": `token-${streams.length}`,
        },
        body: 'data: {"type":"text-delta","delta":"Hi"}\n\ndata: {"type":"done"}\n\n',
      });
    }
    if (options.onRead && (await options.onRead(route))) return;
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

test("a history read still in flight at a user switch is dropped", async ({
  page,
}) => {
  let reads = 0;
  let release: (() => void) | undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let pollStarted = false;
  const streams = await stubSiteAndApi(page, {
    preChat: false,
    onRead: async (route) => {
      if (!route.request().url().includes("/conversations/conv-1/")) {
        return false;
      }
      reads += 1;
      if (reads === 1) return false;
      // A's next poll answers only after the site switched to B.
      pollStarted = true;
      await released;
      await route.fulfill({
        headers: CORS,
        json: {
          messages: [
            { id: "m-a", senderType: "visitor", content: "A private" },
            { id: "m-b", senderType: "ai", content: "A answer" },
          ],
        },
      });
      return true;
    },
  });
  await page.goto(SITE);
  await page.getByRole("button", { name: "Open chat" }).click();
  await sendMessage(page, "hello from A");
  await expect.poll(() => streams.length).toBe(1);
  await expect.poll(() => pollStarted, { timeout: 15_000 }).toBe(true);

  await page.evaluate(() => {
    const config = (window as { WasilWidgetConfig?: { identity?: unknown } })
      .WasilWidgetConfig;
    if (config) config.identity = { userId: "user-b", signature: "bb" };
  });
  await sendMessage(page, "hello from B");
  await expect.poll(() => streams.length).toBe(2);
  release?.();

  await page.waitForTimeout(500);
  await expect(page.getByText("A private")).toHaveCount(0);
  await expect(page.getByText("A answer")).toHaveCount(0);
});

test("a failed message's retry does not survive a user switch", async ({
  page,
}) => {
  const streams = await stubSiteAndApi(page, {
    preChat: false,
    onStream: async (route) => {
      await route.fulfill({ status: 500, headers: CORS, json: {} });
      return true;
    },
  });
  await page.goto(SITE);
  await page.getByRole("button", { name: "Open chat" }).click();
  await sendMessage(page, "A only");
  await expect.poll(() => streams.length).toBe(1);
  const retry = page.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();

  await page.evaluate(() => {
    const config = (window as { WasilWidgetConfig?: { identity?: unknown } })
      .WasilWidgetConfig;
    if (config) config.identity = { userId: "user-b", signature: "bb" };
  });
  // B clicks the retry A left behind: nothing of A's goes out as B.
  await retry.click();
  await expect(retry).toBeHidden();
  await expect(page.getByText("A only")).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(streams.filter((call) => call.user === "user-b")).toEqual([]);
});

test("a reply still streaming at a user switch leaves nothing of A's behind", async ({
  page,
}) => {
  let release: (() => void) | undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const streams = await stubSiteAndApi(page, {
    preChat: false,
    onStream: async (route) => {
      await released;
      // Cut off mid-answer: no done event.
      await route.fulfill({
        headers: {
          ...CORS,
          "content-type": "text/event-stream",
          "X-Conversation-Id": "conv-1",
          "X-Visitor-Token": "token-1",
        },
        body: 'data: {"type":"text-delta","delta":"Half"}\n\n',
      });
      return true;
    },
  });
  await page.goto(SITE);
  await page.getByRole("button", { name: "Open chat" }).click();
  await sendMessage(page, "A streaming");
  await expect.poll(() => streams.length).toBe(1);

  await page.evaluate(() => {
    const config = (window as { WasilWidgetConfig?: { identity?: unknown } })
      .WasilWidgetConfig;
    if (config) config.identity = { userId: "user-b", signature: "bb" };
  });
  release?.();

  // The turn's own follow-up read notices the switch: no retry of A's text
  // is offered to B, and A's messages are gone.
  await expect(page.getByText("A streaming")).toHaveCount(0, {
    timeout: 10_000,
  });
  await expect(page.getByRole("button", { name: "Try again" })).toBeHidden();
  await expect(page.getByText("Half")).toHaveCount(0);
  expect(streams.filter((call) => call.user === "user-b")).toEqual([]);
});

const switchToB = (page: Page) =>
  page.evaluate(() => {
    const config = (window as { WasilWidgetConfig?: { identity?: unknown } })
      .WasilWidgetConfig;
    if (config) config.identity = { userId: "user-b", signature: "bb" };
  });

test("an unsent draft does not survive a user switch", async ({ page }) => {
  const streams = await stubSiteAndApi(page, { preChat: false });
  await page.goto(SITE);
  await page.getByRole("button", { name: "Open chat" }).click();
  await sendMessage(page, "hello from A");
  await expect.poll(() => streams.length).toBe(1);
  const box = page.getByRole("textbox", { name: "Your message" });
  await box.fill("A draft");

  await switchToB(page);
  // The open panel's poll notices the switch and clears A's draft.
  await expect(box).toHaveValue("", { timeout: 15_000 });
});

test("a turn waiting on the restored history is dropped at a user switch", async ({
  page,
}) => {
  let release: (() => void) | undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let historyRequested = false;
  await page.addInitScript(() => {
    localStorage.setItem(
      "wasil_session_ag",
      JSON.stringify({
        conversationId: "conv-1",
        token: "token-1",
        savedAt: Date.now(),
      }),
    );
  });
  const streams = await stubSiteAndApi(page, {
    preChat: false,
    onRead: async (route) => {
      historyRequested = true;
      await released;
      await route.fulfill({ headers: CORS, json: { messages: [] } });
      return true;
    },
  });
  await page.goto(SITE);
  await page.getByRole("button", { name: "Open chat" }).click();
  await expect.poll(() => historyRequested).toBe(true);
  await sendMessage(page, "A pending");
  await switchToB(page);
  release?.();

  await page.waitForTimeout(800);
  expect(streams.filter((call) => call.user === "user-b")).toEqual([]);
  await expect(page.getByText("A pending")).toHaveCount(0);
});
