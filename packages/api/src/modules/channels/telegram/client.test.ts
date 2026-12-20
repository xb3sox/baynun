import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { createFetchTelegramClient } from "./client";
import { splitTelegramText } from "./outbound";

const TOKEN = "7123456789:AAHsecretsecretsecretsecretsecretse";

function fixture(name: string): unknown {
  return JSON.parse(
    readFileSync(
      new URL(`../../../test/fixtures/telegram/${name}.json`, import.meta.url),
      { encoding: "utf8" },
    ),
  );
}

/** A fetch that answers each call with one recorded Bot API response. */
function recorded(status: number, name: string) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push({
      url,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    });
    return new Response(JSON.stringify(fixture(name)), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, client: createFetchTelegramClient(fetchImpl) };
}

describe("plain-fetch Telegram client (recorded responses)", () => {
  it("reads getMe", async () => {
    const { calls, client } = recorded(200, "get-me");
    expect(await client.getMe(TOKEN)).toEqual({
      ok: true,
      value: {
        id: "7123456789",
        username: "baynun_support_bot",
        firstName: "Baynun Support",
      },
    });
    expect(calls[0]!.url).toBe(`https://api.telegram.org/bot${TOKEN}/getMe`);
  });

  it("registers the webhook with its secret and update kinds", async () => {
    const { calls, client } = recorded(200, "set-webhook");
    const result = await client.setWebhook(TOKEN, {
      url: "https://app.example.com/api/channels/telegram/webhook/c1",
      secretToken: "s3cret_token-value",
      allowedUpdates: ["message", "callback_query"],
    });
    expect(result).toEqual({ ok: true, value: true });
    expect(calls[0]).toEqual({
      url: `https://api.telegram.org/bot${TOKEN}/setWebhook`,
      body: {
        url: "https://app.example.com/api/channels/telegram/webhook/c1",
        secret_token: "s3cret_token-value",
        allowed_updates: ["message", "callback_query"],
        drop_pending_updates: true,
      },
    });
  });

  it("sends text with one inline button per row", async () => {
    const { calls, client } = recorded(200, "send-message");
    const result = await client.sendMessage(TOKEN, {
      chatId: "512345678",
      text: "We open at 9.",
      buttons: [
        { text: "Yes", callbackData: "b:0" },
        { text: "No", callbackData: "b:1" },
      ],
    });
    expect(result).toEqual({ ok: true, value: { messageId: 58 } });
    expect(calls[0]!.body).toEqual({
      chat_id: "512345678",
      text: "We open at 9.",
      reply_markup: {
        inline_keyboard: [
          [{ text: "Yes", callback_data: "b:0" }],
          [{ text: "No", callback_data: "b:1" }],
        ],
      },
    });
  });

  it("sends a photo by URL with its caption", async () => {
    const { calls, client } = recorded(200, "send-photo");
    expect(
      await client.sendPhoto(TOKEN, {
        chatId: "512345678",
        photoUrl: "https://cdn.example.com/menu.jpg",
        caption: "Our menu",
      }),
    ).toEqual({ ok: true, value: { messageId: 59 } });
    expect(calls[0]!.body).toEqual({
      chat_id: "512345678",
      photo: "https://cdn.example.com/menu.jpg",
      caption: "Our menu",
    });
  });

  it("maps Telegram's errors to stable codes without the token", async () => {
    const cases: Array<[number, string, Record<string, unknown>]> = [
      [401, "error-unauthorized", { kind: "permanent", code: "unauthorized" }],
      [403, "error-blocked", { kind: "permanent", code: "blocked" }],
      [
        429,
        "error-rate-limited",
        { kind: "retryable", code: "rate_limited", retryAfterSec: 7 },
      ],
      [400, "error-bad-webhook", { kind: "permanent", code: "bad_request" }],
    ];
    for (const [status, name, expected] of cases) {
      const { client } = recorded(status, name);
      const result = await client.sendMessage(TOKEN, {
        chatId: "1",
        text: "x",
      });
      expect(result).toMatchObject({ ok: false, ...expected });
      expect(JSON.stringify(result)).not.toContain(TOKEN);
    }
  });

  it("treats a lost connection as ambiguous and never leaks the URL", async () => {
    const client = createFetchTelegramClient(async (url) => {
      throw new TypeError(`fetch failed: ${url}`);
    });
    const result = await client.sendMessage(TOKEN, { chatId: "1", text: "x" });
    expect(result).toMatchObject({
      ok: false,
      kind: "ambiguous",
      code: "network_error",
    });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("downloads a file through getFile, within the size cap", async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff]);
    const urls: string[] = [];
    const client = createFetchTelegramClient(async (url) => {
      urls.push(url);
      if (url.includes("/getFile")) {
        return new Response(JSON.stringify(fixture("get-file")));
      }
      return new Response(bytes);
    });
    const result = await client.downloadFile(TOKEN, "file-1", 1024);
    expect(result).toEqual({
      ok: true,
      value: { bytes, filePath: "photos/file_12.jpg" },
    });
    expect(urls[1]).toBe(
      `https://api.telegram.org/file/bot${TOKEN}/photos/file_12.jpg`,
    );
    expect(await client.downloadFile(TOKEN, "file-1", 10)).toMatchObject({
      ok: false,
      code: "file_too_large",
    });
  });
});

describe("splitTelegramText", () => {
  it("keeps short text whole and splits long text at a break", () => {
    expect(splitTelegramText("hello")).toEqual(["hello"]);
    const parts = splitTelegramText(`${"a".repeat(30)} ${"b".repeat(30)}`, 40);
    expect(parts).toEqual(["a".repeat(30), "b".repeat(30)]);
    expect(splitTelegramText("c".repeat(90), 40)).toEqual([
      "c".repeat(40),
      "c".repeat(40),
      "c".repeat(10),
    ]);
  });
});
