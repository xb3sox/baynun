/**
 * Issue #523 slice 2: Gmail and Graph mail APIs behind a fake `fetch`
 * serving fixtures. Nothing here reaches Google or Microsoft.
 */
import { describe, expect, it } from "vitest";

import {
  buildReplyMime,
  createMailboxMailClient,
  decodeEncodedWords,
} from "./mail-api";

import type { MailboxFetch } from "./providers";

const NOW = 1_800_000_000_000;
const TOPIC = "projects/baynun-test/topics/gmail-push";
const NOTIFY =
  "https://app.example.com/api/channels/email/mailbox/push/outlook";
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const GRAPH = "https://graph.microsoft.com/v1.0";

interface FakeCall {
  url: string;
  method: string;
  body: unknown;
  headers: Headers;
}

type Route = { status?: number; body?: unknown };

/** Answers from fixtures keyed by "METHOD url-prefix". */
function fakeFetch(routes: Record<string, Route>): {
  fetch: MailboxFetch;
  calls: FakeCall[];
} {
  const calls: FakeCall[] = [];
  const fetch: MailboxFetch = async (url, init) => {
    const method = init.method ?? "GET";
    const raw = init.body;
    calls.push({
      url,
      method,
      body: typeof raw === "string" ? JSON.parse(raw) : null,
      headers: new Headers(init.headers),
    });
    const key = Object.keys(routes)
      .filter((k) => {
        const [m, prefix] = k.split(" ");
        return m === method && prefix !== undefined && url.startsWith(prefix);
      })
      .sort((a, b) => b.length - a.length)[0];
    if (!key) throw new Error(`unexpected ${method} ${url}`);
    const route = routes[key];
    return new Response(
      route?.body === undefined ? null : JSON.stringify(route.body),
      { status: route?.status ?? 200 },
    );
  };
  return { fetch, calls };
}

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");

function graphMessageWithoutText(hasAttachments: boolean) {
  return {
    body: {
      isDraft: false,
      subject: "",
      hasAttachments,
      from: { emailAddress: { address: "omar@customer.example" } },
      body: { contentType: "text", content: "" },
      internetMessageId: "<file@customer.example>",
    },
  };
}

function gmailMessage(overrides: Record<string, unknown> = {}) {
  return {
    id: "m1",
    threadId: "t1",
    labelIds: ["INBOX", "UNREAD"],
    payload: {
      mimeType: "multipart/alternative",
      headers: [
        { name: "From", value: '"Sara Ali" <Sara@Customer.example>' },
        { name: "To", value: "support@shop.example" },
        { name: "Subject", value: "Opening hours?" },
        { name: "Message-ID", value: "<abc@customer.example>" },
        { name: "In-Reply-To", value: "<prev@shop.example>" },
        {
          name: "References",
          value: "<root@shop.example> <prev@shop.example>",
        },
      ],
      parts: [
        {
          mimeType: "text/plain",
          headers: [
            { name: "Content-Type", value: "text/plain; charset=UTF-8" },
          ],
          body: {
            data: b64("When do you open? شكرا\n\nOn Mon, X wrote:\n> old"),
          },
        },
        {
          mimeType: "text/html",
          body: { data: b64("<p>When do you open?</p>") },
        },
      ],
    },
    ...overrides,
  };
}

describe("RFC 2047 encoded words", () => {
  it("decodes B and Q words, joining adjacent ones", () => {
    expect(decodeEncodedWords("=?UTF-8?B?2LPYp9ix2Kk=?= <s@x.example>")).toBe(
      "سارة <s@x.example>",
    );
    expect(decodeEncodedWords("=?ISO-8859-1?Q?Caf=E9_ouvert?=")).toBe(
      "Café ouvert",
    );
    expect(decodeEncodedWords("=?UTF-8?Q?a?= =?UTF-8?Q?b?=")).toBe("ab");
    expect(decodeEncodedWords("plain")).toBe("plain");
  });
});

