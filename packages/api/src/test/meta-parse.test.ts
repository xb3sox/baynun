/**
 * Issue #107: the pure parts of the Messenger and Instagram channel. Webhook
 * parsing over recorded deliveries (fixtures/meta), Graph error mapping, the
 * OAuth state, text splitting and thread keys. No database, no network.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  createFetchMetaClient,
  mapMetaError,
} from "../modules/channels/meta/client";
import {
  createMetaOAuthState,
  metaOAuthNonceMatches,
  verifyMetaOAuthState,
} from "../modules/channels/meta/config";
import { splitMetaText } from "../modules/channels/meta/outbound";
import { parseMetaWebhook } from "../modules/channels/meta/parse";
import { redactMetaOAuthCode } from "../modules/channels/meta/router";
import {
  metaThreadKey,
  parseMetaThreadKey,
} from "../modules/channels/meta/secrets";

function fixture(name: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`./fixtures/meta/${name}.json`, import.meta.url), {
      encoding: "utf8",
    }),
  );
}

const SECRET = "meta-app-secret-0123456789abcdef";

const pageDelivery = (event: object) => ({
  object: "page",
  entry: [{ id: "104830228123456", messaging: [event] }],
});

const graphError = (code: number) => ({ error: { code, message: "x" } });

const accountPage = (id: string) => ({
  id,
  name: `Page ${id}`,
  access_token: `token-${id}`,
});

describe("parseMetaWebhook", () => {
  it("reads a Messenger text DM", () => {
    expect(parseMetaWebhook(fixture("webhook-messenger-text"))).toEqual([
      expect.objectContaining({
        platform: "messenger",
        accountId: "104830228123456",
        senderId: "6743219876543210",
        type: "text",
        content: "متى تفتحون؟",
        aiText: "متى تفتحون؟",
      }),
    ]);
  });

  it("reads an Instagram text DM and keeps an image as a placeholder", () => {
    const [text] = parseMetaWebhook(fixture("webhook-instagram-text"));
    expect(text).toMatchObject({
      platform: "instagram",
      accountId: "17841400455012345",
      type: "text",
      content: "هل التوصيل متاح؟",
    });
    const [image] = parseMetaWebhook(fixture("webhook-instagram-image"));
    expect(image).toMatchObject({
      platform: "instagram",
      type: "image",
      content: "[image]",
      aiText: null,
      details: { attachments: ["image"] },
    });
  });

  it("keeps a shared Instagram post as a shared post", () => {
    // Meta sends shared posts as `ig_post` attachments since 2026-02-01.
    const [post] = parseMetaWebhook(fixture("webhook-instagram-shared-post"));
    expect(post).toMatchObject({
      platform: "instagram",
      type: "ig_post",
      content: "[shared post]",
      aiText: null,
      details: { attachments: ["ig_post"] },
    });
  });

  it("reads quick-reply and postback presses as buttons", () => {
    const [quick] = parseMetaWebhook(fixture("webhook-messenger-quick-reply"));
    expect(quick).toMatchObject({
      type: "button",
      content: "الرياض",
      details: { payload: "qr:0" },
    });
    const [postback] = parseMetaWebhook(fixture("webhook-messenger-postback"));
    expect(postback).toMatchObject({
      type: "button",
      content: "ابدأ",
      eventKey: "m_1457764197620:41d102a3e1ae206a40",
      details: { payload: "GET_STARTED", postback: true },
    });
  });

  it("ignores echoes, reads, deliveries and unknown objects", () => {
    expect(parseMetaWebhook(fixture("webhook-messenger-echo-read"))).toEqual(
      [],
    );
    expect(
      parseMetaWebhook({
        ...(fixture("webhook-messenger-text") as object),
        object: "whatsapp_business_account",
      }),
    ).toEqual([]);
    expect(parseMetaWebhook(null)).toEqual([]);
    expect(parseMetaWebhook({ object: "page", entry: "nope" })).toEqual([]);
  });

  it("drops events addressed to another account or from a bad sender id", () => {
    const base = {
      sender: { id: "6743219876543210" },
      recipient: { id: "104830228123456" },
      timestamp: 1765280000000,
      message: { mid: "m_1", text: "hi" },
    };
    expect(parseMetaWebhook(pageDelivery(base))).toHaveLength(1);
    expect(
      parseMetaWebhook(pageDelivery({ ...base, recipient: { id: "999999" } })),
    ).toEqual([]);
    expect(
      parseMetaWebhook(pageDelivery({ ...base, sender: { id: "../x" } })),
    ).toEqual([]);
    expect(
      parseMetaWebhook(
        pageDelivery({ ...base, message: { mid: "m_2", is_deleted: true } }),
      ),
    ).toEqual([]);
  });
});

describe("mapMetaError", () => {
  it.each([
    ["error-invalid-token", 400, "unauthorized", "permanent"],
    ["error-outside-window", 400, "outside_service_window", "permanent"],
    ["error-code-used", 400, "bad_request", "permanent"],
  ] as const)("maps %s to %s", (name, status, code, kind) => {
    const body = fixture(name) as Record<string, unknown>;
    expect(mapMetaError(status, body)).toMatchObject({ ok: false, code, kind });
  });

  it("retries throttling and Meta's own failures only", () => {
    expect(mapMetaError(400, graphError(613))).toMatchObject({
      code: "rate_limited",
      kind: "retryable",
    });
    expect(mapMetaError(500, graphError(2))).toMatchObject({
      code: "provider_error",
      kind: "retryable",
    });
    expect(mapMetaError(403, graphError(200))).toMatchObject({
      code: "permission_denied",
      kind: "permanent",
    });
    expect(mapMetaError(400, graphError(551))).toMatchObject({
      code: "recipient_unavailable",
    });
    expect(mapMetaError(502, null)).toMatchObject({ code: "provider_error" });
  });
});

describe("listPages", () => {
  it("follows Graph's paging cursor and stops when there is no next page", async () => {
    const afters: (string | null)[] = [];
    const client = createFetchMetaClient(async (url) => {
      const after = new URL(url).searchParams.get("after");
      afters.push(after);
      return Response.json(
        after
          ? { data: [accountPage("222")], paging: { cursors: { after: "c2" } } }
          : {
              data: [accountPage("111")],
              paging: {
                cursors: { after: "c1" },
                next: "https://graph.facebook.com/next",
              },
            },
      );
    });
    const result = await client.listPages("user-token");
    expect(result.ok && result.value.map((p) => p.id)).toEqual(["111", "222"]);
    expect(afters).toEqual([null, "c1"]);
  });
});

describe("OAuth state", () => {
  const input = { workspaceId: "ws-1", userId: "user-1", agentId: "agent-1" };

  it("round-trips, and refuses a forged, re-signed or expired state", () => {
    const now = Date.now();
    const { state } = createMetaOAuthState(input, SECRET, now);
    expect(verifyMetaOAuthState(state, SECRET, now)).toMatchObject(input);

    const [, signature] = state.split(".");
    const forged = Buffer.from(
      JSON.stringify({
        ...input,
        workspaceId: "ws-2",
        nonce: "0123456789abcdef0123",
        expiresAt: now + 60_000,
      }),
    ).toString("base64url");
    expect(verifyMetaOAuthState(`${forged}.${signature}`, SECRET, now)).toBe(
      null,
    );
    expect(verifyMetaOAuthState(state, `${SECRET}x`, now)).toBe(null);
    expect(verifyMetaOAuthState(state, SECRET, now + 11 * 60 * 1000)).toBe(
      null,
    );
    expect(verifyMetaOAuthState("garbage", SECRET, now)).toBe(null);
  });

  it("works only with the nonce cookie of the browser that started it", () => {
    const { state, nonce } = createMetaOAuthState(input, SECRET);
    const parsed = verifyMetaOAuthState(state, SECRET);
    expect(parsed?.nonce).toBe(nonce);
    expect(metaOAuthNonceMatches(parsed!, nonce)).toBe(true);
    expect(metaOAuthNonceMatches(parsed!, undefined)).toBe(false);
    expect(metaOAuthNonceMatches(parsed!, `${nonce}x`)).toBe(false);
    expect(
      metaOAuthNonceMatches(parsed!, createMetaOAuthState(input, SECRET).nonce),
    ).toBe(false);
  });
});

describe("helpers", () => {
  it("splits long text at word breaks within the limit", () => {
    const parts = splitMetaText(`${"word ".repeat(450)}end`, 1000);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(1000);
    expect(parts.join(" ").replace(/\s+/g, " ")).toBe(
      `${"word ".repeat(450)}end`.replace(/\s+/g, " "),
    );
  });

  it("keys threads by platform, channel and customer id", () => {
    const key = metaThreadKey("instagram", "chan_1", "1234567890");
    expect(key).toBe("ig:chan_1:1234567890");
    expect(parseMetaThreadKey(key)).toEqual({
      platform: "instagram",
      channelId: "chan_1",
      recipientId: "1234567890",
    });
    expect(parseMetaThreadKey("tg:chan_1:1234567890")).toBe(null);
    expect(parseMetaThreadKey("fb:chan_1:not-a-psid")).toBe(null);
  });

  it("redacts the OAuth code from request logs", () => {
    expect(
      redactMetaOAuthCode(
        "--> GET /api/channels/meta/oauth/callback?state=abc&code=AQD-secret 302",
      ),
    ).toBe(
      "--> GET /api/channels/meta/oauth/callback?state=abc&code=[REDACTED] 302",
    );
  });
});
