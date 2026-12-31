import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Page, Route } from "@playwright/test";

/**
 * The built widget.js on a stubbed host page and API (issue #514), so widget
 * behaviour is tested without the app or a signed-in user.
 */
const WIDGET = readFileSync(
  fileURLToPath(new URL("../../public/widget.js", import.meta.url)),
  "utf8",
);
export const SITE = "http://site.test/";
const API = "http://api.test";
export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-expose-headers":
    "X-Conversation-Id, X-Visitor-Token, X-Escalated, X-Out-Of-Hours",
};

export interface StreamCall {
  user: string | null;
  visitor: unknown;
  conversationId: unknown;
}

export async function stubSiteAndApi(
  page: Page,
  options: {
    preChat: boolean;
    site?: string;
    voice?: boolean;
    lang?: "ar" | "en";
    /** The agent's saved appearance, as the config endpoint returns it. */
    branding?: Record<string, unknown>;
    /** The business's own words while it is closed. */
    closedMessage?: string;
    onTranscribe?: (route: Route) => Promise<void>;
    onStream?: (route: Route) => Promise<boolean>;
    onRead?: (route: Route) => Promise<boolean>;
  },
): Promise<StreamCall[]> {
  const streams: StreamCall[] = [];
  await page.route(options.site ?? SITE, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><body>
<script>window.BaynunWidgetConfig = { identity: { userId: "user-a", signature: "aa" } };</script>
<script src="${API}/widget.js" data-agent-id="ag" data-host="${API}" data-lang="${options.lang ?? "en"}"></script>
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
            voice: options.voice === true,
            branding: options.branding,
            businessHoursStatus: options.closedMessage
              ? { isOpen: false, outOfHoursMessage: options.closedMessage }
              : { isOpen: true },
          },
        },
      });
    }
    if (url.includes("/voice/transcribe") && options.onTranscribe) {
      return options.onTranscribe(route);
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

export const sendMessage = async (page: Page, text: string) => {
  const box = page.getByRole("textbox").last();
  await box.fill(text);
  await box.press("Enter");
};

export const switchToB = (page: Page) =>
  page.evaluate(() => {
    const config = (window as { BaynunWidgetConfig?: { identity?: unknown } })
      .BaynunWidgetConfig;
    if (config) config.identity = { userId: "user-b", signature: "bb" };
  });
