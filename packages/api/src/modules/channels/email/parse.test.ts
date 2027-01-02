import { describe, expect, it } from "vitest";

import {
  hasWords,
  htmlToText,
  parseHeaderBlock,
  parseInboundEmail,
  parseMailbox,
  parseMessageIds,
  replySubject,
  stripQuotedReply,
} from "./parse";
import { redactInboundToken } from "./router";

const parseFileReply = (text: string, attachments = 1) =>
  parseInboundEmail(
    {
      from: "customer@example.com",
      headers: "Message-ID: <m@example.com>",
      text,
      attachments,
    },
    "form",
  )?.text;

describe("email channel parsing (#108)", () => {
  it("parses mailboxes with and without display names", () => {
    expect(parseMailbox('"Sara Ali" <Sara@Example.com>')).toEqual({
      address: "sara@example.com",
      name: "Sara Ali",
    });
    expect(parseMailbox("sara@example.com")).toEqual({
      address: "sara@example.com",
      name: null,
    });
    expect(parseMailbox("not an address")).toBeNull();
  });

  it("extracts Message-IDs in order without duplicates", () => {
    expect(parseMessageIds("<a@x> <b@x>\n <a@x>")).toEqual(["<a@x>", "<b@x>"]);
    expect(parseMessageIds(["<a@x>", "<c@x>"])).toEqual(["<a@x>", "<c@x>"]);
    expect(parseMessageIds(undefined)).toEqual([]);
  });

  it("strips the quoted history of a reply", () => {
    const text = [
      "Thanks, what about Friday?",
      "",
      "On Mon, 1 Dec 2026 at 10:00, Support <help@shop.sa> wrote:",
      "> We open at 9.",
    ].join("\n");
    expect(stripQuotedReply(text)).toBe("Thanks, what about Friday?");
    expect(stripQuotedReply("> only quoted")).toBe("> only quoted");
  });

  const GMAIL_INTRO = "On Thu, Dec 31, 2026 at 12:00 PM Shop Support";
  const OUTLOOK_RULE = "________________________________";
  const OUTLOOK_HEADER = "From: Shop Support <help@shop.example.com>";

  it.each([
    "> We open at 9.",
    "في الخميس، ٣١ ديسمبر ٢٠٢٦، كتب فريق خدمة العملاء <support@shop.example.com>:\r\n> أهلا",
    `${GMAIL_INTRO} <help@shop.example.com> wrote:\r\n> Hi`,
    "\u202bفي الخميس، ٣١ ديسمبر ٢٠٢٦، كتب المتجر <\r\nhelp@shop.example.com>:\u202c\r\n> أهلا",
    `${OUTLOOK_RULE}\r\n${OUTLOOK_HEADER}\r\nSent: Thursday`,
  ])("keeps quote-only text unless a file is attached (#1284): %j", (text) => {
    expect(parseFileReply(text, 0)).toBe(text);
    expect(parseFileReply(text)).toBe("");
    expect(parseFileReply(`متى تفتحون؟\r\n\r\n${text}`)).toBe("متى تفتحون؟");
  });

  it("distinguishes a direction mark from typed words above a file (#1284)", () => {
    expect(parseFileReply("\u200f\n> old")).toBe("");
    const words = "From: Riyadh\nTo: Jeddah\nPlease quote this shipment";
    expect(parseFileReply(words)).toBe(words);
    expect(parseFileReply("\u200fأهلا\n> old")).toBe("\u200fأهلا");
  });

  it.each([
    `${GMAIL_INTRO} <help@shop.example.com>\r\nwrote:\r\n\r\n> We open at 9.`,
    `${GMAIL_INTRO} <\r\nhelp@shop.example.com> wrote:\r\n\r\n> We open at 9.`,
    `${GMAIL_INTRO}\r\nand Returns <\r\nhelp@shop.example.com> wrote:\r\n> Hi`,
    "في الخميس، 31 ديسمبر 2026 كتب المتجر <\r\nhelp@shop.example.com>:\r\n> أهلا",
    `${OUTLOOK_RULE}\r\n${OUTLOOK_HEADER}\r\nSent: Thursday`,
    `${OUTLOOK_RULE}\r\n\r\n${OUTLOOK_HEADER}\r\nSent: Thursday`,
  ])("strips a quote header of several lines: %j (issue #1062)", (quote) => {
    for (const above of [
      "[image: IMG_2041.jpg]",
      "On Friday, please\nThanks",
    ]) {
      expect(stripQuotedReply(`${above}\r\n\r\n${quote}`)).toBe(above);
      expect(stripQuotedReply(`${above}\r\n${quote}`)).toBe(above);
    }
  });

  it.each([
    "Name:\n__________\nPlease fill this in",
    "On Monday I called.\nYour colleague wrote:\nwe are closed",
    "On Monday a@shop.sa answered\n\nHe wrote:\nwe are closed",
  ])("keeps the customer's own lines: %j (issue #1062)", (text) => {
    expect(stripQuotedReply(text)).toBe(text);
  });

  it("strips a hostile text in linear time", () => {
    const started = Date.now();
    for (const part of ["On a\n", "On <a@", "_", "_\n", "_____\n", "\n"]) {
      stripQuotedReply(`${part.repeat(200_000 / part.length)}\nFrom: a`);
    }
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("prefixes reply subjects once", () => {
    expect(replySubject("Opening hours")).toBe("Re: Opening hours");
    expect(replySubject("RE: Opening hours")).toBe("RE: Opening hours");
  });

  it("parses the JSON shape", () => {
    const email = parseInboundEmail(
      {
        from: "Sara <sara@example.com>",
        subject: "Hours",
        text: "When do you open?",
        messageId: "abc@mail.example.com",
        inReplyTo: "<prev@shop.sa>",
        references: ["<root@shop.sa>", "<prev@shop.sa>"],
      },
      "json",
    );
    expect(email).toEqual({
      from: "sara@example.com",
      fromName: "Sara",
      subject: "Hours",
      text: "When do you open?",
      messageId: "<abc@mail.example.com>",
      inReplyTo: "<prev@shop.sa>",
      references: ["<root@shop.sa>", "<prev@shop.sa>"],
      isAutoSubmitted: false,
    });
    expect(
      parseInboundEmail({ from: "sara@example.com", text: "hi" }, "json"),
    ).toBeNull();
  });

  it("parses SendGrid-style form fields and their raw headers", () => {
    const headers = [
      "Message-ID: <new@mail.example.com>",
      "In-Reply-To: <sent@shop.sa>",
      "References: <root@shop.sa>",
      "  <sent@shop.sa>",
      "Auto-Submitted: auto-replied",
    ].join("\r\n");
    expect(parseHeaderBlock(headers).get("references")).toBe(
      "<root@shop.sa> <sent@shop.sa>",
    );
    const email = parseInboundEmail(
      {
        from: "sara@example.com",
        subject: "Re: Hours",
        text: "I am out of office",
        headers,
      },
      "form",
    );
    expect(email).toMatchObject({
      messageId: "<new@mail.example.com>",
      inReplyTo: "<sent@shop.sa>",
      references: ["<root@shop.sa>", "<sent@shop.sa>"],
      isAutoSubmitted: true,
    });
  });

  it("falls back to the html field for HTML-only form emails", () => {
    const headers = "Message-ID: <html@mail.example.com>";
    const email = parseInboundEmail(
      {
        from: "sara@example.com",
        subject: "Hours",
        text: "",
        html: "<html><head><style>p{color:red}</style></head><body><p>When do you open?</p><p>Fish &amp; chips</p></body></html>",
        headers,
      },
      "form",
    );
    expect(email?.text).toBe("When do you open?\nFish & chips");
    expect(
      parseInboundEmail(
        { from: "sara@example.com", text: "", html: "<p> </p>", headers },
        "form",
      ),
    ).toBeNull();
  });

  it("keeps an email without text that has a subject or a file (#1062)", () => {
    const headers = "Message-ID: <file@mail.example.com>";
    const form = { from: "sara@example.com", text: "", headers };
    expect(
      parseInboundEmail({ ...form, subject: "Invoice" }, "form"),
    ).toMatchObject({ subject: "Invoice", text: "" });
    expect(
      parseInboundEmail({ ...form, attachments: "1" }, "form"),
    ).toMatchObject({ subject: "", text: "" });
    expect(parseInboundEmail({ ...form, attachments: "0" }, "form")).toBeNull();
  });

  it.each([
    "[image: IMG_2041.jpg]",
    "[cid:image001.png@01DC7A00.1B2C3D40]",
    "\r\n[image: a.jpg]\r\n\r\n [image: b.jpg] [image: c.jpg]\r\n",
    // Gmail wraps a long name.
    "[image: Screenshot 2026-12-31 at\n10.11.12.png]",
    "",
  ])("reads no words in a picture's stand-in: %j (issue #1062)", (text) => {
    expect(hasWords(text)).toBe(false);
  });

  it.each([
    "Is this the part?\n\n[image: IMG_2041.jpg]",
    "[cid:image001.png@01DC7A00.1B2C3D40]\nIs this the part?",
    "[image: a.jpg] is this the part?",
    "see [image: a.jpg]",
    "[urgent] Are you open?",
    "[urgent]",
    "[image: never closed",
  ])("reads the customer's words in %j (issue #1062)", (text) => {
    expect(hasWords(text)).toBe(true);
  });

  it("keeps an email that is only a picture, with its name", () => {
    expect(
      parseInboundEmail(
        {
          from: "sara@example.com",
          text: "[cid:image001.png@01DC7A00.1B2C3D40]\r\n",
          messageId: "<pic@mail.example.com>",
          hasAttachments: false,
        },
        "json",
      ),
    ).toMatchObject({
      subject: "",
      text: "[cid:image001.png@01DC7A00.1B2C3D40]",
    });
  });

  it("checks a hostile text for words in linear time", () => {
    const started = Date.now();
    for (const part of ["[image: a] ", "[image: ", "[cid:", "\n ", "["]) {
      hasWords(part.repeat(20_000 / part.length) + "x");
    }
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("converts HTML to text without choking on unclosed blocks", () => {
    expect(htmlToText("a<br>b<!-- hidden -->c<script>x()</script>d")).toBe(
      "a\nbcd",
    );
    expect(htmlToText("kept<!-- never closed")).toBe("kept");
    expect(htmlToText("&#x1F600; &#9999999; &nbsp;x")).toBe("\u{1F600}    x");
    const hostile = "<script".repeat(50_000) + "<".repeat(200_000);
    const started = Date.now();
    htmlToText(hostile);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("redacts the inbound token from request logs", () => {
    expect(
      redactInboundToken(
        "--> POST /api/channels/email/inbound/abc_DEF-123 200",
      ),
    ).toBe("--> POST /api/channels/email/inbound/[REDACTED] 200");
  });
});
