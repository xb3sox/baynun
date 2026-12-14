/**
 * Issue #523 slice 2: Gmail and Graph mail APIs behind a fake `fetch`
 * serving fixtures. Nothing here reaches Google or Microsoft.
 */
import { describe, expect, it } from "vitest";

import { createMailboxMailClient, decodeEncodedWords } from "./mail-api";

import type { MailboxFetch } from "./providers";

const NOW = 1_800_000_000_000;
const TOPIC = "projects/wasil-test/topics/gmail-push";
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