describe("Gmail mail client", () => {
  it("starts a watch on the INBOX and returns its history cursor", async () => {
    const { fetch, calls } = fakeFetch({
      [`POST ${GMAIL}/watch`]: {
        body: { historyId: "1234", expiration: String(NOW + 7 * 86_400_000) },
      },
    });
    const client = createMailboxMailClient(
      "gmail",
      { gmailTopic: TOPIC, outlookNotificationUrl: NOTIFY },
      fetch,
      () => NOW,
    );
    const registration = await client.startPush("tok", null);
    expect(registration).toEqual({
      subscriptionId: null,
      clientState: null,
      expiresAt: new Date(NOW + 7 * 86_400_000),
      cursor: "1234",
    });
    expect(calls[0]?.body).toEqual({
      topicName: TOPIC,
      labelIds: ["INBOX"],
      labelFilterBehavior: "INCLUDE",
    });
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer tok");
  });

  it("lists added INBOX messages across pages and returns the new cursor", async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${GMAIL}/history?startHistoryId=100&historyTypes=messageAdded&labelId=INBOX&maxResults=100&pageToken=p2`]:
        {
          body: {
            historyId: "130",
            history: [
              {
                id: "125",
                messagesAdded: [{ message: { id: "m3", labelIds: ["INBOX"] } }],
              },
            ],
          },
        },
      [`GET ${GMAIL}/history`]: {
        body: {
          historyId: "120",
          nextPageToken: "p2",
          history: [
            {
              id: "110",
              messagesAdded: [
                { message: { id: "m1", labelIds: ["INBOX"] } },
                { message: { id: "m1", labelIds: ["INBOX"] } },
                // Our own sent replies and drafts are never ingested.
                { message: { id: "m2", labelIds: ["SENT"] } },
              ],
            },
          ],
        },
      },
    });
    const client = createMailboxMailClient(
      "gmail",
      { gmailTopic: TOPIC },
      fetch,
    );
    // Each change resumes from the record before it.
    expect(await client.listChanges("tok", "100", new Date(NOW))).toEqual({
      changes: [
        { id: "m1", resumeAt: "100" },
        { id: "m3", resumeAt: "110" },
      ],
      cursor: "130",
    });
    expect(calls).toHaveLength(2);
  });

  it("stops at the page cap on the last record read, not the mailbox's id", async () => {
    let page = 0;
    const fetch: MailboxFetch = async () => {
      page += 1;
      return new Response(
        JSON.stringify({
          historyId: "9999",
          nextPageToken: `p${page + 1}`,
          history: [
            {
              id: String(100 + page),
              messagesAdded: [
                { message: { id: `m${page}`, labelIds: ["INBOX"] } },
              ],
            },
          ],
        }),
      );
    };
    const result = await createMailboxMailClient(
      "gmail",
      { gmailTopic: TOPIC },
      fetch,
    ).listChanges("tok", "100", new Date(NOW));
    expect(result).toMatchObject({ cursor: "105" });
  });

  it("reports an expired cursor (404) instead of failing", async () => {
    const client = createMailboxMailClient(
      "gmail",
      { gmailTopic: TOPIC },
      fakeFetch({ [`GET ${GMAIL}/history`]: { status: 404, body: {} } }).fetch,
    );
    expect(await client.listChanges("tok", "1", new Date(NOW))).toEqual({
      expired: true,
    });
  });

  it("reads a message as an inbound email with threading headers", async () => {
    const client = createMailboxMailClient(
      "gmail",
      { gmailTopic: TOPIC },
      fakeFetch({ [`GET ${GMAIL}/messages/m1`]: { body: gmailMessage() } })
        .fetch,
    );
    expect(await client.getMessage("tok", "m1")).toEqual({
      from: "sara@customer.example",
      fromName: "Sara Ali",
      subject: "Opening hours?",
      text: "When do you open? شكرا",
      messageId: "<abc@customer.example>",
      inReplyTo: "<prev@shop.example>",
      references: ["<root@shop.example>", "<prev@shop.example>"],
      isAutoSubmitted: false,
    });
  });

  it("reads a message that is only a file (#1062)", async () => {
    const headers = gmailMessage().payload.headers.filter(
      (h) => h.name !== "Subject",
    );
    const photo = gmailMessage({
      payload: {
        mimeType: "multipart/mixed",
        headers,
        parts: [{ mimeType: "image/jpeg", filename: "a.jpg", body: {} }],
      },
    });
    const empty = gmailMessage({
      payload: { mimeType: "text/plain", filename: "", headers, body: {} },
    });
    const { fetch } = fakeFetch({
      [`GET ${GMAIL}/messages/f1`]: { body: photo },
      [`GET ${GMAIL}/messages/e1`]: { body: empty },
    });
    const client = createMailboxMailClient(
      "gmail",
      { gmailTopic: TOPIC },
      fetch,
    );
    expect(await client.getMessage("tok", "f1")).toMatchObject({ text: "" });
    expect(await client.getMessage("tok", "e1")).toBe(null);
  });

  it("falls back to the HTML part and skips sent mail", async () => {
    const htmlOnly = gmailMessage({
      payload: {
        mimeType: "text/html",
        headers: gmailMessage().payload.headers,
        body: { data: b64("<div>Hello <b>there</b></div>") },
      },
    });
    const { fetch } = fakeFetch({
      [`GET ${GMAIL}/messages/h1`]: { body: htmlOnly },
      [`GET ${GMAIL}/messages/s1`]: {
        body: gmailMessage({ labelIds: ["SENT"] }),
      },
    });
    const client = createMailboxMailClient(
      "gmail",
      { gmailTopic: TOPIC },
      fetch,
    );
    expect((await client.getMessage("tok", "h1"))?.text).toBe("Hello there");
    expect(await client.getMessage("tok", "s1")).toBe(null);
  });

  it("stops the watch", async () => {
    const { fetch, calls } = fakeFetch({
      [`POST ${GMAIL}/stop`]: { status: 204 },
    });
    await createMailboxMailClient("gmail", {}, fetch).stopPush("tok", null);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST ${GMAIL}/stop`,
    ]);
  });
});

