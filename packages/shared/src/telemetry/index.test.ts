import { describe, expect, it } from "vitest";

import { scrubAddress, scrubTelemetryEvent } from "./index";

const SECRET = "Zk3-vQ9_xT2bLm7RwPa5Yc8Ne1Hd4Gs6";
const ORIGIN = "https://baynun.com";

describe("scrubAddress", () => {
  it.each([
    // Password reset, magic link, email verification.
    [`/ar/auth/password/update?token=${SECRET}`, "/ar/auth/password/update"],
    [`/api/auth/reset-password/${SECRET}?callbackURL=%2F`],
    [`/api/auth/magic-link/verify?token=${SECRET}`],
    [`/api/auth/verify-email?token=${SECRET}`],
    // Invitation, and the sign-in pages it passes through.
    [`/auth/join?invitationId=${SECRET}&email=a%40example.com`, "/auth/join"],
    [
      `/en/auth/login?invitationId=${SECRET}&email=a%40example.com&redirectTo=%2Fauth%2Fjoin%3FinvitationId%3D${SECRET}`,
      "/en/auth/login",
    ],
    // OAuth callbacks.
    [`/api/auth/callback/google?state=${SECRET}&code=${SECRET}`],
    [`/api/integrations/salla/callback?code=${SECRET}&state=${SECRET}`],
    // Shared demo links: the token is in the path.
    [`/ar/demo/${SECRET}`, "/ar/demo/[redacted]"],
    [`/demo/plain-token`, "/demo/[redacted]"],
    [`/demo/${SECRET}/claim?key=${SECRET}`, "/demo/[redacted]/claim"],
    [`/api/demo/${SECRET}`, "/api/demo/[redacted]"],
    [
      `/auth/register?redirectTo=%2Fdemo%2F${SECRET}&utm_source=demo`,
      "/auth/register?utm_source=demo",
    ],
    // Unsubscribe links use short names.
    [`/ar/email/unsubscribe?u=${SECRET}&t=${SECRET}`, "/ar/email/unsubscribe"],
    [`/ar/waitlist/unsubscribe?id=${SECRET}&token=${SECRET}`],
    // Webhooks with the secret in the path.
    [`/api/channels/email/inbound/${SECRET}`],
    [
      `/api/channels/chatwoot/bot/short-token`,
      "/api/channels/chatwoot/bot/[redacted]",
    ],
    // Hash, and a search typed by a customer.
    [`/ar/auth/login#access_token=${SECRET}`, "/ar/auth/login"],
    [`/help/shop?q=my+name+is+Ali`, "/help/shop"],
  ])("removes the secret from %s", (path, expected?: string) => {
    for (const prefix of ["", ORIGIN]) {
      const clean = scrubAddress(prefix + path);
      expect(clean).not.toContain(SECRET);
      expect(clean).not.toContain("example.com&");
      expect(clean).not.toMatch(/token=|code=|state=|email=/);
      if (expected) {
        expect(clean).toBe(prefix + expected);
      }
    }
  });

  it.each([
    "$direct",
    "https://www.google.com/",
    `${ORIGIN}/ar/blog/how-to-answer-customers-in-2026-with-ai`,
    `${ORIGIN}/ar/pricing?utm_source=x&utm_campaign=launch`,
    `${ORIGIN}/ar/admin/demo`,
    `${ORIGIN}/_next/static/chunks/0aB3dE5fG7hI9jK1lM3n.js`,
    `${ORIGIN}/ar/help/%D9%85%D8%AA%D8%AC%D8%B1`,
  ])("keeps %s", (address) => {
    expect(scrubAddress(address)).toBe(address);
  });
});

describe("scrubTelemetryEvent", () => {
  it("cleans every address, wherever the SDK puts it", () => {
    const url = `${ORIGIN}/ar/demo/${SECRET}?token=${SECRET}#${SECRET}`;
    const addresses = {
      $current_url: url,
      $referrer: url,
      $initial_current_url: url,
      $initial_referrer: url,
      $session_entry_url: url,
      $session_entry_referrer: url,
      $pathname: `/ar/demo/${SECRET}`,
      $initial_pathname: `/ar/demo/${SECRET}`,
      $session_entry_pathname: `/ar/demo/${SECRET}`,
      $prev_pageview_pathname: `/ar/demo/${SECRET}`,
      path: `/api/demo/${SECRET}`,
    };
    const scrubbed = scrubTelemetryEvent({
      event: "$identify",
      properties: {
        ...addresses,
        token: "phc_test",
        title: "Ali's order",
        $set: addresses,
        $set_once: addresses,
      },
      $set: addresses,
      $set_once: addresses,
    });

    expect(JSON.stringify(scrubbed)).not.toContain(SECRET);
    expect(scrubbed?.properties).toMatchObject({
      token: "phc_test",
      $current_url: `${ORIGIN}/ar/demo/[redacted]`,
    });
    expect(scrubbed?.properties).not.toHaveProperty("title");
    expect(scrubTelemetryEvent(null)).toBeNull();
  });

  const exception = (extra: Record<string, unknown> = {}) => ({
    event: "$exception",
    properties: {
      $exception_list: [
        {
          type: "Error",
          value: "Failed query: insert into message params: hello from Ali",
          stacktrace: {
            frames: [
              {
                filename: `${ORIGIN}/ar/auth/password/update?token=${SECRET}`,
                function: "submit",
                lineno: 3,
                colno: 9,
              },
            ],
          },
        },
        { type: "hello from Ali", value: "hello from Ali" },
      ],
      $exception_steps: [{ $message: "hello from Ali" }],
      ...extra,
    },
  });

  it("keeps an error's type and stack but not its message", () => {
    const scrubbed = scrubTelemetryEvent(exception());

    expect(JSON.stringify(scrubbed)).not.toMatch(/hello|Ali|Failed query/);
    expect(JSON.stringify(scrubbed)).not.toContain(SECRET);
    expect(scrubbed?.properties).toEqual({
      $exception_list: [
        {
          type: "Error",
          value: "[message removed]",
          stacktrace: {
            frames: [
              {
                filename: `${ORIGIN}/ar/auth/password/update`,
                function: "submit",
                lineno: 3,
                colno: 9,
              },
            ],
          },
        },
        { type: "Error", value: "[message removed]" },
      ],
    });
  });

  it("keeps the messages the worker has already sanitized", () => {
    const scrubbed = scrubTelemetryEvent({
      event: "$exception",
      properties: {
        service: "worker",
        $exception_list: [{ type: "TypeError", value: "Outbox sweep failed" }],
      },
    });

    expect(scrubbed?.properties?.$exception_list).toEqual([
      { type: "TypeError", value: "Outbox sweep failed" },
    ]);
  });
});
