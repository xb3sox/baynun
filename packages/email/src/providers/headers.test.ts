import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  assertSafeEmailHeaders,
  listUnsubscribeHeaders,
} from "../utils/headers";

/**
 * Issue #640: extra headers (List-Unsubscribe, RFC 8058) reach every
 * provider, and CR/LF can never inject a header of its own.
 */

const ONE_CLICK =
  "https://app.baynun.example/api/waitlist/unsubscribe?id=a&token=b";
const HEADERS = listUnsubscribeHeaders({ url: ONE_CLICK });

const smtp = vi.hoisted(() => ({ raw: "" }));

vi.mock("nodemailer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("nodemailer")>();
  return {
    ...actual,
    // A stream transport renders the real message without a server.
    createTransport: () => {
      const transport = actual.createTransport({
        streamTransport: true,
        buffer: true,
      });
      return {
        sendMail: async (mail: Parameters<typeof transport.sendMail>[0]) => {
          const info = await transport.sendMail(mail);
          const { message } = info as { message: Buffer };
          smtp.raw = message.toString("utf8");
          return info;
        },
      };
    },
  };
});

const MESSAGE = {
  to: "reader@example.com",
  subject: "Hello",
  text: "Hi",
  html: "<p>Hi</p>",
  headers: HEADERS,
};

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
  async () => new Response("{}", { status: 200 }),
);

const lastRequest = () => fetchMock.mock.lastCall?.[1] ?? {};

const jsonBody = () => {
  const { body } = lastRequest();
  const parsed: unknown = JSON.parse(typeof body === "string" ? body : "null");
  return parsed;
};

beforeEach(() => {
  vi.stubEnv("EMAIL_FROM", "noreply@baynun.example");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("listUnsubscribeHeaders", () => {
  it("builds the RFC 8058 one-click pair for an https URL", () => {
    expect(HEADERS).toEqual({
      "List-Unsubscribe": `<${ONE_CLICK}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  it("adds a mailto when given", () => {
    expect(
      listUnsubscribeHeaders({
        url: ONE_CLICK,
        mailto: "unsubscribe@baynun.example",
      })["List-Unsubscribe"],
    ).toBe(
      `<${ONE_CLICK}>, <mailto:unsubscribe@baynun.example?subject=unsubscribe>`,
    );
  });

  it("offers no one-click POST over plain http", () => {
    expect(
      listUnsubscribeHeaders({ url: "http://localhost:3000/x?id=1" }),
    ).toEqual({ "List-Unsubscribe": "<http://localhost:3000/x?id=1>" });
  });

  it("refuses a URL that is not http(s) or an address with CR/LF", () => {
    expect(() =>
      listUnsubscribeHeaders({ url: "javascript:alert(1)" }),
    ).toThrow("http(s) URL");
    expect(() =>
      listUnsubscribeHeaders({
        url: ONE_CLICK,
        mailto: "a@b.example\r\nBcc: x@evil.example",
      }),
    ).toThrow("plain address");
  });
});

describe("assertSafeEmailHeaders", () => {
  it("accepts plain headers", () => {
    expect(() => assertSafeEmailHeaders(HEADERS)).not.toThrow();
  });

  it.each([
    ["X-Test", "a\r\nBcc: attacker@evil.example", "line break"],
    ["X-Test", "a\nb", "line break"],
    ["X-Test", "a\rb", "line break"],
    ["X-Test\r\nBcc", "attacker@evil.example", "not allowed"],
    ["X Test", "a", "not allowed"],
    ["X:Test", "a", "not allowed"],
    ["", "a", "not allowed"],
    ["Bcc", "attacker@evil.example", "not allowed"],
    ["subject", "other", "not allowed"],
  ])("refuses %j: %j", (name, value, message) => {
    expect(() => assertSafeEmailHeaders({ [name]: value })).toThrow(message);
  });
});

describe("nodemailer", () => {
  it("writes both headers into the message", async () => {
    const { strategy } = await import("./nodemailer");
    await strategy.send(MESSAGE);
    // Long fields may be folded (RFC 5322); unfold before comparing.
    const raw = smtp.raw.replace(/\r\n[ \t]+/g, " ");
    expect(raw).toContain(`List-Unsubscribe: <${ONE_CLICK}>`);
    expect(raw).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  });
});

describe("HTTP providers", () => {
  it("resend sends a headers object", async () => {
    const { strategy } = await import("./resend");
    await strategy.send(MESSAGE);
    expect(jsonBody()).toMatchObject({ headers: HEADERS });
  });

  it("sendgrid sends a headers object", async () => {
    const { strategy } = await import("./sendgrid");
    await strategy.send(MESSAGE);
    expect(jsonBody()).toMatchObject({ headers: HEADERS });
  });

  it("plunk sends a headers object", async () => {
    const { strategy } = await import("./plunk");
    await strategy.send(MESSAGE);
    expect(jsonBody()).toMatchObject({ headers: HEADERS });
  });

  it("postmark sends Name/Value pairs", async () => {
    const { strategy } = await import("./postmark");
    await strategy.send(MESSAGE);
    expect(jsonBody()).toMatchObject({
      Headers: [
        { Name: "List-Unsubscribe", Value: `<${ONE_CLICK}>` },
        {
          Name: "List-Unsubscribe-Post",
          Value: "List-Unsubscribe=One-Click",
        },
      ],
    });
  });

  it("mailgun sends h: form fields", async () => {
    vi.stubEnv("MAILGUN_API_URL", "https://api.mailgun.example");
    const { strategy } = await import("./mailgun");
    await strategy.send(MESSAGE);
    const body = lastRequest().body as URLSearchParams;
    expect(body.get("h:List-Unsubscribe")).toBe(`<${ONE_CLICK}>`);
    expect(body.get("h:List-Unsubscribe-Post")).toBe(
      "List-Unsubscribe=One-Click",
    );
  });

  it("sends no headers field when there are none", async () => {
    const { strategy } = await import("./resend");
    await strategy.send({ ...MESSAGE, headers: undefined });
    expect(jsonBody()).not.toHaveProperty("headers");
  });
});

describe("providers refuse unsafe headers themselves", () => {
  it.each(["nodemailer", "resend", "sendgrid", "plunk", "postmark", "mailgun"])(
    "%s",
    async (name) => {
      const { strategy } = (await import(`./${name}/index.ts`)) as {
        strategy: { send: (m: typeof MESSAGE) => Promise<void> };
      };
      await expect(
        strategy.send({
          ...MESSAGE,
          headers: { "X-Test": "a\r\nBcc: attacker@evil.example" },
        }),
      ).rejects.toThrow("line break");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});