describe("Outlook mail client", () => {
  it("subscribes to new INBOX messages with a fresh clientState", async () => {
    const { fetch, calls } = fakeFetch({
      [`POST ${GRAPH}/subscriptions`]: {
        status: 201,
        body: {
          id: "sub-1",
          expirationDateTime: new Date(NOW + 86_400_000).toISOString(),
        },
      },
    });
    const client = createMailboxMailClient(
      "outlook",
      { outlookNotificationUrl: NOTIFY },
      fetch,
      () => NOW,
    );
    const registration = await client.startPush("tok", null);
    expect(registration.subscriptionId).toBe("sub-1");
    expect(registration.clientState).toMatch(/^[A-Za-z0-9_-]{40,128}$/);
    expect(registration.expiresAt).toEqual(new Date(NOW + 86_400_000));
    expect(calls[0]?.body).toMatchObject({
      changeType: "created",
      notificationUrl: NOTIFY,
      resource: "me/mailFolders('inbox')/messages",
      clientState: registration.clientState,
    });
  });

  it("renews an existing subscription, and recreates one Graph forgot", async () => {
    const renewed = fakeFetch({
      [`PATCH ${GRAPH}/subscriptions/sub-1`]: {
        body: {
          id: "sub-1",
          expirationDateTime: new Date(NOW + 2 * 86_400_000).toISOString(),
        },
      },
    });
    const client = createMailboxMailClient(
      "outlook",
      { outlookNotificationUrl: NOTIFY },
      renewed.fetch,
      () => NOW,
    );
    expect(await client.startPush("tok", "sub-1")).toEqual({
      subscriptionId: "sub-1",
      clientState: null,
      expiresAt: new Date(NOW + 2 * 86_400_000),
      cursor: null,
    });

    const gone = fakeFetch({
      [`PATCH ${GRAPH}/subscriptions/sub-1`]: { status: 404, body: {} },
      [`POST ${GRAPH}/subscriptions`]: {
        status: 201,
        body: {
          id: "sub-2",
          expirationDateTime: new Date(NOW + 86_400_000).toISOString(),
        },
      },
    });
    const recreated = await createMailboxMailClient(
      "outlook",
      { outlookNotificationUrl: NOTIFY },
      gone.fetch,
      () => NOW,
    ).startPush("tok", "sub-1");
    expect(recreated.subscriptionId).toBe("sub-2");
    expect(recreated.clientState).not.toBe(null);
  });

  it("reads a message that is only a file (#1062)", async () => {
    const { fetch } = fakeFetch({
      [`GET ${GRAPH}/me/messages/f1`]: graphMessageWithoutText(true),
      [`GET ${GRAPH}/me/messages/e1`]: graphMessageWithoutText(false),
    });
    const client = createMailboxMailClient("outlook", {}, fetch);
    expect(await client.getMessage("tok", "f1")).toMatchObject({ text: "" });
    expect(await client.getMessage("tok", "e1")).toBe(null);
  });

  it("reads a message as text with its internet headers", async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${GRAPH}/me/messages/AAMk%3D`]: {
        body: {
          isDraft: false,
          subject: "Refund",
          from: {
            emailAddress: { name: "Omar", address: "Omar@Customer.example" },
          },
          body: { contentType: "text", content: "Where is my refund?" },
          internetMessageId: "<xyz@customer.example>",
          internetMessageHeaders: [
            { name: "In-Reply-To", value: "<prev@contoso.example>" },
            { name: "References", value: "<prev@contoso.example>" },
            { name: "Auto-Submitted", value: "no" },
          ],
        },
      },
    });
    const client = createMailboxMailClient("outlook", {}, fetch);
    expect(await client.getMessage("tok", "AAMk=")).toEqual({
      from: "omar@customer.example",
      fromName: "Omar",
      subject: "Refund",
      text: "Where is my refund?",
      messageId: "<xyz@customer.example>",
      inReplyTo: "<prev@contoso.example>",
      references: ["<prev@contoso.example>"],
      isAutoSubmitted: false,
    });
    expect(calls[0]?.headers.get("prefer")).toBe(
      'outlook.body-content-type="text"',
    );
  });

  it("reads what a bounce notice says about the returned email (#1094)", async () => {
    const mime = [
      'Content-Type: multipart/report; report-type=delivery-status; boundary="b"',
      "",
      "--b",
      "Content-Type: message/delivery-status",
      "",
      "Reporting-MTA: dns;contoso.example",
      "",
      "Final-Recipient: rfc822;Omar@Customer.example",
      "Action: failed",
      "Status: 5.1.10",
      "",
      "--b",
      "Content-Type: message/rfc822",
      "",
      "Message-ID:",
      " <ours@contoso.example>",
      "X-Reply-Attempt: try-2",
      "",
      // This is in the body of the returned email.
      "X-Reply-Attempt: try-1",
      "",
      "--b--",
    ].join("\r\n");
    const notice = {
      isDraft: false,
      subject: "Undeliverable: Refund",
      from: { emailAddress: { address: "postmaster@contoso.example" } },
      body: { contentType: "text", content: "Not delivered." },
      internetMessageId: "<notice@contoso.example>",
      internetMessageHeaders: [
        {
          name: "Content-Type",
          value: 'multipart/report; boundary="b"; report-type=delivery-status',
        },
      ],
    };
    const client = createMailboxMailClient("outlook", {}, async (url) =>
      url === `${GRAPH}/me/messages/AAMk/$value`
        ? new Response(mime)
        : new Response(JSON.stringify(notice)),
    );
    expect(await client.getMessage("tok", "AAMk")).toMatchObject({
      messageId: "<notice@contoso.example>",
      isAutoSubmitted: true,
      bounce: {
        recipients: ["omar@customer.example"],
        status: "5.1.10",
        messageId: "<ours@contoso.example>",
        attemptId: "try-2",
      },
    });
  });

  it("lists INBOX changes by delta, from connect time, to the delta link", async () => {
    const delta = `${GRAPH}/me/mailFolders('inbox')/messages/delta`;
    const next = `${delta}?$skiptoken=abc`;
    const done = `${delta}?$deltatoken=xyz`;
    const { fetch, calls } = fakeFetch({
      [`GET ${next}`]: {
        body: { value: [{ id: "o2" }], "@odata.deltaLink": done },
      },
      [`GET ${delta}?`]: {
        body: {
          value: [
            { id: "o1" },
            { id: "gone", "@removed": { reason: "deleted" } },
          ],
          "@odata.nextLink": next,
        },
      },
    });
    const client = createMailboxMailClient("outlook", {}, fetch);
    const since = new Date(NOW);
    const result = await client.listChanges("tok", null, since);
    expect(result).toEqual({
      changes: [
        { id: "o1", resumeAt: expect.stringContaining(delta) },
        { id: "o2", resumeAt: next },
      ],
      cursor: done,
    });
    expect(decodeURIComponent(calls[0]?.url ?? "")).toContain(
      `receivedDateTime ge ${since.toISOString()}`,
    );
  });

  it("never sends the token to a link outside Graph, and reports 410 as expired", async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${GRAPH}/me/mailFolders`]: { status: 410, body: {} },
    });
    const client = createMailboxMailClient("outlook", {}, fetch);
    expect(
      await client.listChanges(
        "tok",
        "https://evil.example/steal",
        new Date(NOW),
      ),
    ).toEqual({ expired: true });
    expect(calls[0]?.url.startsWith(`${GRAPH}/`)).toBe(true);
  });

  it("skips drafts and deletes the subscription on stop", async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${GRAPH}/me/messages/d1`]: {
        body: {
          isDraft: true,
          subject: "x",
          from: { emailAddress: { address: "a@b.example" } },
          body: { content: "x" },
          internetMessageId: "<d@b.example>",
        },
      },
      [`DELETE ${GRAPH}/subscriptions/sub-1`]: { status: 204 },
    });
    const client = createMailboxMailClient("outlook", {}, fetch);
    expect(await client.getMessage("tok", "d1")).toBe(null);
    await client.stopPush("tok", "sub-1");
    expect(calls.at(-1)?.method).toBe("DELETE");
  });
});

function headersOf(mime: string): Map<string, string> {
  // Unfolded: a continuation line joins the one before it.
  const head = (mime.split("\r\n\r\n")[0] ?? "").replace(/\r\n(?=[ \t])/g, "");
  return new Map(
    head.split("\r\n").map((line) => {
      const colon = line.indexOf(":");
      return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
    }),
  );
}

describe("reply MIME", () => {
  const reply = {
    from: "support@shop.example",
    to: "sara@customer.example",
    subject: "Re: Opening hours?",
    text: "We open at 9.\nSee you!",
    messageId: "<r1@shop.example>",
    inReplyTo: "<abc@customer.example>",
    references: ["<root@customer.example>", "<abc@customer.example>"],
  };

  it("carries our Message-ID and the thread's In-Reply-To / References", () => {
    const mime = buildReplyMime(reply, new Date(NOW));
    const headers = headersOf(mime);
    expect(headers.get("from")).toBe("support@shop.example");
    expect(headers.get("to")).toBe("sara@customer.example");
    expect(headers.get("subject")).toBe("Re: Opening hours?");
    expect(headers.get("message-id")).toBe("<r1@shop.example>");
    expect(headers.get("in-reply-to")).toBe("<abc@customer.example>");
    expect(headers.get("references")).toBe(
      "<root@customer.example> <abc@customer.example>",
    );
    expect(headers.get("auto-submitted")).toBe(undefined);
    expect(headers.get("content-transfer-encoding")).toBe("base64");
    const body = mime.split("\r\n\r\n")[1] ?? "";
    expect(
      Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8"),
    ).toBe("We open at 9.\nSee you!");
  });

  it("writes a single safe attempt header for bounce matching (#1276)", () => {
    expect(headersOf(buildReplyMime(reply)).has("x-reply-attempt")).toBe(false);
    expect(
      headersOf(buildReplyMime({ ...reply, attemptId: "try-2" })).get(
        "x-reply-attempt",
      ),
    ).toBe("try-2");
    expect(() =>
      buildReplyMime({ ...reply, attemptId: "try-2\r\nBcc: bad@example.com" }),
    ).toThrow("Invalid reply attempt");
  });

  it("encodes a non-ASCII subject and never lets a header break a line", () => {
    const mime = buildReplyMime(
      {
        ...reply,
        subject: "Re: مواعيد\r\nBcc: victim@evil.example",
      },
      new Date(NOW),
    );
    const headers = headersOf(mime);
    expect(headers.has("bcc")).toBe(false);
    expect(headers.get("subject")).toMatch(/^=\?UTF-8\?B\?/);
    expect(decodeEncodedWords(headers.get("subject") ?? "")).toBe(
      "Re: مواعيد Bcc: victim@evil.example",
    );
    expect(() =>
      buildReplyMime({ ...reply, to: "not an address" }, new Date(NOW)),
    ).toThrow("Invalid reply address");
    // A recipient carrying a header is refused outright.
    expect(() =>
      buildReplyMime(
        { ...reply, to: "sara@customer.example\r\nBcc: victim@evil.example" },
        new Date(NOW),
      ),
    ).toThrow("Invalid reply address");
  });

  it("keeps a long Message-ID the inbound parser accepts, within 998 characters a line", () => {
    const long = `<${"y".repeat(978)}@customer.example>`;
    const mime = buildReplyMime(
      { ...reply, inReplyTo: long, references: [long] },
      new Date(NOW),
    );
    for (const line of mime.split("\r\n")) {
      expect(line.length).toBeLessThanOrEqual(998);
    }
    const headers = headersOf(mime);
    expect(headers.get("in-reply-to")).toBe(long);
    expect(headers.get("references")).toBe(long);
  });

  it("keeps every line within RFC 5322's 998 characters on a long thread", () => {
    const references = Array.from(
      { length: 50 },
      (_, i) => `<${"x".repeat(150)}.${i}@mail.gmail.example>`,
    );
    const subject = `Re: ${"مواعيد العمل ".repeat(200)}`;
    const mime = buildReplyMime(
      { ...reply, subject, references },
      new Date(NOW),
    );
    for (const line of mime.split("\r\n")) {
      expect(line.length).toBeLessThanOrEqual(998);
    }
    const headers = headersOf(mime);
    expect(headers.get("references")?.split(" ")).toEqual(references);
    const words = headers.get("subject")?.split(" ") ?? [];
    expect(words.length).toBeGreaterThan(1);
    for (const word of words) expect(word.length).toBeLessThanOrEqual(75);
    // Capped, and decodes back to the start of the subject.
    expect(decodeEncodedWords(headers.get("subject") ?? "")).toBe(
      Array.from(
        new Intl.Segmenter("und", { granularity: "grapheme" }).segment(
          subject.trim(),
        ),
        (part) => part.segment,
      )
        .slice(0, 900)
        .join(""),
    );
  });

  it("refuses 8-bit or control bytes in an address or Message-ID", () => {
    expect(() =>
      buildReplyMime({ ...reply, to: "sára@customer.example" }, new Date(NOW)),
    ).toThrow("Invalid reply address");
    expect(() =>
      buildReplyMime({ ...reply, messageId: "<r\u0000@x>" }, new Date(NOW)),
    ).toThrow("Invalid reply Message-ID");
  });

  it("files a Gmail reply in the thread of the message it answers", async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${GMAIL}/messages?`]: {
        body: { messages: [{ id: "m1", threadId: "t-42" }] },
      },
      [`POST ${GMAIL}/messages/send`]: { body: { id: "sent-1" } },
    });
    await createMailboxMailClient("gmail", {}, fetch).sendMessage(
      "tok",
      "MIME",
      {
        inReplyTo: "<abc@customer.example>",
      },
    );
    expect(decodeURIComponent(calls[0]?.url ?? "")).toContain(
      "q=rfc822msgid:abc@customer.example",
    );
    expect(calls[1]?.body).toEqual({
      raw: Buffer.from("MIME").toString("base64url"),
      threadId: "t-42",
    });
  });

  it("still sends a Gmail reply when its thread cannot be found", async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${GMAIL}/messages?`]: { status: 500, body: {} },
      [`POST ${GMAIL}/messages/send`]: { body: { id: "sent-1" } },
    });
    await createMailboxMailClient("gmail", {}, fetch).sendMessage(
      "tok",
      "MIME",
      {
        inReplyTo: "<abc@customer.example>",
      },
    );
    expect(calls[1]?.body).toEqual({
      raw: Buffer.from("MIME").toString("base64url"),
    });
  });

  it("sends through Gmail as raw base64url", async () => {
    const { fetch, calls } = fakeFetch({
      [`POST ${GMAIL}/messages/send`]: { body: { id: "sent-1" } },
    });
    await createMailboxMailClient("gmail", {}, fetch).sendMessage(
      "tok",
      "MIME",
    );
    expect(calls[0]?.body).toEqual({
      raw: Buffer.from("MIME").toString("base64url"),
    });
  });

  it("sends through Graph's sendMail as base64 MIME text", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetch: MailboxFetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(null, { status: 202 });
    };
    await createMailboxMailClient("outlook", {}, fetch).sendMessage(
      "tok",
      "MIME",
    );
    expect(calls[0]?.url).toBe(`${GRAPH}/me/sendMail`);
    expect(new Headers(calls[0]?.init.headers).get("content-type")).toBe(
      "text/plain",
    );
    expect(calls[0]?.init.body).toBe(Buffer.from("MIME").toString("base64"));
  });

  it("surfaces a provider refusal as an error", async () => {
    const { fetch } = fakeFetch({
      [`POST ${GMAIL}/messages/send`]: { status: 403, body: {} },
    });
    await expect(
      createMailboxMailClient("gmail", {}, fetch).sendMessage("tok", "MIME"),
    ).rejects.toMatchObject({ code: "http_error", status: 403 });
  });
});
