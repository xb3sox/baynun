import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Issue #459: only the deployment's inbound email provider can deliver to an
 * inbox URL (it signs each delivery), so the inbox copy must never tell
 * admins to point their own provider account at it, and it must explain the
 * state where inbound email is not set up.
 */

interface EmailCopy {
  doneTitle: string;
  doneBody: string;
  unconfiguredTitle: string;
  unconfiguredBody: string;
  routingHint: string;
}

const emailCopy = (locale: string): EmailCopy =>
  (
    JSON.parse(
      readFileSync(join(__dirname, locale, "dashboard.json"), "utf8"),
    ) as { channels: { email: EmailCopy } }
  ).channels.email;

describe("inbound email copy (#459)", () => {
  it.each(["en", "ar"])(
    "%s: never tells admins to point their own provider at the URL",
    (locale) => {
      const copy = emailCopy(locale);
      for (const text of [copy.doneTitle, copy.doneBody, copy.routingHint]) {
        expect(text).not.toMatch(/SendGrid|inbound parse|Point your/i);
        expect(text).not.toMatch(/اضبط ويب هوك الاستقبال عند مزود البريد/);
      }
    },
  );

  it.each(["en", "ar"])(
    "%s: explains that unconfigured inbound email refuses deliveries",
    (locale) => {
      const copy = emailCopy(locale);
      expect(copy.unconfiguredTitle.trim()).not.toBe("");
      expect(copy.unconfiguredBody.trim()).not.toBe("");
    },
  );
});

const reasons = (locale: string): Record<string, string> =>
  (
    JSON.parse(
      readFileSync(join(__dirname, locale, "dashboard.json"), "utf8"),
    ) as {
      inbox: { failure: { email: { reasons: Record<string, string> } } };
    }
  ).inbox.failure.email.reasons;

describe("why a mailbox reply was not sent (#1235)", () => {
  it.each([
    ["en", /customer's address/, /^Not sent: /, /this inbox's address/],
    ["ar", /عنوان العميل/, /^لم تُرسل: /, /عنوان صندوق البريد هذا/],
  ])(
    "%s: blames the right address, and says when nothing was sent",
    (locale, customerAddress, notSent, ownAddress) => {
      const copy = reasons(locale);
      expect(copy.bouncedAddress).toMatch(customerAddress);
      expect(copy.bouncedSender).toMatch(ownAddress);
      expect(copy.bouncedSender).not.toMatch(customerAddress);
      expect(copy.mailboxUnreachable).toMatch(notSent);
    },
  );
});
