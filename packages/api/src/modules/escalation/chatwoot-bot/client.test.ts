import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  computeChatwootSignature,
  handOffChatwootConversation,
  parseChatwootBotEvent,
  sendChatwootBotMessage,
  verifyChatwootSignature,
} from "./client";

import type { ChatwootHttpRequest } from "./client";

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(
      new URL(
        `../../../test/fixtures/chatwoot-bot/${name}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  ) as Record<string, unknown>;
}

const SECRET = "bot-secret-0123456789";
const NOW = new Date("2026-12-08T10:00:00Z");
const TS = String(Math.floor(NOW.getTime() / 1000));

describe("verifyChatwootSignature", () => {
  const rawBody = Buffer.from(
    JSON.stringify(fixture("message-created-incoming")),
  );
  const signature = `sha256=${createHmac("sha256", SECRET)
    .update(`${TS}.${rawBody.toString("utf8")}`)
    .digest("hex")}`;

  it("accepts Chatwoot's `<timestamp>.<body>` HMAC", () => {
    expect(computeChatwootSignature(SECRET, TS, rawBody)).toBe(signature);
    expect(
      verifyChatwootSignature({
        secret: SECRET,
        rawBody,
        signature,
        timestamp: TS,
        now: NOW,
      }),
    ).toBe(true);
  });

  it("rejects a changed body, a wrong secret or a missing header", () => {
    const base = {
      secret: SECRET,
      rawBody,
      signature,
      timestamp: TS,
      now: NOW,
    };
    expect(
      verifyChatwootSignature({
        ...base,
        rawBody: Buffer.from(`${rawBody.toString("utf8")} `),
      }),
    ).toBe(false);
    expect(verifyChatwootSignature({ ...base, secret: "other-secret" })).toBe(
      false,
    );
    expect(verifyChatwootSignature({ ...base, signature: undefined })).toBe(
      false,
    );
    expect(verifyChatwootSignature({ ...base, timestamp: undefined })).toBe(
      false,
    );
    // The body alone (no timestamp) is not what Chatwoot signs.
    const bodyOnly = `sha256=${createHmac("sha256", SECRET)
      .update(rawBody)
      .digest("hex")}`;
    expect(verifyChatwootSignature({ ...base, signature: bodyOnly })).toBe(
      false,
    );
  });

  it("rejects replays outside the 5 minute window", () => {
    const late = new Date(NOW.getTime() + 301_000);
    expect(
      verifyChatwootSignature({
        secret: SECRET,
        rawBody,
        signature,
        timestamp: TS,
        now: late,
      }),
    ).toBe(false);
    expect(
      verifyChatwootSignature({
        secret: SECRET,
        rawBody,
        signature,
        timestamp: `${TS}.5`,
        now: NOW,
      }),
    ).toBe(false);
  });
});

describe("parseChatwootBotEvent", () => {
  it("reads a customer message from a recorded webhook", () => {
    expect(parseChatwootBotEvent(fixture("message-created-incoming"))).toEqual({
      kind: "incoming",
      accountId: "1",
      messageId: "501",
      conversationId: "12",
      conversationStatus: "pending",
      contactId: "37",
      contactName: "Sara",
      content: "Do you deliver to Jeddah?",
      aiText: "Do you deliver to Jeddah?",
    });
  });

  it("skips the bot's own replies and private notes", () => {
    expect(
      parseChatwootBotEvent(fixture("message-created-outgoing-bot")),
    ).toMatchObject({ kind: "ignored", reason: "not_a_customer_message" });
    expect(
      parseChatwootBotEvent(fixture("message-created-private-note")),
    ).toMatchObject({ kind: "ignored", reason: "private_note" });
  });

  it("keeps a person's reply from the Chatwoot dashboard", () => {
    expect(
      parseChatwootBotEvent(fixture("message-created-outgoing-agent")),
    ).toEqual({
      kind: "agent_reply",
      accountId: "1",
      messageId: "504",
      conversationId: "12",
      content: "Hi Sara, this is Omar. I can help with the refund.",
    });
  });

  it("reads conversation status events", () => {
    expect(parseChatwootBotEvent(fixture("conversation-opened"))).toEqual({
      kind: "status",
      accountId: "1",
      conversationId: "12",
      status: "open",
    });
    expect(parseChatwootBotEvent(fixture("conversation-resolved"))).toEqual({
      kind: "status",
      accountId: "1",
      conversationId: "12",
      status: "resolved",
    });
  });

  it("stores media as a placeholder the AI does not answer", () => {
    const body = fixture("message-created-incoming");
    body.content = null;
    body.attachments = [{ file_type: "image" }];
    expect(parseChatwootBotEvent(body)).toMatchObject({
      kind: "incoming",
      content: "[image]",
      aiText: null,
    });
  });

  it("accepts integer message types, prefers display ids, strips controls", () => {
    const body = fixture("message-created-incoming");
    body.message_type = 0;
    body.content = "Hi‮there\u0007";
    body.conversation = {
      ...(body.conversation as object),
      id: 9001,
      display_id: 12,
    };
    expect(parseChatwootBotEvent(body)).toMatchObject({
      kind: "incoming",
      conversationId: "12",
      content: "Hithere",
    });
  });

  it("ignores unknown events and malformed bodies", () => {
    expect(
      parseChatwootBotEvent({ event: "webwidget_triggered", id: "" }),
    ).toMatchObject({ kind: "ignored", reason: "unsupported_event" });
    expect(
      parseChatwootBotEvent({ event: "message_created", id: "x" }),
    ).toMatchObject({ kind: "ignored", reason: "invalid_payload" });
    expect(parseChatwootBotEvent(null)).toMatchObject({ kind: "ignored" });
  });
});

describe("Chatwoot API calls", () => {
  const creds = {
    baseUrl: "https://chatwoot.example.com",
    accountId: "1",
    accessToken: "bot-token",
  };

  it("posts the reply and reads the created message id", async () => {
    const requests: ChatwootHttpRequest[] = [];
    const result = await sendChatwootBotMessage(
      async (req) => {
        requests.push(req);
        return {
          status: 200,
          body: JSON.stringify(fixture("api-message-created")),
        };
      },
      creds,
      "12",
      "Hello",
    );
    expect(result).toEqual({ ok: true, messageId: "502" });
    expect(requests[0]).toEqual({
      url: "https://chatwoot.example.com/api/v1/accounts/1/conversations/12/messages",
      method: "POST",
      headers: {
        "content-type": "application/json",
        api_access_token: "bot-token",
      },
      body: JSON.stringify({
        content: "Hello",
        message_type: "outgoing",
        private: false,
      }),
    });
  });

  it("reports HTTP, network and response failures without throwing", async () => {
    await expect(
      sendChatwootBotMessage(
        async () => ({ status: 401, body: "" }),
        creds,
        "12",
        "Hi",
      ),
    ).resolves.toEqual({ ok: false, code: "http_error", status: 401 });
    await expect(
      sendChatwootBotMessage(
        async () => {
          throw new Error("ECONNREFUSED");
        },
        creds,
        "12",
        "Hi",
      ),
    ).resolves.toEqual({ ok: false, code: "network_error", status: null });
    await expect(
      sendChatwootBotMessage(
        async () => ({ status: 200, body: "<html>" }),
        creds,
        "12",
        "Hi",
      ),
    ).resolves.toEqual({ ok: false, code: "invalid_response", status: null });
  });

  it("hands off by opening the conversation", async () => {
    const requests: ChatwootHttpRequest[] = [];
    const result = await handOffChatwootConversation(
      async (req) => {
        requests.push(req);
        return {
          status: 200,
          body: JSON.stringify(fixture("api-toggle-status")),
        };
      },
      creds,
      "12",
    );
    expect(result).toEqual({ ok: true });
    expect(requests[0]?.url).toBe(
      "https://chatwoot.example.com/api/v1/accounts/1/conversations/12/toggle_status",
    );
    expect(JSON.parse(requests[0]!.body)).toEqual({ status: "open" });
  });
});
